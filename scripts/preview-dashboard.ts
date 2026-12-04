import { weekOutlook, weekPace } from "../src/domain/weekPace.js";
/**
 * Serves the dashboard against synthetic data, with no Azure account and no Functions
 * host, so the page can be developed and reviewed in isolation.
 *
 * It routes through the real `summarise`, `scoreEffort` and `buildWorkout`, so what you
 * see is the actual aggregation — only the rows are invented.
 *
 *   npm run preview        # then open http://localhost:7099/api/dashboard
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { displayName, normaliseActivityType } from "../src/domain/activityType.js";
import { DEFAULT_PROFILE, trailingMaxHeartRate } from "../src/domain/effort.js";
import { scoreWithReference } from "../src/domain/scoring.js";
import { summarise, type Granularity } from "../src/domain/summary.js";
import { buildHistogram, encodeHistogram, presentWorkout, zoneModel } from "../src/domain/heartRateZones.js";
import { buildWorkout, type Workout, type WorkoutInput } from "../src/domain/workout.js";
import { buildSeries, decodeSeries, encodeSeries } from "../src/domain/heartRateSeries.js";
import { parseTagUpdate } from "../src/domain/tags.js";
import { resolveRange } from "../src/http/dateRange.js";
import { DEFAULT_GOALS, parseComparisonFrom, reviewWeeks, TYPICAL_WINDOW_WEEKS } from "../src/domain/goals.js";
import { resolveWindow } from "../src/functions/getWeekly.js";

import { assets, getAppVersion } from "../src/functions/appAssets.js";
import { weekRecovery } from "../src/domain/weekRecovery.js";
import { readiness } from "../src/domain/readiness.js";
import { buildDerived, buildExport, EXPORT_TABLES, type ExportTable, type StoredRow } from "../src/domain/dataExport.js";
import type { RecoveryDay } from "../src/domain/recovery.js";
import { parseWeekAnnotation, type WeekAnnotation } from "../src/domain/weekAnnotation.js";
import { composeWeeklySummary } from "../src/domain/weeklySummary.js";
import { composeCheckIn } from "../src/domain/milestones.js";
import { repMaxesByVariant, repMaxesFromSets, type LiftFamily } from "../src/domain/strength.js";
import { buildSessions, filterSessions, parseSessionFilter, recordingsByDay, sessionIndex, type SetRow } from "../src/domain/liftSessions.js";
import { evaluateSession, priorScoresFor, ratingDistribution, ratingsFor, sessionScores } from "../src/domain/sessionEvaluation.js";
import { advanceReadMarker, NOTIFICATION_ID, notificationId, presentNotification, titleOf, unreadCount, NOTIFICATION_LINKS, type AppNotification, type NotificationKind } from "../src/domain/notifications.js";

// Preview labels are deliberately temporary; the Function API persists real labels.
const annotations = new Map<string, WeekAnnotation>();
let comparisonFrom: string | undefined;
const tags = new Map<string, string[]>();
/** Heart rate over each synthetic workout, by id — the preview's `heartrate` table. */
const SERIES = new Map<string, string>();
const PORT = Number(process.env["PREVIEW_PORT"] ?? 7099);
const KEY = "preview";
const PAGE = new URL("../../public/index.html", import.meta.url);

/** A deterministic PRNG, so a reviewed layout is the same layout on the next run. */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Roughly a year of plausible training: a weekly rhythm, rest days, and a holiday gap. */
function generate(): Workout[] {
  const random = mulberry32(20260314);
  const plan = [
    { type: "running", minutes: [35, 70], hr: [140, 165], km: [6, 14] },
    { type: "strength", minutes: [40, 60], hr: [105, 125], km: null },
    { type: "cycling", minutes: [60, 140], hr: [125, 150], km: [25, 60] },
    { type: "swimming", minutes: [30, 50], hr: [120, 140], km: [1.2, 2.5] },
    { type: "yoga", minutes: [25, 45], hr: null, km: null },
    { type: "hiit", minutes: [20, 35], hr: [150, 172], km: null },
  ] as const;

  const workouts: Workout[] = [];
  const inputs: WorkoutInput[] = [];
  const today = new Date();
  const span = 330;

  for (let back = span; back >= 0; back--) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - back));
    const weekday = day.getUTCDay();

    // A two-week gap, so the streak and active-day numbers have something real to show.
    if (back > 120 && back < 134) continue;
    // Rest more often at weekends than midweek.
    const restChance = weekday === 0 ? 0.65 : weekday === 6 ? 0.4 : 0.3;
    if (random() < restChance) continue;

    const sessions = random() < 0.12 ? 2 : 1;
    for (let s = 0; s < sessions; s++) {
      const choice = plan[Math.floor(random() * plan.length)]!;
      const minutes = choice.minutes[0] + random() * (choice.minutes[1] - choice.minutes[0]);
      const startHour = s === 0 ? 6 + Math.floor(random() * 4) : 17 + Math.floor(random() * 3);
      const startedAt = new Date(day.getTime() + startHour * 3600_000 + Math.floor(random() * 50) * 60_000);

      const input: WorkoutInput = {
        activityType: choice.type,
        startedAt: startedAt.toISOString(),
        endedAt: new Date(startedAt.getTime() + minutes * 60_000).toISOString(),
        durationSeconds: Math.round(minutes * 60),
        source: "shortcut",
        sourceName: "Preview Watch",
        ...(choice.hr
          ? (() => {
              const avg = Math.round(choice.hr[0] + random() * (choice.hr[1] - choice.hr[0]));
              // A sample every 5 s: a warm-up ramp, then the working average with intervals on top.
              const t0 = startedAt.getTime(), n = Math.floor((minutes * 60) / 5);
              const stream = Array.from({ length: n }, (_, i) => ({
                at: t0 + i * 5000,
                bpm: Math.min(i / 60, 1) * avg + (1 - Math.min(i / 60, 1)) * 95 + 14 * Math.sin(i / 40) + (random() - 0.5) * 8,
              }));
              const histogram = buildHistogram(stream, t0, t0 + minutes * 60_000);
              const series = buildSeries(stream, t0, t0 + minutes * 60_000);
              return { ...(histogram ? { heartRateHistogram: encodeHistogram(histogram) } : {}), ...(series ? { heartRateSeries: encodeSeries(series) } : {}), averageHeartRate: avg, minHeartRate: avg - Math.round(25 + random() * 20), maxHeartRate: avg + Math.round(15 + random() * 25) };
            })()
          : {}),
        ...(choice.km ? { distanceMeters: Math.round((choice.km[0] + random() * (choice.km[1] - choice.km[0])) * 1000) } : {}),
        activeEnergyKcal: Math.round(minutes * (6 + random() * 5)),
      };
      inputs.push(input);
    }
  }
  // Score in date order against the peaks seen so far, exactly as the import does.
  inputs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const observations = inputs.map((w) => ({ startedAt: w.startedAt, maxHeartRate: w.maxHeartRate }));
  for (const input of inputs) {
    const observed = trailingMaxHeartRate(observations, new Date(input.startedAt));
    const built = buildWorkout(input, (w) => scoreWithReference(w, DEFAULT_PROFILE, observed));
    if (input.heartRateSeries) SERIES.set(built.id, input.heartRateSeries);
    workouts.push(built);
  }
  return workouts;
}

const ALL = generate();

/**
 * Half a year of nights: sleep, HRV and resting heart rate wobbling around a baseline, with
 * hard days showing the next morning (lower HRV, higher resting HR) so the card has
 * something real to read. Rated by the real `readiness`.
 */
function generateNights(): RecoveryDay[] {
  const random = mulberry32(20261127);
  const effortByDay = new Map<string, number>();
  for (const w of ALL) effortByDay.set(w.startedAt.slice(0, 10), (effortByDay.get(w.startedAt.slice(0, 10)) ?? 0) + w.effort);
  const out: RecoveryDay[] = [];
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  for (let i = 200; i >= 0; i--) {
    const date = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    const yesterday = new Date(today.getTime() - (i + 1) * 86_400_000).toISOString().slice(0, 10);
    const strain = Math.min(1.5, (effortByDay.get(yesterday) ?? 0) / 150);
    if (random() < 0.06) continue; // a night the watch was charging
    out.push({
      date, source: "health-auto-export", recordedAt: `${date}T07:00:00Z`,
      sleepAsleepSeconds: Math.round((7.1 + (random() - 0.5) * 1.6) * 3600),
      sleepAwakenings: Math.floor(random() * 4),
      restingHeartRate: Math.round((52 + strain * 2.5 + (random() - 0.5) * 3) * 10) / 10,
      hrv: Math.round(58 - strain * 8 + (random() - 0.5) * 14),
      respiratoryRate: Math.round((14.5 + (random() - 0.5)) * 10) / 10,
    });
  }
  return out;
}
const NIGHTS = generateNights();

/** A slow downward drift with daily noise and a few skipped days. */
const WEIGHTS = (() => {
  const random = mulberry32(7);
  const out: { date: string; kg: number; measuredAt: string; source: "health-export"; recordedAt: string }[] = [];
  const today = new Date();
  for (let back = 330; back >= 0; back--) {
    if (random() < 0.2) continue;
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - back));
    const kg = Math.round((84 - (330 - back) * 0.009 + (random() - 0.5) * 1.6) * 10) / 10;
    const date = d.toISOString().slice(0, 10);
    out.push({ date, kg, measuredAt: `${date}T06:30:00.000Z`, source: "health-export", recordedAt: date });
  }
  return out;
})();

/** What the notifications table would hold: the real composers over the synthetic weeks, plus a failure. */
const NOTIFICATIONS = (() => {
  const out: AppNotification[] = [];
  const add = (kind: NotificationKind, html: string, at: Date, failed = false) => out.push({
    id: notificationId(at, Math.floor(at.getTime() / 1000 % 1e8).toString(16)), kind, title: titleOf(html), html, createdAt: at.toISOString(), link: NOTIFICATION_LINKS[kind],
    deliveries: [failed
      ? { channel: "telegram", status: "failed", at: at.toISOString(), error: "Telegram responded 400: Bad Request: can't parse entities" }
      : { channel: "telegram", status: "sent", at: at.toISOString() }],
  });
  for (let back = 6; back >= 0; back--) {
    const monday = resolveWindow(null, 1, new Date(Date.now() - back * 7 * 86_400_000)).to!;
    const { from, to } = resolveWindow(null, 12, new Date(monday.getTime() + 3600_000));
    const leadIn = new Date(from!.getTime() - TYPICAL_WINDOW_WEEKS * 7 * 86_400_000);
    const inWindow = ALL.filter((w) => { const t = new Date(w.startedAt); return t >= leadIn && t < to; });
    const report = reviewWeeks(inWindow, DEFAULT_GOALS, from!, to, { leadInWeeks: TYPICAL_WINDOW_WEEKS });
    add("weekly", composeWeeklySummary(report), new Date(monday.getTime() + 9 * 3600_000), back === 4);
    const thursday = new Date(monday.getTime() + (3 * 24 + 17) * 3600_000);
    if (thursday.getTime() < Date.now()) {
      const weekReport = reviewWeeks(ALL.filter((w) => w.startedAt < thursday.toISOString()), DEFAULT_GOALS, monday, new Date(monday.getTime() + 7 * 86_400_000));
      const text = weekReport.current && composeCheckIn(weekReport.current, DEFAULT_GOALS, thursday, "Europe/Amsterdam");
      if (text) add("checkin", text, thursday);
    }
    if (back === 2) add("milestones", "🏆 <b>Good week secured</b>\nFive sessions by Friday — anything else is extra.", new Date(monday.getTime() + (4 * 24 + 8) * 3600_000));
  }
  add("stale", "📵 <b>No data for 3 days</b> from:\n• the <b>workout export</b> — last seen Sat 21 Nov, 08:12, 3 days ago\nThe automation has probably stopped running.", new Date(Date.now() - 2 * 86_400_000));
  return out.sort((a, b) => a.id.localeCompare(b.id));
})();
/**
 * The Strength page's report, invented: two years of squat and bench e1RMs with a dip where
 * a synthetic setback sits, so the overlay can be reviewed. The shape is `buildLiftsReport`'s.
 */
const LIFTS = (() => {
  const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  const series = (slug: string, label: string, family: string, base: number, dipAt: number) => ({
    lift: { slug, family, label },
    points: Array.from({ length: 52 }, (_, i) => {
      const age = (51 - i) * 14, dip = Math.abs(age - dipAt) < 30 ? 0.9 : 1;
      const e1rm = Math.round((base + i * 0.4) * dip * 10) / 10, reps = 5, kg = Math.round(e1rm / 1.15 * 2) / 2;
      return { date: day(age), reps, kg, e1rm, e1rmWendler: Math.round(kg * (1 + reps / 30) * 10) / 10, estimator: "wendler", lowConfidence: false, program: i < 26 ? "Preview block A" : "Preview block B" };
    }),
  });
  const setback = (track: string, from: number, to: number, cause: string[], note: string, extra: Record<string, unknown> = {}) => ({
    track, start: day(from), end: day(to), affectedFrom: day(from + 3), clearOn: day(to - 3), affectedDays: from + 3 - (to - 3), ongoing: false, attributedTo: cause,
    skipped: 1, stopped: 1, reduced: 2, sources: [{ file: "Preview log.xlsx", cell: "Sheet1!H12", date: day(from), note }, { file: "Preview log.xlsx", cell: "Sheet1!H19", date: day(to), note: "easing back in" }], ...extra,
  });
  return {
    prs: [series("squat", "Squat", "squat", 140, 300), series("bench", "Bench", "bench", 100, 180), {
      // An incline logged at three bench notches: the lower the notch, the more weight it allows.
      lift: { slug: "incline-db-press", family: "bench", label: "Incline DB press" },
      points: Array.from({ length: 45 }, (_, i) => {
        const notch = String((i % 3) + 1), kg = Math.round((34 - (i % 3) * 3 + i * 0.12) * 2) / 2, reps = 8;
        const e1rm = Math.round(kg * (1 + reps / 30) * 10) / 10;
        return { date: day((44 - i) * 14), reps, kg, e1rm, e1rmWendler: e1rm, estimator: "wendler", lowConfidence: false, source: "block-log", session: "Preview", program: "Preview block B", variant: notch };
      }),
    }, {
      // Weighted pull-ups as the API sends them: `kg`/`e1rm` are the added load, `loadKg` the whole.
      lift: { slug: "pull-up", family: "pull", label: "Pull-up" },
      points: Array.from({ length: 26 }, (_, i) => {
        const bw = Math.round((82 - i * 0.15) * 10) / 10, added = 10 + Math.round(i / 3) * 2.5, reps = 5, total = bw + added;
        const e1 = Math.round(total * (1 + reps / 30) * 10) / 10;
        return { date: day((25 - i) * 28), reps, kg: added, loadKg: total, bodyweightKg: bw, bodyweightSource: "weight-table", e1rm: Math.round((e1 - bw) * 10) / 10, e1rmWendler: Math.round((e1 - bw) * 10) / 10,
          estimator: "wendler", lowConfidence: false, relative: Math.round(e1 / bw * 1000) / 1000, dots: 0, source: "block-log", session: "Preview" };
      }),
    }],
    repMax: [], blocks: [], weightsJoined: 0,
    get repMaxByVariant() {
      return repMaxesByVariant(this.prs.flatMap((s) => s.points.map((p: { date: string; kg: number; reps: number; loadKg?: number; variant?: string }) => ({
        lift: { ...s.lift, family: s.lift.family as LiftFamily }, date: p.date, kg: p.loadKg ?? p.kg, reps: p.reps, ...(p.variant ? { variant: p.variant } : {}),
      }))));
    },
    get repMaxFromLogs() {
      // The real calculation over the invented sets, with a few lighter high-rep sets mixed in.
      return repMaxesFromSets(this.prs.flatMap((s) => s.points.flatMap((p: { date: string; kg: number; reps: number; loadKg?: number }, i: number) => {
        const lift = { ...s.lift, family: s.lift.family as LiftFamily }, kg = p.loadKg ?? p.kg;
        // Odd rows stand for PR-log sets, which have no session to link to.
        const session = i % 2 ? {} : { session: p.date };
        return [{ lift, date: p.date, kg, reps: p.reps, source: `Preview log.xlsx Sheet1!F${i + 4}`, ...session }, { lift, date: p.date, kg: Math.round(kg * 0.8), reps: 10 + (i % 6), source: `Preview log.xlsx Sheet1!G${i + 4}`, ...session }];
      })));
    },
    setbacks: [
      setback("shoulder", 190, 160, ["BJJ"], "shoulder tweaked rolling yesterday", { side: "R" }),
      setback("knee", 310, 290, ["lifting"], "knee felt off on the second set", { side: "L" }),
      setback("illness", 420, 405, [], "head cold, short session", { detail: "cold" }),
      setback("neck", 60, 45, ["lifting"], "neck tweak on the last rep"),
    ],
  };
})();

/** In memory, like the annotations: the three newest start unread so the badge has something to show. */
/**
 * Logged lifting sessions, one on each synthetic strength workout's day: an older block in the
 * SBS shape ("Week N · Day k") and a newer one named by session, as the block log writes them.
 */
const SET_ROWS: SetRow[] = (() => {
  const random = mulberry32(42);
  const days = [...new Set(ALL.filter((w) => w.activityType === "strength").map((w) => w.startedAt.slice(0, 10)))].sort();
  const half = Math.floor(days.length / 2);
  const ex = (exercise: string, lift: string, family: LiftFamily, label: string, base: number, reps: number, sets: number) => ({ exercise, lift, family, label, base, reps, sets });
  const TEMPLATES: Record<string, ReturnType<typeof ex>[]> = {
    "Full Body A": [ex("Belted Squat", "squat", "squat", "Squat", 120, 5, 3), ex("3. Incline DB press", "incline-db-press", "bench", "Incline DB press", 32, 8, 3), ex("Chest supported row", "chest-supported-row", "other", "Chest supported row", 40, 10, 3), ex("Cable lateral raise", "cable-lateral-raise", "other", "Cable lateral raise", 7.5, 15, 2)],
    "Full Body B": [ex("Deadlift", "deadlift", "deadlift", "Deadlift", 160, 4, 3), ex("Bench press", "bench", "bench", "Bench", 92.5, 6, 3), ex("Weighted chin-ups", "chin-up", "pull", "Chin-up", 10, 6, 3)],
    "Push Hinge Pull": [ex("Overhead press", "ohp", "press", "Overhead press", 55, 6, 3), ex("Belted Snatch Grip RDL", "sg-rdl", "deadlift", "Snatch-grip RDL", 120, 6, 2), ex("Overhead cable bar tricep ext", "overhead-cable-bar-tricep-ext", "other", "Overhead cable bar tricep ext", 35, 15, 2)],
  };
  const rows: SetRow[] = [];
  days.forEach((date, i) => {
    const older = i < half;
    const program = older ? "Preview SBS block" : "Preview cable rack block";
    const k = older ? i : i - half;
    const title = Object.keys(TEMPLATES)[k % 3]!;
    const session = older ? `Week ${Math.floor(k / 3) + 1} · Day ${(k % 3) + 1}` : title;
    TEMPLATES[title]!.forEach((t, n) => {
      const kg = Math.round((t.base * (1 + k * 0.004)) * 2) / 2;
      const sets = Array.from({ length: t.sets }, (_, j) => ({ kg, reps: Math.max(1, t.reps - (j === t.sets - 1 && random() < 0.4 ? 1 : 0)) }));
      if (older && n === 0) sets.push({ kg, reps: t.reps, assumed: true } as never);
      if (t.family === "other" && random() < 0.3) sets.push({ kg, reps: 4, restPause: true } as never);
      const notes = [n === 0 && random() < 0.25 ? "felt heavy, belt on the last set" : "", older && n === 1 ? `written: ${sets.map((x) => x.reps).join(",")}` : "", n === 0 && k % 7 === 0 ? "session: deload-ish, short on sleep" : ""].filter(Boolean).join(" | ");
      rows.push({
        date, program, session, exercise: t.exercise, lift: t.lift, family: t.family, label: t.label, rowKg: kg,
        ...(t.exercise.startsWith("3.") ? { variant: "3" } : {}),
        // The newer block supersets its second and third exercises, as the log's boxes do.
        ...(!older && (n === 1 || n === 2) ? { superset: "A" } : {}), ...(t.family !== "other" ? { rir: (k % 3) } : { rir: 0 }),
        sets: JSON.stringify(sets), ...(notes ? { notes } : {}), source: older ? "sbs-log" : "block-log",
        sourceFile: `${program}.xlsx`, sourceCells: `Sheet1!A${10 + i * 6 + n} exercise · Sheet1!F${10 + i * 6 + n} result`,
      });
    });
  });
  return rows;
})();

let readThrough: string | undefined = NOTIFICATIONS[3]?.id;

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://localhost:${PORT}`);

  const send = (status: number, body: string | Uint8Array, type: string) => {
    response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
    response.end(body);
  };
  const json = (status: number, body: unknown) => send(status, JSON.stringify(body), "application/json");

  const appAsset = url.pathname.match(/^\/api\/app-assets\/([^/]+)$/)?.[1];
  if (appAsset && Object.hasOwn(assets, appAsset)) {
    if (appAsset === "app-version.json") return json(200, { version: await getAppVersion() });
    return send(200, await readFile(new URL(`../../public/app-assets/${appAsset}`, import.meta.url)), assets[appAsset]!);
  }

  if (url.pathname === "/" || url.pathname === "/api/dashboard") {
    return send(200, await readFile(PAGE, "utf8"), "text/html; charset=utf-8");
  }
  if (url.pathname === "/api/inbox") {
    response.writeHead(302, { location: "/api/dashboard?notifications" }); return response.end();
  }
  if (url.pathname === "/api/log") {
    return send(200, await readFile(new URL("../../public/log.html", import.meta.url), "utf8"), "text/html; charset=utf-8");
  }
  if (url.pathname === "/api/strength") {
    return send(200, await readFile(new URL("../../public/strength.html", import.meta.url), "utf8"), "text/html; charset=utf-8");
  }
  if (url.pathname === "/api/history") {
    return send(200, await readFile(new URL("../../public/workouts.html", import.meta.url), "utf8"), "text/html; charset=utf-8");
  }

  if (request.headers["x-api-key"] !== KEY) return json(401, { error: "Invalid or missing API key" });

  if (url.pathname === "/api/weekly/comparison") {
    if (request.method === "GET") return json(200, { from: comparisonFrom ?? null });
    try {
      let body = "";
      for await (const chunk of request) body += chunk.toString();
      const from = parseComparisonFrom(JSON.parse(body));
      comparisonFrom = from ?? undefined;
      return json(200, { from });
    } catch (error) { return json(400, { error: error instanceof Error ? error.message : "Invalid comparison date" }); }
  }
  if (url.pathname === "/api/weekly/annotation" && request.method === "POST") {
    try {
      let body = "";
      for await (const chunk of request) { body += chunk.toString(); if (body.length > 16000) return json(413, { error: "Annotation too large" }); }
      const parsed = parseWeekAnnotation(JSON.parse(body));
      if (parsed.annotation) annotations.set(parsed.weekStart, parsed.annotation); else annotations.delete(parsed.weekStart);
      return json(200, parsed);
    } catch (error) { return json(400, { error: error instanceof Error ? error.message : "Invalid annotation" }); }
  }

  // The lift routes read from/to as session dates (one day is from = to), not as a workout range.
  const range = resolveRange(url.pathname.startsWith("/api/lifts") ? new URLSearchParams() : url.searchParams);
  // Honour activityType exactly as the real endpoints do — a harness that silently drops a
  // filter reports success for a broken dashboard.
  const activity = url.searchParams.get("activityType");
  const inRange = ALL.filter((w) => {
    const at = new Date(w.startedAt);
    if (at < range.from || at >= range.to) return false;
    return !activity || w.activityType === normaliseActivityType(activity);
  });

  if (url.pathname === "/api/export") {
    // The real export's shape over the synthetic data: workouts and nights as stored rows, the rest empty.
    const now = new Date();
    const tables = Object.fromEntries(EXPORT_TABLES.map((t) => [t, [] as StoredRow[]])) as Record<ExportTable, StoredRow[]>;
    tables.workouts = ALL.map(({ id, ...rest }) => ({ partitionKey: `me|${rest.startedAt.slice(0, 7)}`, rowKey: `${rest.startedAt}|${id}`, id, ...rest }));
    tables.recovery = NIGHTS.map((d) => ({ partitionKey: `me|${d.date.slice(0, 4)}`, rowKey: d.date, ...d }));
    const derived = buildDerived({ workouts: ALL, recoveryDays: NIGHTS, weights: [], routes: [], profile: DEFAULT_PROFILE, goalSchedule: DEFAULT_GOALS, comparisonFrom: undefined, now });
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="workout-tracker-export-${now.toISOString().slice(0, 10)}.json"`, "cache-control": "no-store" });
    return response.end(JSON.stringify(buildExport(tables, derived, now)));
  }
  if (url.pathname === "/api/recovery/readiness") {
    const asOf = url.searchParams.get("asOf") ?? new Date().toISOString().slice(0, 10);
    return json(200, readiness(NIGHTS, ALL, asOf));
  }
  if (url.pathname === "/api/bodyweight") {
    const r = resolveRange(url.searchParams);
    const a = r.from.toISOString().slice(0, 10), b = r.to.toISOString().slice(0, 10);
    const weights = WEIGHTS.filter((w) => w.date >= a && w.date <= b);
    return json(200, { from: r.from.toISOString(), to: r.to.toISOString(), count: weights.length, weights });
  }
  if (url.pathname === "/api/weekly") {
    const weeks = Number(url.searchParams.get("weeks") ?? 12);
    const { from, to } = resolveWindow(url.searchParams.get("until"), weeks, new Date());
    if (!from) return json(400, { error: "'until' is not a valid date" });
    const leadIn = new Date(from.getTime() - TYPICAL_WINDOW_WEEKS * 7 * 86_400_000);
    const inWindow = ALL.filter((w) => { const at = new Date(w.startedAt); return at >= leadIn && at < to; });
    const report = reviewWeeks(inWindow, DEFAULT_GOALS, from, to, { leadInWeeks: TYPICAL_WINDOW_WEEKS, ...(comparisonFrom ? { comparisonFrom } : {}) });
    return json(200, { ...report, comparisonFrom: comparisonFrom ?? null, weeks: report.weeks.map((week) => { const pace = weekPace(ALL, week, new Date(), annotations.get(week.weekStart), DEFAULT_GOALS.excludeFromCount, comparisonFrom), outlook = weekOutlook(week, pace); return { ...week, recovery: weekRecovery(week, annotations.get(week.weekStart), new Date()), pace, ...(outlook ? { outlook } : {}), ...(annotations.has(week.weekStart) ? { annotation: annotations.get(week.weekStart) } : {}) }; }) });
  }
  if (url.pathname === "/api/summary") {
    const granularity = (url.searchParams.get("granularity") ?? "week") as Granularity;
    const observed = trailingMaxHeartRate(ALL, range.to);
    return json(200, {
      ...summarise(inRange, granularity, range.from, range.to, DEFAULT_PROFILE),
      profile: { restingHeartRate: 60, maxHeartRate: 185 },
      referenceMaxHeartRate: { bpm: observed ?? 185, observed: observed !== undefined },
      heartRateZoneModel: zoneModel(DEFAULT_PROFILE.restingHeartRate, observed ?? DEFAULT_PROFILE.maxHeartRate),
    });
  }
  if (url.pathname === "/api/notifications/read" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk.toString();
    const through = (JSON.parse(body || "{}") as { through?: string }).through;
    if (!through || !NOTIFICATION_ID.test(through)) return json(400, { error: "'through' must be a notification id" });
    readThrough = advanceReadMarker(readThrough, through);
    return json(200, { readThrough, unread: unreadCount(NOTIFICATIONS.map((n) => n.id), readThrough) });
  }
  if (url.pathname === "/api/notifications") {
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 100), after = url.searchParams.get("after");
    const rows = NOTIFICATIONS.filter((n) => !after || n.id > after).slice(0, limit + 1);
    const page = rows.slice(0, limit);
    return json(200, {
      unread: unreadCount(NOTIFICATIONS.map((n) => n.id), readThrough), ...(readThrough ? { readThrough } : {}),
      notifications: page.map(presentNotification), ...(page.length && rows.length > limit ? { next: page[page.length - 1]!.id } : {}),
    });
  }
  if (url.pathname === "/api/workouts/heartrate") {
    const id = url.searchParams.get("id") ?? "";
    const w = ALL.find((x) => x.id === id);
    const series = decodeSeries(SERIES.get(id));
    if (!w || !series) return json(404, { error: "No heart-rate stream stored for this workout" });
    return json(200, { id, startedAt: w.startedAt, ...series });
  }
  if (url.pathname === "/api/workouts/tags" && request.method === "POST") {
    try {
      let body = "";
      for await (const chunk of request) body += chunk.toString();
      const update = parseTagUpdate(JSON.parse(body));
      if (update.tags.length) tags.set(update.workoutId, update.tags); else tags.delete(update.workoutId);
      return json(200, { id: update.workoutId, tags: update.tags });
    } catch (error) {
      return json(400, { error: error instanceof Error ? error.message : "Invalid tags" });
    }
  }
  if (url.pathname === "/api/lifts") return json(200, LIFTS);
  if (url.pathname === "/api/lifts/sessions") {
    // The real grouping and filters over the invented rows, as the Function serves them.
    const sessions = filterSessions(buildSessions(SET_ROWS), parseSessionFilter(url.searchParams));
    if (url.searchParams.get("index") === "1") return json(200, { sessions: sessionIndex(sessions) });
    const dates = new Set(sessions.map((s) => s.date));
    const byDay = recordingsByDay(ALL.map((w) => ({ id: w.id, startedAt: w.startedAt, activityType: w.activityType, durationSeconds: w.durationSeconds, ...(w.averageHeartRate ? { averageHeartRate: w.averageHeartRate } : {}), effort: Math.round(w.effort) })), "Europe/Amsterdam");
    return json(200, { sessions, recordings: Object.fromEntries([...byDay].filter(([d]) => dates.has(d))), timeZone: "Europe/Amsterdam" });
  }
  if (url.pathname === "/api/lifts/ratings") return json(200, { ratings: ratingsFor(buildSessions(SET_ROWS)) });
  if (url.pathname === "/api/lifts/evaluation") {
    // The real evaluation over the invented sessions; no recovery rows in the preview.
    const sessions = buildSessions(SET_ROWS), id = url.searchParams.get("session");
    const session = id ? sessions.find((s) => s.id === id) : sessions[0];
    if (!session) return json(404, { error: `No lifting session ${id}` });
    const recordings = Object.fromEntries(recordingsByDay(ALL.map((w) => ({ id: w.id, startedAt: w.startedAt, activityType: w.activityType, durationSeconds: w.durationSeconds, ...(w.averageHeartRate ? { averageHeartRate: w.averageHeartRate } : {}), effort: Math.round(w.effort) })), "Europe/Amsterdam"));
    const scores = sessionScores(sessions);
    const priorScores = priorScoresFor(scores, session.date);
    const distribution = ratingDistribution(scores, session.date);
    return json(200, { ...evaluateSession({ session, sessions, recordings, priorScores }), ...(distribution ? { distribution } : {}), recording: recordings[session.date]?.[0] ?? null, timeZone: "Europe/Amsterdam" });
  }
  if (url.pathname === "/api/workouts/tags") return json(200, { tags: Object.fromEntries(tags) });
  if (url.pathname === "/api/workouts") {
    return json(200, {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      count: inRange.length,
      truncated: false,
      workouts: inRange.map((w) => ({ ...presentWorkout(w, DEFAULT_PROFILE.restingHeartRate, DEFAULT_PROFILE.maxHeartRate), label: displayName(w.activityType) })),
    });
  }
  return json(404, { error: "Not found" });
}).listen(PORT, () => {
  console.log(`Preview on http://localhost:${PORT}/api/dashboard   (API key: ${KEY})`);
  console.log(`${ALL.length} synthetic workouts generated`);
});
