import { ratingTerms } from "../domain/recovery.js";
import type { ApiCall } from "./tools.js";

/**
 * Briefs: the same data the MCP tools serve, rendered as a few short lines of plain text.
 *
 * They exist for the phone's on-device model (Apple's Foundation Models), which reads about
 * 4,000 tokens in total — instructions, question, every tool result and its own answer. One
 * MCP tool result (a lifting session's evaluation, a lift's history) is bigger than that on
 * its own. So the server does the selecting and the arithmetic here, and the small model only
 * picks a brief and phrases the answer. Every number in a brief is one the dashboard shows.
 *
 * Pure: the API and today's date are injected.
 */

export const BRIEF_TOPICS = ["lift", "lift-sessions", "session", "readiness", "weeks", "training", "workouts", "weight", "recovery"] as const;
export type BriefTopic = (typeof BRIEF_TOPICS)[number];

export class BriefArgumentError extends Error {
  override readonly name = "BriefArgumentError";
}

export interface Brief {
  topic: BriefTopic;
  text: string;
}

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const s = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LINES = 40;

function unwrap({ status, body }: { status: number; body: unknown }): unknown {
  if (status >= 200 && status < 300) return body;
  const message = isRecord(body) && "error" in body ? String(body["error"]) : `HTTP ${status}`;
  throw new Error(message);
}

/** One decimal, no trailing ".0". */
const r1 = (n: number): string => String(Math.round(n * 10) / 10);
export function hours(seconds: number): string {
  const total = Math.round(seconds / 60);
  const h = Math.floor(total / 60), m = total % 60;
  return h === 0 ? `${m} min` : `${h} h ${String(m).padStart(2, "0")} min`;
}
const pct = (n: number): string => `${Math.round(n * 100)}%`;
const signed = (n: number, unit = ""): string => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${r1(Math.abs(n))}${unit}`;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function render(topic: BriefTopic, lines: string[]): Brief {
  const kept = lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `(${lines.length - MAX_LINES} more lines left out)`] : lines;
  return { topic, text: kept.join("\n") };
}

function intParam(params: Record<string, string>, key: string, min: number, max: number, fallback: number): number {
  const raw = params[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new BriefArgumentError(`'${key}' must be an integer from ${min} to ${max}`);
  return n;
}

// ── Lifts ────────────────────────────────────────────────────────────────────

interface LiftId { slug: string; family: string; label: string }

const liftOf = (entry: Rec): LiftId | undefined => {
  const l = entry["lift"];
  if (!isRecord(l)) return undefined;
  return { slug: String(l["slug"] ?? ""), family: String(l["family"] ?? ""), label: String(l["label"] ?? l["slug"] ?? "") };
};

/** "Pull ups", "pull-up", "bench" → comparable tokens. */
const normalise = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const singular = (v: string): string => v.replace(/(?<=[a-z])s(?=-|$)/g, "");

/**
 * The lift a spoken name means, best match first: exact slug or label, then the family's own
 * lift ("bench" → bench, not close-grip bench), then any slug or label containing it.
 */
export function rankLifts(lifts: LiftId[], query: string): LiftId[] {
  const q = singular(normalise(query));
  if (!q) return [];
  const score = (l: LiftId): number => {
    const slug = singular(normalise(l.slug)), label = singular(normalise(l.label)), family = singular(normalise(l.family));
    if (slug === q || label === q) return 4;
    if (family === q && slug === family) return 3;
    if (family === q) return 2;
    if (slug.includes(q) || label.includes(q) || q.split("-").every((w) => label.includes(w))) return 1;
    return 0;
  };
  return lifts
    .map((l, i) => ({ l, i, score: score(l) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.l);
}

/** A set as written. Pull-ups store the added load in `kg` and bodyweight + added in `loadKg`. */
function setText(p: Rec): string {
  const kg = num(p["kg"]), load = num(p["loadKg"]);
  const reps = num(p["reps"]) ?? "?";
  if (load !== undefined && kg !== undefined && Math.abs(load - kg) > 0.05) return kg === 0 ? `bodyweight × ${reps}` : `bodyweight + ${r1(kg)} kg × ${reps}`;
  return kg === undefined || kg === 0 ? `${reps} reps` : `${r1(kg)} kg × ${reps}`;
}

export function ordinal(n: number): string {
  const tens = n % 100, ones = n % 10;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

export function liftBrief(body: unknown, query: string, today: string): Brief {
  const prs = isRecord(body) ? arr(body["prs"]) : [];
  const known = prs.map(liftOf).filter((l): l is LiftId => !!l);
  const ranked = rankLifts(known, query);
  const lift = ranked[0];
  if (!lift) {
    return render("lift", [`No lift matches "${query}". Lifts on record: ${known.map((l) => l.label).join(", ")}.`]);
  }
  const entry = prs.find((e) => liftOf(e)?.slug === lift.slug)!;
  const points = arr(entry["points"]).filter((p) => num(p["e1rm"]) !== undefined && typeof p["date"] === "string");
  const addedLoad = points.some((p) => num(p["loadKg"]) !== undefined && Math.abs(num(p["loadKg"])! - (num(p["kg"]) ?? 0)) > 0.05);
  const lines = [`${lift.label}. e1RM = estimated one-rep max in kg (from the lifter's own rep curve)${addedLoad ? ", counting only the load added to bodyweight" : ""}.`];
  if (points.length === 0) return render("lift", [...lines, "No dated sets on record."]);

  const best = (from: string | undefined) => points.filter((p) => !from || String(p["date"]) >= from).reduce<Rec | undefined>((b, p) => (!b || num(p["e1rm"])! > num(b["e1rm"])! ? p : b), undefined);
  const describe = (p: Rec) => `${r1(num(p["e1rm"])!)} (${setText(p)} on ${p["date"]})`;
  const ever = best(undefined)!;
  const year = best(addDays(today, -365));
  lines.push(`Best ever: ${describe(ever)}.`);
  lines.push(year ? `Best in the last 12 months: ${describe(year)}.` : "Nothing logged in the last 12 months.");

  const recent = points.slice(-8).reverse();
  const latest = recent[0]!;
  lines.push(`Latest is ${pct(num(latest["e1rm"])! / num(ever["e1rm"])!)} of the best ever.`);
  // Only a real three-month comparison: a gap of years says nothing about the trend.
  const quarter = points.filter((p) => String(p["date"]) <= addDays(String(latest["date"]), -90)).at(-1);
  if (quarter && String(quarter["date"]) >= addDays(String(latest["date"]), -180)) lines.push(`Three months before the latest (${quarter["date"]}): e1RM ${r1(num(quarter["e1rm"])!)}, so ${signed(num(latest["e1rm"])! - num(quarter["e1rm"])!, " kg")} since.`);
  lines.push("Latest top sets, newest first:");
  for (const p of recent) {
    const rir = num(p["rir"]);
    const notes = [rir !== undefined ? `${rir} in reserve` : undefined, p["submax"] === true ? "not to failure" : undefined, s(p["variant"]) ? `variant ${p["variant"]}` : undefined].filter(Boolean);
    lines.push(`- ${p["date"]}: ${setText(p)}${notes.length ? ` (${notes.join(", ")})` : ""}, e1RM ${r1(num(p["e1rm"])!)}`);
  }
  if (recent.some((p) => p["submax"] === true)) lines.push("Sets not taken to failure understate strength: their e1RM is a floor.");
  const others = ranked.slice(1, 6).map((l) => l.label);
  if (others.length) lines.push(`Other lifts matching "${query}": ${others.join(", ")}.`);
  return render("lift", lines);
}

function sessionSets(exercise: Rec): string {
  const sets = arr(exercise["sets"]);
  if (sets.length === 0) return "no sets";
  // Runs of identical sets collapse: "90 kg × 8 ×3".
  const out: string[] = [];
  let prev = "", run = 0;
  for (const set of sets) {
    const t = setText(set);
    if (t === prev) run++;
    else {
      if (prev) out.push(run > 1 ? `${prev} ×${run}` : prev);
      prev = t; run = 1;
    }
  }
  out.push(run > 1 ? `${prev} ×${run}` : prev);
  return out.join(", ");
}

export function liftSessionsBrief(sessionsBody: unknown, ratingsBody: unknown, query: string | undefined, limit: number): Brief {
  const sessions = isRecord(sessionsBody) ? arr(sessionsBody["sessions"]) : [];
  const ratings = isRecord(ratingsBody) && isRecord(ratingsBody["ratings"]) ? ratingsBody["ratings"] : {};
  const needle = query ? singular(normalise(query)) : undefined;
  const matches = (e: Rec): boolean => {
    if (!needle) return true;
    const l = liftOf(e);
    return [l?.slug, l?.label, s(e["exercise"])].some((v) => !!v && singular(normalise(v)).includes(needle));
  };
  const picked = sessions.filter((x) => arr(x["exercises"]).some(matches)).slice(0, limit);
  if (picked.length === 0) return render("lift-sessions", [query ? `No logged lifting session has an exercise matching "${query}".` : "No lifting sessions logged in that period."]);
  const lines = [query ? `Lifting sessions with "${query}", newest first:` : "Lifting sessions, newest first:"];
  for (const x of picked) {
    const id = String(x["id"] ?? x["date"]);
    const rating = isRecord(ratings[id]) ? ratings[id] : undefined;
    const ratingText = rating ? ` — rated ${String(rating["label"]).toLowerCase()} (${ordinal(Number(rating["percentile"]))} percentile of the year before)` : "";
    const exercises = arr(x["exercises"]);
    lines.push(`${x["date"]} "${x["title"] ?? x["program"] ?? "session"}"${ratingText}, ${exercises.length} exercises:`);
    for (const e of exercises.filter((e) => matches(e) && arr(e["sets"]).length > 0).slice(0, needle ? 4 : 12)) {
      const rir = num(e["rir"]);
      lines.push(`- ${liftOf(e)?.label ?? e["exercise"]}: ${sessionSets(e)}${rir !== undefined ? ` (${rir} in reserve)` : ""}`);
    }
  }
  return render("lift-sessions", lines);
}

export function sessionBrief(body: unknown): Brief {
  if (!isRecord(body)) return render("session", ["No evaluation available."]);
  const lines = [`Lifting session ${body["date"]}${s(body["title"]) ? ` "${body["title"]}"` : ""}${s(body["program"]) ? ` (${body["program"]})` : ""}.`];
  const rating = isRecord(body["rating"]) ? body["rating"] : undefined;
  if (rating) {
    const counts = isRecord(rating["counts"]) ? rating["counts"] : {};
    const tally = ["record", "up", "held", "down"].filter((k) => num(counts[k])).map((k) => `${counts[k]} ${k === "record" ? (counts[k] === 1 ? "record" : "records") : k}`).join(", ");
    lines.push(`Rating: ${rating["label"]}${num(rating["percentile"]) !== undefined ? `, ${ordinal(num(rating["percentile"])!)} percentile of the ${rating["against"] ?? ""} sessions in the year before` : ""}${tally ? ` (${tally})` : ""}.`);
  }
  const diagnosis = isRecord(body["diagnosis"]) ? body["diagnosis"] : undefined;
  if (diagnosis) {
    const because = Array.isArray(diagnosis["because"]) ? (diagnosis["because"] as unknown[]).map(String) : [];
    lines.push(`Diagnosis: ${diagnosis["headline"]}${because.length ? ` — ${because.join("; ")}` : ""}.`);
  }
  lines.push("Per exercise, against the last time and the best at the same weight:");
  for (const e of arr(body["exercises"]).slice(0, 16)) lines.push(`- ${e["label"] ?? e["exercise"]}: ${e["headline"]}`);
  return render("session", lines);
}

// ── Readiness, weeks, training, workouts ────────────────────────────────────

export function readinessBrief(body: unknown): Brief {
  if (!isRecord(body)) return render("readiness", ["No readiness available."]);
  const lines: string[] = [`Readiness for ${body["asOf"]}.`];
  const verdict = isRecord(body["verdict"]) ? body["verdict"] : undefined;
  if (verdict) {
    const because = Array.isArray(verdict["because"]) ? (verdict["because"] as unknown[]).map(String) : [];
    lines.push(`Verdict: ${verdict["headline"]}${because.length ? ` (${because.join("; ")})` : ""}.`);
  }
  const recovery = isRecord(body["recovery"]) ? body["recovery"] : undefined;
  const rating = recovery && isRecord(recovery["rating"]) ? recovery["rating"] : undefined;
  if (recovery && rating) {
    lines.push(`Last night's recovery: ${rating["score"]}/100, "${rating["label"]}", ${recovery["band"] === "usual" ? "about usual" : `${recovery["band"]} usual`} against the previous ${isRecord(recovery["usual"]) ? recovery["usual"]["days"] : 60} nights${recovery["stale"] === true ? " (data is stale)" : ""}.`);
    // Each part with its points, its share of the total and what it adds, then the sum: so a
    // question like "why only 80?" can be answered from the brief alone.
    const parts = arr(rating["components"]);
    const terms = ratingTerms(parts.map((c) => ({ key: String(c["key"] ?? c["label"]), label: String(c["label"]), score: num(c["score"]) ?? NaN, weight: num(c["weight"]) ?? NaN })));
    const ok = terms.length === parts.length && terms.every((t) => Number.isFinite(t.adds));
    parts.forEach((c, i) => {
      const t = ok ? terms[i]! : undefined;
      lines.push(`- ${c["label"]}: ${c["detail"]}${t ? ` → ${t.score}/100 points, weighs ${Math.round(t.share * 100)}%, adds ${t.adds.toFixed(1)}` : ""}`);
    });
    if (ok && terms.length) {
      const sum = terms.reduce((n, t) => n + t.adds, 0);
      lines.push(`How it adds up: ${terms.map((t) => t.adds.toFixed(1)).join(" + ")} = ${sum.toFixed(1)}, shown as ${rating["score"]} (each part's points × its weight; missing parts drop out and the rest are weighed up).`);
    }
  } else lines.push("No recovery rating for last night.");
  const load = isRecord(body["load"]) ? body["load"] : undefined;
  if (load) {
    lines.push(`Training load: acute:chronic ratio ${num(load["ratio"])?.toFixed(2) ?? "?"} (${load["band"]}); effort ${load["last7Effort"]} in the last 7 days against a typical ${load["typical7Effort"]}.`);
  }
  return render("readiness", lines);
}

/**
 * `body` holds more weeks than are shown (`show`), so the streak — complete weeks at good or
 * better, as the dashboard counts it — can be counted past the listed ones. The week in
 * progress never breaks it.
 */
export function weeksBrief(body: unknown, today: string, show: number): Brief {
  const weeks = isRecord(body) ? arr(body["weeks"]) : [];
  if (weeks.length === 0) return render("weeks", ["No weeks to report."]);
  const lines = ["Weekly goals, newest week first. Verdict ladder: perfect (every target) > very good > good > short."];
  const isOpen = (w: Rec) => addDays(String(w["weekStart"]), 7) > today;
  const complete = weeks.filter((w) => !isOpen(w));
  let streak = 0;
  for (const w of [...complete].reverse()) {
    if (w["verdict"] === "short") break;
    streak++;
  }
  lines.push(`Current streak: ${streak === complete.length ? "at least " : ""}${streak} complete ${streak === 1 ? "week" : "weeks"} at good or better.`);
  for (const w of [...weeks].reverse().slice(0, show)) {
    const open = isOpen(w);
    const targets = arr(w["targets"]).map((t) => `${t["label"]} ${t["actual"]}/${t["sessions"]}`).join(", ");
    const ratio = num(w["effortRatio"]);
    const n = num(w["totalSessions"]) ?? 0;
    lines.push(`Week of ${w["weekStart"]}${open ? " (in progress)" : ""}: ${open ? "so far " : ""}${w["verdict"]}; ${n} ${n === 1 ? "session" : "sessions"} (${targets}); effort ${Math.round(num(w["effort"]) ?? 0)}${ratio !== undefined ? `, ${pct(ratio)} of typical` : ""}.`);
  }
  return render("weeks", lines);
}

export function trainingBrief(body: unknown, days: number, activity: string | undefined): Brief {
  if (!isRecord(body) || !isRecord(body["totals"])) return render("training", ["No training summary available."]);
  const t = body["totals"];
  const km = (m: unknown) => (num(m) ? `, ${r1(num(m)! / 1000)} km` : "");
  const lines = [
    `Last ${days} days${activity ? ` (${activity} only)` : ""}: ${t["workouts"]} workouts on ${t["activeDays"]} days, ${hours(num(t["durationSeconds"]) ?? 0)}${km(t["distanceMeters"])}, effort ${Math.round(num(t["effort"]) ?? 0)} TRIMP.`,
  ];
  const by = arr(body["byActivity"]);
  if (by.length) {
    lines.push("By activity:");
    for (const a of by) lines.push(`- ${a["label"]}: ${a["workouts"]}×, ${hours(num(a["durationSeconds"]) ?? 0)}${km(a["distanceMeters"])}, effort ${Math.round(num(a["effort"]) ?? 0)}`);
  }
  return render("training", lines);
}

export function workoutsBrief(body: unknown, limit: number, timeZone: string): Brief {
  const all = isRecord(body) ? arr(body["workouts"]) : [];
  const kept = all.slice(-limit).reverse();
  if (kept.length === 0) return render("workouts", ["No workouts in that period."]);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const lines = [`Workouts, newest first (${kept.length} of ${all.length} in range; local time):`];
  for (const w of kept) {
    const when = s(w["startedAt"]) ? day.format(new Date(String(w["startedAt"]))).replace(",", "") : "?";
    const hr = num(w["averageHeartRate"]);
    const dist = num(w["distanceMeters"]);
    lines.push(`- ${when} ${w["label"] ?? w["activityType"]}: ${hours(num(w["durationSeconds"]) ?? 0)}${dist ? `, ${r1(dist / 1000)} km` : ""}${hr ? `, avg HR ${Math.round(hr)}` : ""}${num(w["effort"]) !== undefined ? `, effort ${Math.round(num(w["effort"])!)}` : ""}`);
  }
  return render("workouts", lines);
}

// ── Body weight, recovery ───────────────────────────────────────────────────

export function weightBrief(body: unknown, days: number): Brief {
  const weights = (isRecord(body) ? arr(body["weights"]) : []).filter((w) => num(w["kg"]) !== undefined && typeof w["date"] === "string");
  if (weights.length === 0) return render("weight", [`No weigh-ins in the last ${days} days.`]);
  const kg = (w: Rec) => num(w["kg"])!;
  const mean = (ws: Rec[]) => ws.reduce((a, w) => a + kg(w), 0) / ws.length;
  const last = weights.at(-1)!;
  const lastDate = String(last["date"]), firstDate = String(weights[0]!["date"]);
  const endWeek = weights.filter((w) => String(w["date"]) > addDays(lastDate, -7));
  const startWeek = weights.filter((w) => String(w["date"]) < addDays(firstDate, 7));
  const lo = weights.reduce((a, w) => (kg(w) < kg(a) ? w : a)), hi = weights.reduce((a, w) => (kg(w) > kg(a) ? w : a));
  const lines = [
    `Body weight, last ${days} days: ${weights.length} weigh-ins.`,
    `Latest: ${r1(kg(last))} kg on ${lastDate}.`,
    `7-day average now ${r1(mean(endWeek))} kg; at the start of the period (${firstDate}) ${r1(mean(startWeek))} kg; change ${signed(mean(endWeek) - mean(startWeek), " kg")}.`,
    `Lowest ${r1(kg(lo))} kg (${lo["date"]}), highest ${r1(kg(hi))} kg (${hi["date"]}).`,
  ];
  return render("weight", lines);
}

export function recoveryBrief(body: unknown): Brief {
  const rows = (isRecord(body) ? arr(body["days"]) : []).filter((d) => num(d["sleepAsleepSeconds"]) !== undefined || isRecord(d["rating"]));
  if (rows.length === 0) return render("recovery", ["No recovery data in that period."]);
  const typical = isRecord(body) && isRecord(body["typical"]) ? body["typical"] : undefined;
  const lines = ["Recovery per night (dated by the morning it ends), newest first:"];
  if (typical) {
    lines.push(`Typical night: ${num(typical["asleepSeconds"]) ? hours(num(typical["asleepSeconds"])!) : "?"} asleep, HRV ${typical["hrv"] ?? "?"} ms, resting HR ${typical["restingHeartRate"] ?? "?"} bpm.`);
  }
  for (const d of [...rows].reverse()) {
    const rating = isRecord(d["rating"]) ? d["rating"] : undefined;
    const parts = [
      rating ? `rating ${rating["score"]} (${rating["label"]})` : undefined,
      num(d["sleepAsleepSeconds"]) ? `slept ${hours(num(d["sleepAsleepSeconds"])!)}` : undefined,
      num(d["hrv"]) ? `HRV ${Math.round(num(d["hrv"])!)} ms` : undefined,
      num(d["restingHeartRate"]) ? `resting HR ${d["restingHeartRate"]}` : undefined,
      num(d["steps"]) ? `${d["steps"]} steps` : undefined,
    ].filter(Boolean);
    lines.push(`- ${d["date"]}: ${parts.join(", ")}`);
  }
  return render("recovery", lines);
}

// ── Dispatch ────────────────────────────────────────────────────────────────

export function isBriefTopic(v: string): v is BriefTopic {
  return (BRIEF_TOPICS as readonly string[]).includes(v);
}

/**
 * Builds one brief. `params` are the query string; `today` is the local date (YYYY-MM-DD).
 * Unknown or malformed parameters throw `BriefArgumentError` (a 400).
 */
export async function buildBrief(api: ApiCall, topic: BriefTopic, params: Record<string, string>, today: string, timeZone: string): Promise<Brief> {
  const date = (key: string): string | undefined => {
    const v = params[key];
    if (v === undefined || v === "" || v === "latest") return undefined;
    if (!DATE.test(v)) throw new BriefArgumentError(`'${key}' must be YYYY-MM-DD`);
    return v;
  };
  switch (topic) {
    case "lift": {
      const lift = params["lift"]?.trim();
      if (!lift) throw new BriefArgumentError("'lift' is required, e.g. bench, squat, deadlift, pull-up");
      return liftBrief(unwrap(await api("api/lifts", {})), lift, today);
    }
    case "lift-sessions": {
      const lift = params["lift"]?.trim() || undefined;
      const limit = intParam(params, "limit", 1, 12, lift ? 6 : 3);
      const from = date("from") ?? addDays(today, lift ? -365 : -60);
      const query: Record<string, string> = { from, to: date("to") ?? today };
      const [sessions, ratings] = await Promise.all([api("api/lifts/sessions", query), api("api/lifts/ratings", {})]);
      return liftSessionsBrief(unwrap(sessions), ratings.status === 200 ? ratings.body : undefined, lift, limit);
    }
    case "session": {
      const session = params["session"];
      if (session && session !== "latest" && !/^\d{4}-\d{2}-\d{2}(~[a-z0-9-]+)?$/.test(session)) throw new BriefArgumentError("'session' must be YYYY-MM-DD or 'latest'");
      return sessionBrief(unwrap(await api("api/lifts/evaluation", session && session !== "latest" ? { session } : {})));
    }
    case "readiness": {
      const asOf = date("date");
      return readinessBrief(unwrap(await api("api/recovery/readiness", asOf ? { asOf } : {})));
    }
    case "weeks": {
      const weeks = intParam(params, "weeks", 1, 26, 4);
      return weeksBrief(unwrap(await api("api/weekly", { weeks: "52", until: "today" })), today, weeks);
    }
    case "training": {
      const days = intParam(params, "days", 1, 3650, 28);
      const activity = params["activity"]?.trim() || undefined;
      const query: Record<string, string> = { days: String(days), granularity: "month" };
      if (activity) query["activityType"] = activity;
      return trainingBrief(unwrap(await api("api/summary", query)), days, activity);
    }
    case "workouts": {
      // The endpoint keeps the oldest 2,000 rows; a year stays well under that, so the newest survive.
      const days = intParam(params, "days", 1, 365, 14);
      const limit = intParam(params, "limit", 1, 20, 10);
      const activity = params["activity"]?.trim() || undefined;
      const query: Record<string, string> = { days: String(days) };
      if (activity) query["activityType"] = activity;
      return workoutsBrief(unwrap(await api("api/workouts", query)), limit, timeZone);
    }
    case "weight": {
      const days = intParam(params, "days", 7, 3650, 30);
      return weightBrief(unwrap(await api("api/bodyweight", { days: String(days) })), days);
    }
    case "recovery": {
      const days = intParam(params, "days", 1, 30, 7);
      return recoveryBrief(unwrap(await api("api/recovery/data", { days: String(days) })));
    }
  }
}
