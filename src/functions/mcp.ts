import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import { presentedKey, secretMatches } from "../http/auth.js";
import { json, ok, unauthorised } from "../http/responses.js";
import { handleMcpBody, type McpServer } from "../mcp/protocol.js";
import { buildTools, SERVER_INSTRUCTIONS } from "../mcp/tools.js";
import { inProcessApi } from "./inProcessApi.js";

/**
 * `POST /api/mcp/<token>`  the MCP server (Streamable HTTP, stateless, JSON responses) —
 *                          for claude.ai / Claude Desktop custom connectors, which cannot
 *                          send headers, so the read-only token rides in the path
 * `POST /api/mcp`          the same, authenticated by header (`Authorization: Bearer` or
 *                          `x-api-key`, either the MCP token or the ingest key) — for
 *                          Claude Code, `claude mcp add --transport http … --header …`
 * `GET  /api/mcp-url`      the connector URL, for whoever holds the ingest key
 *
 * Every tool runs an existing GET handler in-process (`inProcessApi.ts`), so the MCP view can
 * never drift from the dashboard's. Only GET handlers are wired: nothing reachable from here writes.
 */

function authorised(request: HttpRequest): boolean {
  const { mcpToken, ingestApiKey } = config();
  const inPath = request.params["token"];
  if (inPath) return secretMatches(inPath, mcpToken);
  const header = presentedKey(request);
  return secretMatches(header, mcpToken) || secretMatches(header, ingestApiKey);
}

export async function mcp(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  if (!authorised(request)) return unauthorised();
  if (request.method !== "POST") {
    // No server-initiated stream and no sessions to end: the spec's answer to both is 405.
    return { status: 405, headers: { allow: "POST" } };
  }
  const origin = new URL(request.url).origin;
  const server: McpServer = {
    name: "workout-tracker",
    version: "1.0.0",
    instructions: SERVER_INSTRUCTIONS,
    tools: buildTools(inProcessApi(origin, context)),
  };
  const reply = await handleMcpBody(await request.text(), server);
  context.log(`MCP ${reply.status}`);
  return reply.body === undefined ? { status: reply.status } : json(reply.status, reply.body);
}

export async function mcpUrl(request: HttpRequest): Promise<HttpResponseInit> {
  const settings = config();
  if (!secretMatches(presentedKey(request), settings.ingestApiKey)) return unauthorised();
  const origin = (settings.publicUrl ?? new URL(request.url).origin).replace(/\/+$/, "");
  return ok({ url: `${origin}/api/mcp/${settings.mcpToken}`, headerUrl: `${origin}/api/mcp` });
}

app.http("mcp", { route: "api/mcp/{token?}", methods: ["GET", "POST", "DELETE"], authLevel: "anonymous", handler: mcp });
app.http("mcpUrl", { route: "api/mcp-url", methods: ["GET"], authLevel: "anonymous", handler: mcpUrl });
