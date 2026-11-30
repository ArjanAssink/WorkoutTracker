import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import { applyStrengthPoints, buildSessions, filterSessions, parseSessionFilter, recordingsByDay, sessionIndex, type SessionRecording } from "../domain/liftSessions.js";
import { isAuthorised } from "../http/auth.js";
import { ok, serverError, unauthorised } from "../http/responses.js";
import { buildLiftsReport } from "./getLifts.js";
import { getLiftRepository, getRepository } from "./shared.js";

/**
 * `GET /api/lifts/sessions` — every logged lifting session with all its exercises and sets,
 * newest first, for the training log page. Optional `from`, `to` (YYYY-MM-DD), `program`,
 * `title` and `lift` narrow it; the page asks for everything once and filters in place.
 *
 * `recordings` holds the watch's strength workouts on each session's day (local time), so
 * a session can show how long it took and link to the workout.
 *
 * `?index=1` answers only `{ id, date, program, title }` per session and skips the workout
 * join — what the Workouts page needs to link a strength workout to its session.
 */
const TIMEZONE = "Europe/Amsterdam";

export async function liftSessions(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const settings = config();
  if (!isAuthorised(request, settings.ingestApiKey)) return unauthorised();
  try {
    return ok(await buildSessionsReport(new URL(request.url).searchParams));
  } catch (error) {
    context.error("Failed to build lifting sessions", error);
    return serverError("Failed to build lifting sessions");
  }
}

export async function buildSessionsReport(params: URLSearchParams) {
  const rows = await (await getLiftRepository()).sets();
  const sessions = filterSessions(buildSessions(rows), parseSessionFilter(params));
  if (params.get("index") === "1") return { sessions: sessionIndex(sessions) };
  // The Strength page's top sets and estimates (personal curve, weigh-ins), so both pages agree.
  applyStrengthPoints(sessions, (await buildLiftsReport()).prs);
  const recordings: Record<string, SessionRecording[]> = {};
  if (sessions.length) {
    const dates = sessions.map((s) => s.date).sort();
    const from = new Date(Date.parse(`${dates[0]}T00:00:00Z`) - 86_400_000);
    const to = new Date(Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) + 2 * 86_400_000);
    const workouts = await (await getRepository()).listAll({ from, to });
    const byDay = recordingsByDay(workouts.map((w) => ({
      id: w.id, startedAt: w.startedAt, activityType: w.activityType, durationSeconds: w.durationSeconds,
      ...(w.averageHeartRate ? { averageHeartRate: w.averageHeartRate } : {}),
      ...(w.maxHeartRate ? { maxHeartRate: w.maxHeartRate } : {}),
      ...(w.activeEnergyKcal ? { activeEnergyKcal: Math.round(w.activeEnergyKcal) } : {}),
      effort: Math.round(w.effort),
    })), TIMEZONE);
    const wanted = new Set(dates);
    for (const [day, list] of byDay) if (wanted.has(day)) recordings[day] = list;
  }
  return { sessions, recordings, timeZone: TIMEZONE };
}

app.http("liftSessions", { route: "api/lifts/sessions", methods: ["GET"], authLevel: "anonymous", handler: liftSessions });
