import { app, type HttpResponseInit } from "@azure/functions";
import { compressResponse } from "../http/compression.js";

/**
 * Every HTTP response leaves compressed when the client accepts it. The Function App does
 * not do this itself, and the history responses run to megabytes of JSON. One hook rather
 * than a change in each handler; the in-process API (MCP, briefs) calls handlers directly
 * and never passes through here.
 */
app.hook.postInvocation(async (context) => {
  // Timers have no request: only an input with headers is an HTTP call.
  const headers = (context.inputs[0] as { headers?: { get?: unknown } } | undefined)?.headers;
  const result = context.result;
  if (typeof headers?.get !== "function" || !result || typeof result !== "object" || context.error) return;
  try {
    context.result = await compressResponse(result as HttpResponseInit, (headers as Headers).get("accept-encoding"));
  } catch {
    // An uncompressed response is still a correct one.
  }
});
