import { HttpRequest, type HttpHandler, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import type { ApiCall } from "../mcp/tools.js";
import { bodyWeight } from "./bodyWeight.js";
import { getLifts } from "./getLifts.js";
import { liftEvaluation, liftRatings, liftSessions } from "./liftSessions.js";
import { getSummary } from "./getSummary.js";
import { getWeekly } from "./getWeekly.js";
import { listNotifications } from "./notifications.js";
import { listWorkouts } from "./listWorkouts.js";
import { patternsHttp } from "./patterns.js";
import { readinessData, recoveryData } from "./recovery.js";
import { listTags, workoutHeartRate } from "./workoutDetail.js";

/**
 * The read-only GET handlers, callable in-process. The MCP tools and the phone's briefs
 * (`/api/brief/…`) both read through this, so neither can drift from the dashboard's numbers.
 * Only GET handlers belong here: nothing reachable from it writes.
 */
const HANDLERS: Record<string, HttpHandler> = {
  "api/summary": getSummary,
  "api/workouts": listWorkouts,
  "api/weekly": getWeekly,
  "api/bodyweight": bodyWeight,
  "api/lifts": getLifts,
  "api/lifts/sessions": liftSessions,
  "api/lifts/evaluation": liftEvaluation,
  "api/lifts/ratings": liftRatings,
  "api/recovery/data": recoveryData,
  "api/recovery/readiness": readinessData,
  "api/recovery/patterns": patternsHttp,
  "api/workouts/heartrate": workoutHeartRate,
  "api/workouts/tags": listTags,
  "api/notifications": listNotifications,
};

export function inProcessApi(origin: string, context: InvocationContext): ApiCall {
  return async (path, query) => {
    const handler = HANDLERS[path];
    if (!handler) throw new Error(`No handler for ${path}`);
    const url = `${origin}/${path}?${new URLSearchParams(query).toString()}`;
    const request = new HttpRequest({ url, method: "GET", headers: { "x-api-key": config().ingestApiKey } });
    const response = (await handler(request, context)) as HttpResponseInit;
    const status = response.status ?? 200;
    if (response.jsonBody !== undefined) return { status, body: response.jsonBody };
    const raw = typeof response.body === "string" ? response.body : "";
    try {
      return { status, body: raw ? JSON.parse(raw) : null };
    } catch {
      return { status, body: { error: raw.slice(0, 200) } };
    }
  };
}
