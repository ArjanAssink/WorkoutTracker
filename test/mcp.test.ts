import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpRequest, InvocationContext } from "@azure/functions";
import { deriveMcpToken, loadConfig, resetConfig } from "../src/config/index.js";
import { mcp, mcpUrl } from "../src/functions/mcp.js";
import { handleMcpBody, type McpServer } from "../src/mcp/protocol.js";
import { buildTools, filterLifts, newestWorkouts, selectSessions, type ApiCall } from "../src/mcp/tools.js";

const rpc = (method: string, params?: unknown, id: number | null = 1) =>
  JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) });

function fakeApi(responses: Record<string, unknown> = {}) {
  const calls: Array<{ path: string; query: Record<string, string> }> = [];
  const api: ApiCall = async (path, query) => {
    calls.push({ path, query });
    return path in responses ? { status: 200, body: responses[path] } : { status: 400, body: { error: "'from' is not a valid date: nope" } };
  };
  return { api, calls };
}

const server = (api: ApiCall): McpServer => ({ name: "t", version: "0", tools: buildTools(api) });

describe("MCP protocol", () => {
  const { api } = fakeApi();

  it("negotiates the client's version when supported, else offers the newest", async () => {
    const asked = await handleMcpBody(rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} }), server(api));
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t" } } });
    const unknown = await handleMcpBody(rpc("initialize", { protocolVersion: "1999-01-01" }), server(api));
    expect((unknown.body as { result: { protocolVersion: string } }).result.protocolVersion).toBe("2025-11-25");
  });

  it("answers a notification with 202 and no body", async () => {
    expect(await handleMcpBody(rpc("notifications/initialized", undefined, null), server(api))).toEqual({ status: 202 });
  });

  it("lists every tool as read-only with an object schema", async () => {
    const reply = await handleMcpBody(rpc("tools/list"), server(api));
    const tools = (reply.body as { result: { tools: Array<{ name: string; inputSchema: { type: string }; annotations: unknown }> } }).result.tools;
    expect(tools.map((t) => t.name)).toContain("get_training_summary");
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    }
  });

  it("handles a batch, replying only to requests", async () => {
    const body = `[${rpc("ping", undefined, 7)},${rpc("notifications/initialized", undefined, null)}]`;
    const reply = await handleMcpBody(body, server(api));
    expect(reply.body).toEqual([{ jsonrpc: "2.0", id: 7, result: {} }]);
  });

  it("reports bad JSON, unknown methods and unknown tools as JSON-RPC errors", async () => {
    expect((await handleMcpBody("{", server(api))).body).toMatchObject({ error: { code: -32700 } });
    expect((await handleMcpBody(rpc("nope"), server(api))).body).toMatchObject({ error: { code: -32601 } });
    expect((await handleMcpBody(rpc("tools/call", { name: "nope" }), server(api))).body).toMatchObject({ error: { code: -32602 } });
  });

  it("turns an endpoint's 400 into a tool error the model can read", async () => {
    const reply = await handleMcpBody(rpc("tools/call", { name: "get_training_summary", arguments: { days: 7 } }), server(api));
    expect(reply.body).toMatchObject({ result: { isError: true, content: [{ type: "text", text: "'from' is not a valid date: nope" }] } });
  });

  it("rejects bad arguments before calling the endpoint", async () => {
    const { api: spy, calls } = fakeApi();
    const reply = await handleMcpBody(rpc("tools/call", { name: "get_weekly_goals", arguments: { weeks: 500 } }), server(spy));
    expect(reply.body).toMatchObject({ result: { isError: true } });
    expect(calls).toHaveLength(0);
  });

  it("evaluates a lifting session by id, the latest without one", async () => {
    const { api: spy, calls } = fakeApi({ "api/lifts/evaluation": { sessionId: "2026-12-01" } });
    await handleMcpBody(rpc("tools/call", { name: "evaluate_lift_session", arguments: { session: "2026-12-01" } }), server(spy));
    await handleMcpBody(rpc("tools/call", { name: "evaluate_lift_session", arguments: {} }), server(spy));
    expect(calls).toEqual([{ path: "api/lifts/evaluation", query: { session: "2026-12-01" } }, { path: "api/lifts/evaluation", query: {} }]);
    const bad = await handleMcpBody(rpc("tools/call", { name: "evaluate_lift_session", arguments: { session: "today" } }), server(spy));
    expect(bad.body).toMatchObject({ result: { isError: true } });
  });
});

describe("MCP tools", () => {
  it("maps arguments onto the endpoint's query parameters", async () => {
    const { api, calls } = fakeApi({ "api/summary": { totals: {} } });
    const reply = await handleMcpBody(
      rpc("tools/call", { name: "get_training_summary", arguments: { from: "2026-01-01", to: "2026-02-01", granularity: "month", activityType: "bjj" } }),
      server(api),
    );
    expect(calls).toEqual([{ path: "api/summary", query: { from: "2026-01-01", to: "2026-02-01", granularity: "month", activityType: "bjj" } }]);
    expect(reply.body).toMatchObject({ result: { content: [{ type: "text", text: '{"totals":{}}' }] } });
  });

  it("defaults recovery to 30 days, since its rows are wide", async () => {
    const { api, calls } = fakeApi({ "api/recovery/data": {} });
    await handleMcpBody(rpc("tools/call", { name: "get_recovery", arguments: {} }), server(api));
    expect(calls[0]!.query).toEqual({ days: "30" });
  });

  it("keeps the newest workouts, not the oldest, and says when it cut", () => {
    const workouts = [1, 2, 3].map((n) => ({ id: String(n), heartRateZoneBpm: [60, 120], recordedAt: "x", effortModel: "trimp" }));
    const out = newestWorkouts({ from: "a", to: "b", workouts }, 2) as { workouts: Array<Record<string, unknown>>; note?: string; totalInRange: number };
    expect(out.workouts.map((w) => w["id"])).toEqual(["2", "3"]);
    expect(out.totalInRange).toBe(3);
    expect(out.note).toMatch(/newest 2 of 3/);
    expect(out.workouts[0]).toEqual({ id: "2" });
  });

  it("narrows lifts by name and date", () => {
    const bench = { lift: { slug: "bench", family: "bench", label: "Bench press" }, points: [{ date: "2020-01-01" }, { date: "2026-01-01" }] };
    const squat = { lift: { slug: "squat", family: "squat", label: "Squat" }, points: [{ date: "2026-01-01" }] };
    const body = { prs: [bench, squat], repMax: [bench, squat], blocks: [{ program: "P", lifts: [squat] }], weightsJoined: 3 };
    const out = filterLifts(body, "Bench", "2025-01-01") as typeof body;
    expect(out.prs).toEqual([{ ...bench, points: [{ date: "2026-01-01" }] }]);
    expect(out.repMax).toHaveLength(1);
    expect(out.blocks).toEqual([]);
    expect(out.weightsJoined).toBe(3);
  });
});

describe("MCP endpoint", () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env["INGEST_API_KEY"] = "ingest-key";
    process.env["AzureWebJobsStorage"] = "UseDevelopmentStorage=true";
    delete process.env["MCP_TOKEN"];
    delete process.env["PUBLIC_URL"];
    resetConfig();
  });
  afterEach(() => {
    process.env = { ...env };
    resetConfig();
  });

  const post = (path: string, body: string, headers: Record<string, string> = {}, token?: string) =>
    new HttpRequest({
      url: `https://workouts.example.com/${path}`,
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: { string: body },
      ...(token ? { params: { token } } : {}),
    });
  const ctx = () => new InvocationContext({ functionName: "mcp" });

  it("accepts the derived token in the path and refuses the ingest key there", async () => {
    const token = deriveMcpToken("ingest-key");
    expect((await mcp(post(`api/mcp/${token}`, rpc("ping"), {}, token), ctx())).status).toBe(200);
    expect((await mcp(post("api/mcp/ingest-key", rpc("ping"), {}, "ingest-key"), ctx())).status).toBe(401);
    expect((await mcp(post("api/mcp", rpc("ping")), ctx())).status).toBe(401);
  });

  it("accepts either secret as a bearer header", async () => {
    expect((await mcp(post("api/mcp", rpc("ping"), { authorization: "Bearer ingest-key" }), ctx())).status).toBe(200);
    expect((await mcp(post("api/mcp", rpc("ping"), { authorization: `Bearer ${deriveMcpToken("ingest-key")}` }), ctx())).status).toBe(200);
  });

  it("prefers MCP_TOKEN when set", () => {
    expect(loadConfig({ INGEST_API_KEY: "k", AzureWebJobsStorage: "x", MCP_TOKEN: "chosen" }).mcpToken).toBe("chosen");
    expect(loadConfig({ INGEST_API_KEY: "k", AzureWebJobsStorage: "x" }).mcpToken).toBe(deriveMcpToken("k"));
    expect(deriveMcpToken("k")).not.toBe(deriveMcpToken("other"));
  });

  it("hands the connector URL only to the ingest key", async () => {
    const get = (key?: string) =>
      new HttpRequest({ url: "https://workouts.example.com/api/mcp-url", method: "GET", headers: key ? { "x-api-key": key } : {} });
    expect((await mcpUrl(get())).status).toBe(401);
    expect((await mcpUrl(get(deriveMcpToken("ingest-key")))).status).toBe(401);
    const res = await mcpUrl(get("ingest-key"));
    expect(res.jsonBody).toEqual({
      url: `https://workouts.example.com/api/mcp/${deriveMcpToken("ingest-key")}`,
      headerUrl: "https://workouts.example.com/api/mcp",
    });
  });
});

describe("get_lift_sessions", () => {
  const session = (date: string, exercises: Array<{ exercise: string; slug: string }>) => ({
    date,
    exercises: exercises.map((e) => ({ exercise: e.exercise, lift: { slug: e.slug, family: "other", label: e.exercise }, sets: [{ kg: 28, reps: 19 }, { kg: 28, reps: 12 }] })),
  });
  const body = {
    timeZone: "Europe/Amsterdam",
    sessions: [
      session("2026-10-05", [{ exercise: "Pullups", slug: "pullup" }]),
      session("2026-10-03", [{ exercise: "2. Incline DB Press", slug: "incline-db-press" }]),
      session("2026-10-01", [{ exercise: "Incline DB Press", slug: "incline-db-press" }]),
    ],
    recordings: { "2026-10-05": [{ id: "a" }], "2026-10-03": [{ id: "b" }] },
  };

  it("passes dates through and keeps every set", async () => {
    const { api, calls } = fakeApi({ "api/lifts/sessions": body });
    const reply = await handleMcpBody(rpc("tools/call", { name: "get_lift_sessions", arguments: { from: "2026-10-03", to: "2026-10-03" } }), server(api));
    expect(calls).toEqual([{ path: "api/lifts/sessions", query: { from: "2026-10-03", to: "2026-10-03" } }]);
    const out = JSON.parse((reply.body as { result: { content: Array<{ text: string }> } }).result.content[0]!.text);
    expect(out.sessions[0].exercises[0].sets).toEqual([{ kg: 28, reps: 19 }, { kg: 28, reps: 12 }]);
  });

  it("matches a lift by substring, keeps the newest, and only their recordings", () => {
    const out = selectSessions(body, "incline", 1) as { sessions: Array<{ date: string }>; totalMatching: number; note?: string; recordings: Record<string, unknown> };
    expect(out.sessions.map((s) => s.date)).toEqual(["2026-10-03"]);
    expect(out.totalMatching).toBe(2);
    expect(out.note).toMatch(/newest 1 of 2/);
    expect(Object.keys(out.recordings)).toEqual(["2026-10-03"]);
  });

  it("rejects a date it cannot pass on", async () => {
    const { api, calls } = fakeApi({ "api/lifts/sessions": body });
    const reply = await handleMcpBody(rpc("tools/call", { name: "get_lift_sessions", arguments: { from: "3 Oct" } }), server(api));
    expect(reply.body).toMatchObject({ result: { isError: true } });
    expect(calls).toHaveLength(0);
  });
});
