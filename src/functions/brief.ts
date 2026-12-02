import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import { isAuthorised } from "../http/auth.js";
import { badRequest, notFound, ok, serverError, unauthorised } from "../http/responses.js";
import { BRIEF_TOPICS, BriefArgumentError, buildBrief, isBriefTopic } from "../mcp/briefs.js";
import { inProcessApi } from "./inProcessApi.js";

/**
 * `GET /api/brief/{topic}` — a few lines of plain text answering one kind of question, for
 * the phone's on-device model (`ios/WorkoutSync/Ask*.swift`), whose whole context is about
 * 4,000 tokens. Read-only; reads the same handlers as the MCP tools. `x-api-key` as usual.
 * Topics and parameters: `src/mcp/briefs.ts`, README "Asking the phone".
 */
const TIMEZONE = "Europe/Amsterdam";

export function localToday(now: Date = new Date(), timeZone = TIMEZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function brief(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  if (!isAuthorised(request, config().ingestApiKey)) return unauthorised();
  const topic = request.params["topic"] ?? "";
  if (!isBriefTopic(topic)) return notFound(`Unknown topic '${topic}'. Topics: ${BRIEF_TOPICS.join(", ")}`);
  const url = new URL(request.url);
  const params = Object.fromEntries(url.searchParams.entries());
  try {
    return ok(await buildBrief(inProcessApi(url.origin, context), topic, params, localToday(), TIMEZONE));
  } catch (error) {
    if (error instanceof BriefArgumentError) return badRequest(error.message);
    context.error(`Brief ${topic} failed`, error);
    return serverError(`Brief ${topic} failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

app.http("brief", { route: "api/brief/{topic}", methods: ["GET"], authLevel: "anonymous", handler: brief });
