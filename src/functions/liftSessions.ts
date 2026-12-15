import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import { applyStrengthPoints, buildSessions, filterSessions, parseSessionFilter, recordingsByDay, sessionIndex, type SessionRecording } from "../domain/liftSessions.js";
import { READINESS_LEAD_IN_DAYS, readiness } from "../domain/readiness.js";
import { evaluateSession, historyIndex, priorScoresFor, ratingDistribution, ratingsFromScores, sessionScores } from "../domain/sessionEvaluation.js";
import { fitPersonalCurve, type PersonalCurve } from "../domain/strength.js";
import { isAuthorised } from "../http/auth.js";
import { badRequest, notFound, ok, serverError, unauthorised } from "../http/responses.js";
import { buildLiftsReport } from "./getLifts.js";
import type { LiftSnapshot } from "../storage/liftRepository.js";
import { getLiftRepository, getRecoveryRepository, getRepository } from "./shared.js";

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
  applyStrengthPoints(sessions, (await buildLiftsReport({ sets: rows })).prs);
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

/**
 * `GET /api/lifts/evaluation?session=<id>` — one session against everything logged before it
 * (`domain/sessionEvaluation.ts`): per exercise the last time, the 6- and 12-month and all-time
 * bests at the same weight and notch, a performance rating, and the session's duration, heart
 * rate and that morning's recovery read into a diagnosis. Without `session`, the latest one.
 */
export async function liftEvaluation(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const settings = config();
  if (!isAuthorised(request, settings.ingestApiKey)) return unauthorised();
  const id = new URL(request.url).searchParams.get("session");
  if (id !== null && !/^\d{4}-\d{2}-\d{2}(~[a-z0-9-]+)?$/.test(id)) return badRequest("session must be a session id: YYYY-MM-DD, or YYYY-MM-DD~label");
  try {
    const result = await buildEvaluation(id ?? undefined);
    return result ? ok(result) : notFound(`No lifting session ${id}`);
  } catch (error) {
    context.error("Failed to evaluate the session", error);
    return serverError("Failed to evaluate the session");
  }
}

/** How far back the recordings reach for the typical session; the readiness load needs 180 days. */
const RECORDINGS_LEAD_IN_DAYS = 400;

/** Every session, the PR log, the per-lift rep curves and each session's score: what an evaluation is made from. */
interface LiftHistory {
  sessions: ReturnType<typeof buildSessions>;
  prLog: Array<{ date: string; lift: string; kg: number; reps: number }>;
  curves: Map<string, PersonalCurve>;
  /** Scoring all sessions is the expensive part (~0.5 s); done once per snapshot, on first use. */
  scores: () => Map<string, { date: string; score: number }>;
  index: () => ReturnType<typeof historyIndex>;
}

/** One history per table snapshot: it changes only when a write moves the table's version marker. */
const histories = new WeakMap<LiftSnapshot, LiftHistory>();

async function loadLiftHistory(): Promise<LiftHistory> {
  const snapshot = await (await getLiftRepository()).snapshot();
  const cached = histories.get(snapshot);
  if (cached) return cached;
  const points = new Map<string, Array<{ reps: number; kg: number }>>();
  for (const r of snapshot.repMaxes) (points.get(r.lift) ?? points.set(r.lift, []).get(r.lift)!).push({ reps: r.reps, kg: r.kg });
  const curves = new Map<string, PersonalCurve>();
  for (const [slug, p] of points) { const c = fitPersonalCurve(p); if (c) curves.set(slug, c); }
  const sessions = buildSessions([...snapshot.sets]);
  const prLog = snapshot.prs.map((p) => ({ date: p.date, lift: p.lift, kg: p.kg, reps: p.reps }));
  let scores: Map<string, { date: string; score: number }> | undefined;
  let index: ReturnType<typeof historyIndex> | undefined;
  const history: LiftHistory = {
    sessions, prLog, curves,
    scores: () => (scores ??= sessionScores(sessions, prLog, curves)),
    index: () => (index ??= historyIndex(sessions, prLog)),
  };
  histories.set(snapshot, history);
  return history;
}

/**
 * `GET /api/lifts/ratings` — every session's one-word rating, for the lifting log's list: its
 * performance score placed among the sessions of the year before it (`ratingsFor`).
 */
export async function liftRatings(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const settings = config();
  if (!isAuthorised(request, settings.ingestApiKey)) return unauthorised();
  try {
    return ok({ ratings: ratingsFromScores((await loadLiftHistory()).scores()) });
  } catch (error) {
    context.error("Failed to rate the sessions", error);
    return serverError("Failed to rate the sessions");
  }
}

export async function buildEvaluation(id: string | undefined) {
  const history = await loadLiftHistory();
  const { sessions, prLog, curves } = history;
  const session = id ? sessions.find((s) => s.id === id) : sessions[0];
  if (!session) return undefined;

  const day = (offset: number) => new Date(Date.parse(`${session.date}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const [workouts, days] = await Promise.all([
    (await getRepository()).listAll({ from: new Date(`${day(-RECORDINGS_LEAD_IN_DAYS)}T00:00:00Z`), to: new Date(`${day(2)}T00:00:00Z`) }),
    (await getRecoveryRepository()).list(day(-READINESS_LEAD_IN_DAYS), session.date),
  ]);
  const byDay = recordingsByDay(workouts.map((w) => ({
    id: w.id, startedAt: w.startedAt, activityType: w.activityType, durationSeconds: w.durationSeconds,
    ...(w.averageHeartRate ? { averageHeartRate: w.averageHeartRate } : {}),
    ...(w.maxHeartRate ? { maxHeartRate: w.maxHeartRate } : {}),
    effort: Math.round(w.effort),
  })), TIMEZONE);
  const recordings: Record<string, SessionRecording[]> = Object.fromEntries(byDay);
  // That morning's recovery, only if the night before was rated: an older rating says nothing about the session.
  const status = readiness(days, workouts, session.date).recovery;
  const recovery = status && status.ageDays === 0 ? status.band : undefined;

  // The rating is placed among the year before, scored the same way the list's column is.
  const scores = history.scores();
  const priorScores = priorScoresFor(scores, session.date);
  const distribution = ratingDistribution(scores, session.date);
  const evaluation = evaluateSession({
    session, sessions, curves, recordings, prLog, priorScores, index: history.index(),
    ...(recovery ? { recovery } : {}),
  });
  return { ...evaluation, ...(distribution ? { distribution } : {}), recording: recordings[session.date]?.[0] ?? null, timeZone: TIMEZONE };
}

app.http("liftRatings", { route: "api/lifts/ratings", methods: ["GET"], authLevel: "anonymous", handler: liftRatings });
app.http("liftEvaluation", { route: "api/lifts/evaluation", methods: ["GET"], authLevel: "anonymous", handler: liftEvaluation });
app.http("liftSessions", { route: "api/lifts/sessions", methods: ["GET"], authLevel: "anonymous", handler: liftSessions });
