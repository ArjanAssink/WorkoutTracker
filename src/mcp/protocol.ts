/**
 * A Model Context Protocol server over Streamable HTTP, stateless and JSON-only.
 *
 * The spec lets a server answer every POST with a single `application/json` body instead
 * of an SSE stream, and lets it skip sessions entirely. Both suit a Function App: no
 * instance affinity, no long-lived connections, and every request stands alone. What is
 * left is plain JSON-RPC 2.0 — `initialize`, `ping`, `tools/list`, `tools/call` — which is
 * small enough to write here rather than pull in an SDK built around Node's `req`/`res`.
 *
 * Pure: no I/O. Tools are handed in, each with its own `call`.
 */

/** Versions this server speaks, newest first. A client asking for one of these gets it back. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface Tool {
  name: string;
  title?: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  call(args: Record<string, unknown>): Promise<ToolResult>;
}

export interface McpServer {
  name: string;
  version: string;
  instructions?: string;
  tools: Tool[];
}

/** What the HTTP layer sends back: a status and, unless it is 202, a JSON body. */
export interface McpReply {
  status: number;
  body?: unknown;
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const error = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const result = (id: RpcRequest["id"], value: unknown) => ({ jsonrpc: "2.0", id, result: value });

function isRequest(message: unknown): message is RpcRequest {
  if (typeof message !== "object" || message === null) return false;
  const m = message as Record<string, unknown>;
  return m["jsonrpc"] === "2.0" && typeof m["method"] === "string";
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Handles one POSTed body — a single message or a batch. Notifications and responses get
 * no reply of their own; a body made only of those is a 202 with nothing in it.
 */
export async function handleMcpBody(raw: string, server: McpServer): Promise<McpReply> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 400, body: error(null, PARSE_ERROR, "Body is not valid JSON") };
  }

  const messages = Array.isArray(parsed) ? parsed : [parsed];
  if (messages.length === 0) return { status: 400, body: error(null, INVALID_REQUEST, "Empty batch") };

  const replies: unknown[] = [];
  for (const message of messages) {
    const reply = await handleMessage(message, server);
    if (reply !== undefined) replies.push(reply);
  }
  if (replies.length === 0) return { status: 202 };
  return { status: 200, body: Array.isArray(parsed) ? replies : replies[0] };
}

async function handleMessage(message: unknown, server: McpServer): Promise<unknown> {
  if (!isRequest(message)) {
    // A response from the client (we never send requests, so there is nothing to match it to).
    if (isRecord(message) && message["jsonrpc"] === "2.0" && ("result" in message || "error" in message)) return undefined;
    return error(isRecord(message) ? (message["id"] as RpcRequest["id"]) : null, INVALID_REQUEST, "Not a JSON-RPC 2.0 request");
  }
  const notification = message.id === undefined;
  if (notification) return undefined; // notifications/initialized, cancelled, … — nothing to do statelessly.

  const params = isRecord(message.params) ? message.params : {};
  try {
    switch (message.method) {
      case "initialize":
        return result(message.id, initializeResult(params, server));
      case "ping":
        return result(message.id, {});
      case "tools/list":
        return result(message.id, {
          tools: server.tools.map(({ name, title, description, inputSchema }) => ({
            name, ...(title ? { title } : {}), description, inputSchema,
            annotations: { readOnlyHint: true, openWorldHint: false },
          })),
        });
      case "tools/call":
        return await callTool(message.id, params, server);
      case "resources/list":
        return result(message.id, { resources: [] });
      case "resources/templates/list":
        return result(message.id, { resourceTemplates: [] });
      case "prompts/list":
        return result(message.id, { prompts: [] });
      default:
        return error(message.id, METHOD_NOT_FOUND, `Method not found: ${message.method}`);
    }
  } catch {
    return error(message.id, INTERNAL_ERROR, "Internal error");
  }
}

function initializeResult(params: Record<string, unknown>, server: McpServer) {
  const requested = params["protocolVersion"];
  const protocolVersion = typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : SUPPORTED_PROTOCOL_VERSIONS[0];
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: server.name, version: server.version },
    ...(server.instructions ? { instructions: server.instructions } : {}),
  };
}

async function callTool(id: RpcRequest["id"], params: Record<string, unknown>, server: McpServer) {
  const name = params["name"];
  const tool = server.tools.find((t) => t.name === name);
  if (!tool) return error(id, INVALID_PARAMS, `Unknown tool: ${String(name)}`);
  const args = params["arguments"] ?? {};
  if (!isRecord(args)) return error(id, INVALID_PARAMS, "'arguments' must be an object");
  try {
    return result(id, await tool.call(args));
  } catch (e) {
    // A tool failure is a result the model can read and recover from, not a protocol error.
    return result(id, { content: [{ type: "text", text: e instanceof Error ? e.message : "Tool failed" }], isError: true });
  }
}
