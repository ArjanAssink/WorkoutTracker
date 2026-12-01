import type { Tool, ToolResult } from "./protocol.js";

/**
 * The MCP tools: each one is a read-only view onto an existing GET endpoint. They do not
 * reimplement anything — `ApiCall` runs the real handler — so the numbers Claude sees are
 * the numbers the dashboard shows. The only logic here is argument checking and, where an
 * endpoint returns more than a conversation can hold, trimming it.
 *
 * Pure: the API is injected.
 */

export interface ApiResponse {
  status: number;
  body: unknown;
}

/** Runs one GET handler with these query parameters. */
export type ApiCall = (path: string, query: Record<string, string>) => Promise<ApiResponse>;

export class ToolArgumentError extends Error {
  override readonly name = "ToolArgumentError";
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_OR_INSTANT = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const RANGE_PROPERTIES = {
  from: { type: "string", description: "Start date, YYYY-MM-DD (UTC midnight) or an ISO instant. Overrides 'days'." },
  to: { type: "string", description: "End date, YYYY-MM-DD or an ISO instant (exclusive). Defaults to now." },
  days: { type: "number", description: "Days back from 'to' when 'from' is not given. Default 90." },
} as const;

const ACTIVITY_PROPERTY = {
  type: "string",
  description:
    "Filter to one activity. Slugs or names: strength, martialarts (= BJJ), taichi (= Capoeira), running, cycling, walking, swimming, hiit, yoga, …",
} as const;

function str(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ToolArgumentError(`'${key}' must be a string`);
  return v.trim();
}

function int(args: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) {
    throw new ToolArgumentError(`'${key}' must be an integer from ${min} to ${max}`);
  }
  return n;
}

function rangeQuery(args: Record<string, unknown>, defaultDays?: number): Record<string, string> {
  const query: Record<string, string> = {};
  for (const key of ["from", "to"] as const) {
    const v = str(args, key);
    if (v === undefined) continue;
    if (!DATE_OR_INSTANT.test(v)) throw new ToolArgumentError(`'${key}' must be YYYY-MM-DD or an ISO instant`);
    query[key] = v;
  }
  const days = int(args, "days", 1, 20 * 365) ?? (query["from"] ? undefined : defaultDays);
  if (days !== undefined) query["days"] = String(days);
  return query;
}

function text(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/** An endpoint's non-2xx becomes a tool error carrying its message, so the model can correct the call. */
function unwrap({ status, body }: ApiResponse): unknown {
  if (status >= 200 && status < 300) return body;
  const message = typeof body === "object" && body !== null && "error" in body ? String((body as { error: unknown }).error) : `HTTP ${status}`;
  throw new Error(status === 404 ? `Not found: ${message}` : message);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Removes bookkeeping fields that cost context and answer no question. */
function omit<T extends Record<string, unknown>>(row: T, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!keys.includes(k)) out[k] = v;
  return out;
}

const DEFAULT_WORKOUT_LIMIT = 200;
const MAX_WORKOUT_LIMIT = 2000;

/**
 * The newest `limit` workouts, oldest first. The endpoint's own `limit` keeps the *oldest*
 * rows (it is a chart feed), which is the wrong end for a question about recent training.
 */
export function newestWorkouts(body: unknown, limit: number): unknown {
  if (!isRecord(body) || !Array.isArray(body["workouts"])) return body;
  const all = body["workouts"] as Array<Record<string, unknown>>;
  const kept = all.slice(Math.max(0, all.length - limit));
  const zoneBpm = kept.find((w) => Array.isArray(w["heartRateZoneBpm"]))?.["heartRateZoneBpm"];
  return {
    from: body["from"],
    to: body["to"],
    count: kept.length,
    totalInRange: all.length,
    ...(kept.length < all.length ? { note: `Only the newest ${kept.length} of ${all.length} are listed; narrow the range or raise 'limit' for the rest.` } : {}),
    ...(zoneBpm ? { heartRateZoneLowerBoundsBpm: zoneBpm, heartRateZoneNote: "heartRateZones are seconds in zones 1–5 (% of heart-rate reserve); bounds shown are at the newest workout's max HR." } : {}),
    workouts: kept.map((w) => omit(w, ["heartRateZoneBpm", "recordedAt", "effortModel"])),
  };
}

/** The lifts response narrowed to lifts matching `lift` and points on or after `since`. */
export function filterLifts(body: unknown, lift: string | undefined, since: string | undefined): unknown {
  if (!isRecord(body)) return body;
  const needle = lift?.toLowerCase();
  const matches = (entry: unknown): boolean => {
    if (!needle) return true;
    const l = isRecord(entry) && isRecord(entry["lift"]) ? entry["lift"] : undefined;
    return !!l && ["slug", "family", "label"].some((k) => String(l[k] ?? "").toLowerCase().includes(needle));
  };
  const sincePoints = (entry: unknown): unknown => {
    if (!since || !isRecord(entry) || !Array.isArray(entry["points"])) return entry;
    return { ...entry, points: (entry["points"] as Array<Record<string, unknown>>).filter((p) => typeof p["date"] !== "string" || p["date"] >= since) };
  };
  const out: Record<string, unknown> = { ...body };
  if (Array.isArray(body["prs"])) out["prs"] = body["prs"].filter(matches).map(sincePoints);
  if (Array.isArray(body["repMax"])) out["repMax"] = body["repMax"].filter(matches);
  if (Array.isArray(body["blocks"])) {
    out["blocks"] = body["blocks"]
      .map((b) => (isRecord(b) && Array.isArray(b["lifts"]) ? { ...b, lifts: b["lifts"].filter(matches) } : b))
      .filter((b) => !needle || (isRecord(b) && Array.isArray(b["lifts"]) && b["lifts"].length > 0));
  }
  return out;
}

const DEFAULT_SESSION_LIMIT = 10;
const MAX_SESSION_LIMIT = 100;

/**
 * Lifting sessions narrowed to those with an exercise matching `lift` (a substring of the
 * slug, family, label or the name as written — the endpoint's own `lift` is an exact slug,
 * which a conversation rarely knows), then the newest `limit`. Recordings are kept only for
 * the surviving days.
 */
export function selectSessions(body: unknown, lift: string | undefined, limit: number): unknown {
  if (!isRecord(body) || !Array.isArray(body["sessions"])) return body;
  const needle = lift?.toLowerCase();
  const matches = (e: unknown): boolean => {
    if (!needle || !isRecord(e)) return !needle;
    const l = isRecord(e["lift"]) ? e["lift"] : {};
    return [l["slug"], l["family"], l["label"], e["exercise"]].some((v) => String(v ?? "").toLowerCase().includes(needle));
  };
  const all = (body["sessions"] as unknown[]).filter((s) => isRecord(s) && Array.isArray(s["exercises"]) && s["exercises"].some(matches));
  const kept = all.slice(0, limit); // newest first already
  const days = new Set(kept.map((s) => String((s as Record<string, unknown>)["date"])));
  const recordings = isRecord(body["recordings"])
    ? Object.fromEntries(Object.entries(body["recordings"]).filter(([day]) => days.has(day)))
    : undefined;
  return {
    count: kept.length,
    totalMatching: all.length,
    ...(kept.length < all.length ? { note: `Only the newest ${kept.length} of ${all.length} sessions are listed; narrow the dates or raise 'limit'.` } : {}),
    ...(body["timeZone"] ? { timeZone: body["timeZone"] } : {}),
    sessions: kept,
    ...(recordings ? { recordings } : {}),
  };
}

export function buildTools(api: ApiCall): Tool[] {
  return [
    {
      name: "get_training_summary",
      title: "Training summary",
      description:
        "Totals over a date range — sessions, duration (s), distance (m), active energy (kcal), effort (TRIMP), seconds per heart-rate zone, active days — " +
        "plus dense per-period buckets (every period, empty ones included) each split by activity, and the peak heart rate. " +
        "The best first call for 'how much have I trained' questions. Uncapped, unlike list_workouts.",
      inputSchema: {
        type: "object",
        properties: {
          ...RANGE_PROPERTIES,
          granularity: { type: "string", enum: ["day", "week", "month", "year"], description: "Bucket size. Default week (ISO weeks, Monday start)." },
          activityType: ACTIVITY_PROPERTY,
        },
        additionalProperties: false,
      },
      async call(args) {
        const query = rangeQuery(args);
        const granularity = str(args, "granularity");
        if (granularity) query["granularity"] = granularity;
        const activity = str(args, "activityType");
        if (activity) query["activityType"] = activity;
        return text(unwrap(await api("api/summary", query)));
      },
    },
    {
      name: "list_workouts",
      title: "List workouts",
      description:
        "Individual workouts in a date range, oldest first: activity, start/end, duration (s), distance (m), energy (kcal), avg/max/min heart rate, " +
        "effort (TRIMP), time in heart-rate zones, source. Keeps the newest 'limit' rows (default 200). " +
        "'id' and 'startedAt' identify a workout for get_workout_heart_rate. 'label' is the display name (martialarts → BJJ, taichi → Capoeira).",
      inputSchema: {
        type: "object",
        properties: {
          ...RANGE_PROPERTIES,
          activityType: ACTIVITY_PROPERTY,
          limit: { type: "number", description: `Most rows to return, newest kept. Default ${DEFAULT_WORKOUT_LIMIT}, max ${MAX_WORKOUT_LIMIT}.` },
        },
        additionalProperties: false,
      },
      async call(args) {
        const query = rangeQuery(args);
        const activity = str(args, "activityType");
        if (activity) query["activityType"] = activity;
        const limit = int(args, "limit", 1, MAX_WORKOUT_LIMIT) ?? DEFAULT_WORKOUT_LIMIT;
        return text(newestWorkouts(unwrap(await api("api/workouts", query)), limit));
      },
    },
    {
      name: "get_weekly_goals",
      title: "Weekly goals",
      description:
        "Week-by-week verdicts against the weekly goals: each target with actual vs required sessions, the verdict (perfect / very good / good / short), " +
        "total sessions, effort against the typical week (the twelve before it), recovery-week flags and any annotation (e.g. illness). " +
        "Each week is judged by the goals in force at the time. By default ends with the last complete week.",
      inputSchema: {
        type: "object",
        properties: {
          weeks: { type: "number", description: "How many weeks, 1–104. Default 12." },
          until: { type: "string", description: "'today' to include the week in progress, or a YYYY-MM-DD inside the last week wanted." },
        },
        additionalProperties: false,
      },
      async call(args) {
        const query: Record<string, string> = {};
        const weeks = int(args, "weeks", 1, 104);
        if (weeks !== undefined) query["weeks"] = String(weeks);
        const until = str(args, "until");
        if (until) {
          if (until !== "today" && !DATE.test(until)) throw new ToolArgumentError("'until' must be 'today' or YYYY-MM-DD");
          query["until"] = until;
        }
        return text(unwrap(await api("api/weekly", query)));
      },
    },
    {
      name: "get_body_weight",
      title: "Body weight",
      description: "Body-weight readings in kg, one per local day (the earliest reading that day). History goes back years; default range is 90 days.",
      inputSchema: { type: "object", properties: { ...RANGE_PROPERTIES }, additionalProperties: false },
      async call(args) {
        const body = unwrap(await api("api/bodyweight", rangeQuery(args)));
        if (isRecord(body) && Array.isArray(body["weights"])) {
          return text({ ...body, weights: (body["weights"] as Array<Record<string, unknown>>).map((w) => omit(w, ["recordedAt", "source"])) });
        }
        return text(body);
      },
    },
    {
      name: "get_lifts",
      title: "Strength / lifts",
      description:
        "Lifting records: per lift, dated top sets (PR log and weekly block logs) with estimated 1RM (personal rep curve where available, else Wendler/Epley), " +
        "bodyweight at the time, relative strength and DOTS; the rep-max board per lift; and training blocks with weekly training maxes. " +
        "Block-log sets were not taken to failure (see 'submax'/RIR) — treat their e1RM as a floor. Only the top set per session — every set is in get_lift_sessions. The full response is large: filter with 'lift' and/or 'since'.",
      inputSchema: {
        type: "object",
        properties: {
          lift: { type: "string", description: "Substring of the lift's slug, family or label, e.g. 'bench', 'squat', 'deadlift', 'press', 'pull'." },
          since: { type: "string", description: "Only top sets on or after this date, YYYY-MM-DD." },
        },
        additionalProperties: false,
      },
      async call(args) {
        const lift = str(args, "lift");
        const since = str(args, "since");
        if (since && !DATE.test(since)) throw new ToolArgumentError("'since' must be YYYY-MM-DD");
        return text(filterLifts(unwrap(await api("api/lifts", {})), lift, since));
      },
    },
    {
      name: "evaluate_lift_session",
      title: "Evaluate a lifting session",
      description:
        "One logged lifting session against everything before it: per exercise (each bench notch a lift of its own, accessories by name) the last time, " +
        "and the best at the same weight in 6 months, 12 months and all time (PR log and every imported program), with the estimated 1RM as a % of the best; " +
        "a performance rating (mean of per-lift outcomes), standouts, and the watch's duration and heart rate against the usual for that session, read into a diagnosis such as 'looks rushed'. " +
        "Compared as done: reps in reserve are noted, not added.",
      inputSchema: {
        type: "object",
        properties: { session: { type: "string", description: "Session id: YYYY-MM-DD, or YYYY-MM-DD~label when two share a day. Default: the latest session." } },
        additionalProperties: false,
      },
      async call(args) {
        const session = str(args, "session");
        if (session && !/^\d{4}-\d{2}-\d{2}(~[a-z0-9-]+)?$/.test(session)) throw new ToolArgumentError("'session' must be YYYY-MM-DD or YYYY-MM-DD~label");
        return text(unwrap(await api("api/lifts/evaluation", session ? { session } : {})));
      },
    },
    {
      name: "get_lift_sessions",
      title: "Lifting sessions, every set",
      description:
        "Every logged lifting session from the weekly block log, newest first, with every exercise and every set as written (kg × reps), " +
        "the row's working weight, RIR, notes, volume, the top set with its e1RM, and 'sourceCells' naming the spreadsheet cells each value came from " +
        "(all sets of an exercise are in its one 'result' cell). 'recordings' are the watch's strength workouts on those days (duration, heart rate). " +
        "Use this, not get_lifts, for what was done in a session. Sessions were not taken to failure.",
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: "First session date, YYYY-MM-DD (inclusive)." },
          to: { type: "string", description: "Last session date, YYYY-MM-DD (inclusive). For one day, set from and to to the same date." },
          lift: { type: "string", description: "Only sessions with an exercise whose name, slug or family contains this, e.g. 'bench', 'press', 'pull', 'squat'." },
          program: { type: "string", description: "Exact program name, e.g. 'Cable Rack Summer 2025'." },
          limit: { type: "number", description: `Most sessions to return, newest kept. Default ${DEFAULT_SESSION_LIMIT}, max ${MAX_SESSION_LIMIT}.` },
        },
        additionalProperties: false,
      },
      async call(args) {
        const query: Record<string, string> = {};
        for (const key of ["from", "to"] as const) {
          const v = str(args, key);
          if (v === undefined) continue;
          if (!DATE.test(v)) throw new ToolArgumentError(`'${key}' must be YYYY-MM-DD`);
          query[key] = v;
        }
        const program = str(args, "program");
        if (program) query["program"] = program;
        const limit = int(args, "limit", 1, MAX_SESSION_LIMIT) ?? DEFAULT_SESSION_LIMIT;
        return text(selectSessions(unwrap(await api("api/lifts/sessions", query)), str(args, "lift"), limit));
      },
    },
    {
      name: "get_recovery",
      title: "Recovery (sleep, HRV, resting HR)",
      description:
        "One row per day: sleep (duration, stages, wake-ups), resting heart rate, HRV, respiratory rate, wrist temperature, steps, each with personal baselines and a recovery rating; " +
        "a weekly join with training effort; and the typical night. Default range is 30 days — the rows are wide.",
      inputSchema: { type: "object", properties: { ...RANGE_PROPERTIES }, additionalProperties: false },
      async call(args) {
        return text(unwrap(await api("api/recovery/data", rangeQuery(args, 30))));
      },
    },
    {
      name: "get_readiness",
      title: "Readiness today",
      description:
        "The dashboard's 'Today' card: last night's recovery rating against the previous 60 nights, acute:chronic training load (7/42-day EWMA of effort), " +
        "and a verdict with its reasons.",
      inputSchema: {
        type: "object",
        properties: { asOf: { type: "string", description: "Day to assess, YYYY-MM-DD. Default today." } },
        additionalProperties: false,
      },
      async call(args) {
        const asOf = str(args, "asOf");
        if (asOf && !DATE.test(asOf)) throw new ToolArgumentError("'asOf' must be YYYY-MM-DD");
        return text(unwrap(await api("api/recovery/readiness", asOf ? { asOf } : {})));
      },
    },
    {
      name: "get_patterns",
      title: "Long-term patterns",
      description:
        "Findings computed over the whole history: training against sleep, resting HR, HRV, weight, steps and daylight, each with its sample size and threshold. " +
        "Cached for a day.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async call() {
        return text(unwrap(await api("api/recovery/patterns", {})));
      },
    },
    {
      name: "get_workout_heart_rate",
      title: "Heart rate over one workout",
      description: "The heart-rate series recorded during one workout. Take 'id' and 'startedAt' from list_workouts. Not every workout has one.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Workout id from list_workouts." },
          startedAt: { type: "string", description: "The workout's startedAt from list_workouts (ISO instant)." },
        },
        required: ["id", "startedAt"],
        additionalProperties: false,
      },
      async call(args) {
        const id = str(args, "id"), startedAt = str(args, "startedAt");
        if (!id || !startedAt) throw new ToolArgumentError("'id' and 'startedAt' are both required");
        return text(unwrap(await api("api/workouts/heartrate", { id, startedAt })));
      },
    },
    {
      name: "get_workout_tags",
      title: "Workout tags",
      description: "Every tag the user has put on a workout, keyed by workout id (e.g. sparring, competition, injury notes).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async call() {
        return text(unwrap(await api("api/workouts/tags", {})));
      },
    },
    {
      name: "list_notifications",
      title: "Sent notifications",
      description: "Messages the app has sent, newest first: the Monday weekly summary, the Thursday check-in, milestones and alerts. Reading does not mark them read.",
      inputSchema: {
        type: "object",
        properties: { limit: { type: "number", description: "How many, 1–100. Default 20." } },
        additionalProperties: false,
      },
      async call(args) {
        const limit = int(args, "limit", 1, 100) ?? 20;
        return text(unwrap(await api("api/notifications", { limit: String(limit) })));
      },
    },
  ];
}

export const SERVER_INSTRUCTIONS =
  "Read-only access to one person's training data: workouts since 2018 (Apple Health, Strava, manual), daily body weight, lifting records, " +
  "sleep/HRV/resting-HR recovery data and weekly-goal verdicts. Units: seconds, metres, kilograms, kilocalories, bpm; effort is TRIMP. " +
  "Dates are UTC unless a field says otherwise; weeks are ISO weeks starting Monday. Martial arts is BJJ and Tai Chi is Capoeira for this person. " +
  "Start with get_training_summary for totals and get_weekly_goals for consistency; use list_workouts for individual sessions.";
