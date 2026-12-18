import type { LiftSession, SessionExercise, SessionRecording, SessionSet } from "./liftSessions.js";
import { estimate1Rm, type Estimator, type PersonalCurve } from "./strength.js";

/**
 * How a lifting session went against everything logged before it.
 *
 * Every exercise is compared, as a lift and notch of its own (`slug|variant` — notch 1 and
 * notch 2 of the incline are different lifts), with four windows: the last time it was done,
 * the best of the previous six months, of twelve months, and of all time (the PR log and every
 * imported program back to 2011). Accessories compare by name, since that is their slug.
 *
 * The comparison is on **actual performance**: reps at the same weight first, because that
 * needs no formula, then the estimated 1RM from the sets as written. Reps in reserve are
 * mentioned, never added — an RIR is a judgement call and the log's are inconsistent.
 * Where the weight changed, the reps are compared with what the lift's rep curve (personal
 * where the rep-max board supports one, else Wendler) expects at the new weight.
 *
 * The session's **rating** is performance only: the mean of the per-lift outcomes. How long
 * it took, the heart rate and that morning's recovery are kept apart as context, and read
 * by explicit rules into a diagnosis ("looks rushed") — never blended into the rating.
 */

export type WindowKey = "last" | "6m" | "12m" | "all";
export const WINDOW_DAYS: Record<Exclude<WindowKey, "last">, number | undefined> = { "6m": 182, "12m": 365, all: undefined };

/** A set reduced to what is compared: the logged load (added load for a bodyweight lift, 0 for none) and reps. */
export interface PlainSet { kg: number; reps: number }

/** One earlier time a lift was done: a session of the log, or a line of the PR log. */
export interface Occurrence {
  date: string;
  sets: PlainSet[];
  /** The log session it belongs to; absent for the PR log. */
  sessionId?: string;
  source: "log" | "pr-log";
  /** Seconds the exercise's block took, from the elapsed-time stamps in the notes. */
  blockSeconds?: number;
}

export interface WhenSet extends PlainSet { date: string; source: Occurrence["source"] }

export interface WindowComparison {
  window: WindowKey;
  /** Sessions (and PR-log lines) of this lift in the window. */
  times: number;
  /** For `last`: the date it was done. */
  date?: string;
  /** For `last`: the sets of that time. */
  sets?: PlainSet[];
  /** The most reps in one set at today's working weight, and when. */
  bestReps?: WhenSet;
  /**
   * The most reps over the first N sets at today's working weight in one session, N being
   * today's number of sets there: three sets are not compared with two. Sessions with fewer
   * sets at the weight are left out.
   */
  bestTotal?: { reps: number; sets: number; date: string };
  /** Today's best set at the weight minus `bestReps`. */
  repDelta?: number;
  totalDelta?: number;
  /** When today's weight was never used in the window: the closest weight, and what it predicts. */
  nearest?: WhenSet & { expectedReps?: number };
  /**
   * The other way round: the heaviest weight done for at least today's best reps, when it is
   * heavier than today's — "100 × 5 today, but 105 × 5 in March". Absent when nothing heavier
   * was done for as many reps, and for lifts where the number is not load (assisted).
   */
  heavierForReps?: WhenSet & { kgDelta: number };
  heaviestKg?: number;
  /** The best estimated 1RM, from actual sets (no RIR), and today's as a percentage of it. */
  bestE1rm?: WhenSet & { e1rm: number };
  e1rmPct?: number;
}

export type Outcome = "record" | "up" | "held" | "down" | "first";

export interface ExerciseEvaluation {
  /** Index into the session's exercises. */
  index: number;
  exercise: string;
  key: string;
  label: string;
  variant?: string;
  /** The heaviest weight of the day's sets, the one compared. */
  workingKg: number;
  bestReps: number;
  totalReps: number;
  sets: PlainSet[];
  e1rm?: number;
  estimator?: Estimator;
  rir?: number;
  windows: WindowComparison[];
  /** Against last time. "record" when it beats every earlier time at this weight or on e1RM. */
  outcome: Outcome;
  /** The widest window whose best it beat. */
  record?: Exclude<WindowKey, "last">;
  /** Heavier than any working weight in the last six months. */
  heavierThanUsual?: boolean;
  /** −2 … +2, what the rating averages. */
  score: number;
  /** How much the score counts in the session's rating: {@link COMPOUND_WEIGHT} for a main lift, 1 for an accessory. */
  weight: number;
  /** A main lift within {@link NEAR_BEST_PCT}% of its 12-month best estimated 1RM, short of beating it. */
  nearBest?: boolean;
  /** Near best, and level with it: the 12-month best estimated 1RM tied, not beaten. */
  matchedBest?: boolean;
  /** Change against the reference, relative, for ranking standouts. */
  change: number;
  /** One line, for a list. */
  headline: string;
  /** Other facts worth a line. */
  notes: string[];
  blockSeconds?: number;
  lastBlockSeconds?: number;
}

export interface Rating {
  key: "excellent" | "good" | "average" | "below" | "poor";
  label: string;
  /** The mean of the per-lift scores, −2 … +2. */
  score: number;
  counts: Record<Outcome, number>;
  /**
   * Where the score sits among the sessions of the 12 months before (0–100), when there were
   * at least {@link MIN_PRIOR_SESSIONS}; the band is then read from it. Otherwise the band is
   * read from the score itself.
   */
  percentile?: number;
  /** How many earlier sessions the percentile is against. */
  against?: number;
}

/**
 * Bands against your own sessions, best first: the top 15% are excellent, the next 25% good,
 * the middle 30% average, the next 20% below average, the bottom 10% poor. A program that
 * sets records every week would otherwise make every session "excellent".
 */
export const RELATIVE_BANDS: ReadonlyArray<[number, Rating["key"]]> = [[85, "excellent"], [60, "good"], [30, "average"], [10, "below"], [0, "poor"]];
export const RATING_LABELS: Record<Rating["key"], string> = { excellent: "Excellent", good: "Good", average: "Average", below: "Below average", poor: "Poor" };
export const MIN_PRIOR_SESSIONS = 20;
export const RATING_WINDOW_DAYS = 365;

/** Percent of `prior` below `score`, ties counting half. */
export function percentileOf(score: number, prior: readonly number[]): number {
  let below = 0, equal = 0;
  for (const p of prior) { if (p < score) below++; else if (p === score) equal++; }
  return Math.round(((below + equal / 2) / prior.length) * 100);
}

/** The band for a score: against the earlier sessions when there are enough, else on the score's own scale. */
export function band(score: number, prior: readonly number[] = []): Pick<Rating, "key" | "label" | "percentile" | "against"> {
  if (prior.length >= MIN_PRIOR_SESSIONS) {
    const percentile = percentileOf(score, prior);
    const key = RELATIVE_BANDS.find(([min]) => percentile >= min)![1];
    return { key, label: RATING_LABELS[key], percentile, against: prior.length };
  }
  const key: Rating["key"] = score >= 0.9 ? "excellent" : score >= 0.35 ? "good" : score > -0.35 ? "average" : score > -0.9 ? "below" : "poor";
  return { key, label: RATING_LABELS[key] };
}

export interface Context {
  durationSeconds?: number;
  averageHeartRate?: number;
  effort?: number;
  /** The last stamp written in the notes: the log's own idea of how long it took. */
  loggedSeconds?: number;
  typical?: { durationSeconds?: number; averageHeartRate?: number; effort?: number; sessions: number; basis: string };
  durationRatio?: number;
  heartRateDelta?: number;
  recovery?: "above" | "usual" | "below";
  blocks: Block[];
}

export interface Block { exercises: string[]; fromSeconds: number; toSeconds?: number }

export interface Diagnosis { key: string; tone: "good" | "neutral" | "caution"; headline: string; because: string[] }

export interface SessionEvaluation {
  sessionId: string;
  date: string;
  title: string;
  program: string;
  rating?: Rating;
  diagnosis: Diagnosis;
  standouts: Array<{ index: number; exercise: string; headline: string; tone: "good" | "caution" }>;
  exercises: ExerciseEvaluation[];
  context: Context;
}

export interface EvaluationInput {
  session: LiftSession;
  /** Every session, any order; the target and anything on or after its date are ignored. */
  sessions: readonly LiftSession[];
  /** The long-term PR log's dated sets. */
  prLog?: ReadonlyArray<{ date: string; lift: string; kg: number; reps: number }>;
  curves?: ReadonlyMap<string, PersonalCurve>;
  /** Watch recordings by local day. */
  recordings?: Readonly<Record<string, readonly SessionRecording[]>>;
  /** That morning's recovery band, from readiness. */
  recovery?: "above" | "usual" | "below";
  /** Every occurrence of every lift ({@link historyIndex}); built here when absent. */
  index?: ReadonlyMap<string, readonly Occurrence[]>;
  /** The scores of the sessions in the 12 months before, for the relative band ({@link sessionScores}). */
  priorScores?: readonly number[];
}

const SAME_KG = 0.01;

export function liftKey(e: Pick<SessionExercise, "lift" | "variant">): string {
  return `${e.lift.slug}|${e.variant ?? ""}`;
}

/** The sets that count: written, not prescribed-only, not a rest-pause or myo mini-set. */
export function plainSets(sets: readonly SessionSet[]): PlainSet[] {
  return sets
    .filter((s) => !s.assumed && !s.restPause && !s.myo && s.reps > 0)
    .map((s) => ({ kg: typeof s.kg === "number" ? s.kg : 0, reps: s.reps }));
}

/** Elapsed-time stamps in a note: `8:55` is 8 min 55 s since the session started; `1:02:30` has hours. */
export function parseElapsed(note: string): number | undefined {
  const m = /^(\d{1,3}):([0-5]\d)(?::([0-5]\d))?(?=\s|$|[^\d:])/.exec(note.trim());
  if (!m) return undefined;
  return m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
}

/**
 * The session cut into blocks at its stamps: a stamp on an exercise ends the stretch since the
 * previous stamp. Exercises after the last stamp form an open block.
 */
export function sessionBlocks(session: Pick<LiftSession, "exercises">): Block[] {
  const blocks: Block[] = [];
  let from = 0, current: string[] = [];
  for (const e of session.exercises) {
    current.push(e.exercise);
    const stamp = e.notes.map(parseElapsed).find((s): s is number => s !== undefined);
    if (stamp !== undefined && stamp > from) {
      blocks.push({ exercises: current, fromSeconds: from, toSeconds: stamp });
      from = stamp; current = [];
    }
  }
  if (current.length && blocks.length) blocks.push({ exercises: current, fromSeconds: from });
  return blocks;
}

function blockSecondsOf(blocks: readonly Block[], exercise: string): number | undefined {
  const b = blocks.find((x) => x.exercises.includes(exercise));
  return b?.toSeconds !== undefined ? b.toSeconds - b.fromSeconds : undefined;
}

function shiftDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Bodyweight lifts carry added load; assisted ones carry assistance. Neither has a meaningful 1RM on the logged number. */
function loadIsMeaningful(slug: string, family: string): boolean {
  return family !== "pull" && slug !== "assisted-pull-up";
}

/** More on the bar is more — except where the number is assistance. */
function heavierIsBetter(slug: string): boolean {
  return slug !== "assisted-pull-up";
}

function bestE1rmOf(sets: readonly PlainSet[], curve: PersonalCurve | undefined): { set: PlainSet; e1rm: number; estimator: Estimator } | undefined {
  let best: { set: PlainSet; e1rm: number; estimator: Estimator } | undefined;
  for (const s of sets) {
    if (s.kg <= 0) continue;
    const est = estimate1Rm(s.kg, s.reps, curve);
    if (!best || est.e1rm > best.e1rm) best = { set: s, e1rm: est.e1rm, estimator: est.estimator };
  }
  return best;
}

/** Reps a lifter good for `from` would do at `kg`, by the curve; undefined when the curve says none. */
export function expectedReps(from: PlainSet, kg: number, curve: PersonalCurve | undefined): number | undefined {
  if (from.kg <= 0 || kg <= 0) return undefined;
  const k = curve?.k ?? 0.0333;
  const oneRm = from.reps <= 1 ? from.kg : from.kg * (1 + k * from.reps);
  if (kg >= oneRm) return kg <= oneRm * 1.001 ? 1 : 0;
  return round1((oneRm / kg - 1) / k);
}

function heaviest(sets: readonly PlainSet[]): number {
  return sets.reduce((m, s) => Math.max(m, s.kg), 0);
}

function compareWindow(
  window: WindowKey, occs: readonly Occurrence[], today: { kg: number; best: number; atWeight: readonly number[]; e1rm?: number },
  curve: PersonalCurve | undefined, meaningful: boolean, heavierBetter = true,
): WindowComparison {
  const out: WindowComparison = { window, times: occs.length };
  if (window === "last" && occs[0]) { out.date = occs[0].date; out.sets = occs[0].sets; }
  if (!occs.length) return out;

  let bestReps: WhenSet | undefined, bestTotal: { reps: number; sets: number; date: string } | undefined;
  let nearest: WhenSet | undefined, heaviestKg = 0, bestE1: (WhenSet & { e1rm: number }) | undefined;
  let heavierForReps: WhenSet | undefined;
  for (const o of occs) {
    const theirs: number[] = [];
    for (const s of o.sets) {
      heaviestKg = Math.max(heaviestKg, s.kg);
      // Heaviest for at least today's reps; among equal weights the most reps.
      if (heavierBetter && s.reps >= today.best && s.kg > today.kg + SAME_KG
        && (!heavierForReps || s.kg > heavierForReps.kg + SAME_KG || (Math.abs(s.kg - heavierForReps.kg) < SAME_KG && s.reps > heavierForReps.reps))) {
        heavierForReps = { ...s, date: o.date, source: o.source };
      }
      if (Math.abs(s.kg - today.kg) < SAME_KG) {
        theirs.push(s.reps);
        if (!bestReps || s.reps > bestReps.reps) bestReps = { ...s, date: o.date, source: o.source };
      }
      // Closest weight. Between two equally close weights (100 and 105 around 102.5), the set
      // whose reps are nearer today's — a single at 105 says little about a five at 102.5.
      // At the same weight the most reps, then the most recent (occurrences come newest first).
      const gap = Math.abs(s.kg - today.kg), best = nearest ? Math.abs(nearest.kg - today.kg) : Infinity;
      const tie = nearest !== undefined && Math.abs(gap - best) < SAME_KG;
      const sameKg = tie && Math.abs(s.kg - nearest!.kg) < SAME_KG;
      if (gap < best - SAME_KG
        || (sameKg && s.reps > nearest!.reps)
        || (tie && !sameKg && Math.abs(s.reps - today.best) < Math.abs(nearest!.reps - today.best))) nearest = { ...s, date: o.date, source: o.source };
    }
    // Only where both did more than one set: a single set is already the best-set comparison.
    const n = today.atWeight.length;
    if (n > 1 && theirs.length >= n) {
      const total = theirs.slice(0, n).reduce((a, b) => a + b, 0);
      if (!bestTotal || total > bestTotal.reps) bestTotal = { reps: total, sets: n, date: o.date };
    }
    if (meaningful) {
      const e = bestE1rmOf(o.sets, curve);
      if (e && (!bestE1 || e.e1rm > bestE1.e1rm)) bestE1 = { ...e.set, date: o.date, source: o.source, e1rm: e.e1rm };
    }
  }
  out.heaviestKg = heaviestKg;
  if (heavierForReps) out.heavierForReps = { ...heavierForReps, kgDelta: Math.round((heavierForReps.kg - today.kg) * 100) / 100 };
  if (bestReps) {
    out.bestReps = bestReps;
    out.repDelta = today.best - bestReps.reps;
  } else if (nearest) {
    const exp = meaningful ? expectedReps(nearest, today.kg, curve) : undefined;
    out.nearest = { ...nearest, ...(exp !== undefined ? { expectedReps: exp } : {}) };
  }
  if (bestTotal) { out.bestTotal = bestTotal; out.totalDelta = today.atWeight.reduce((a, b) => a + b, 0) - bestTotal.reps; }
  if (bestE1) {
    out.bestE1rm = bestE1;
    if (today.e1rm !== undefined) out.e1rmPct = Math.round((today.e1rm / bestE1.e1rm) * 1000) / 10;
  }
  return out;
}

function kgText(kg: number): string {
  return `${Number.isInteger(kg) ? kg : kg.toFixed(kg * 4 === Math.round(kg * 4) ? 2 : 1).replace(/0$/, "")} kg`;
}
function setText(s: PlainSet): string { return s.kg ? `${kgText(s.kg)} × ${s.reps}` : `${s.reps} reps`; }
function plural(n: number, word: string): string { return `${n} ${word}${Math.abs(n) === 1 ? "" : "s"}`; }
function monthYear(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}

const WINDOW_WORDS: Record<Exclude<WindowKey, "last">, string> = { "6m": "6 months", "12m": "12 months", all: "all time" };

function evaluateExercise(
  index: number, e: SessionExercise, occs: readonly Occurrence[], date: string, curve: PersonalCurve | undefined, blockSeconds: number | undefined,
): ExerciseEvaluation | undefined {
  const sets = plainSets(e.sets);
  if (!sets.length) return undefined;
  const meaningful = loadIsMeaningful(e.lift.slug, e.lift.family), heavier = heavierIsBetter(e.lift.slug);
  // The weight compared is the top set's — the highest estimated 1RM — so a heavy single
  // before three working fives does not turn the day into "one rep at 107.5". Without a
  // meaningful 1RM (bodyweight, assisted, unloaded) it is the heaviest.
  const e1 = meaningful ? bestE1rmOf(sets, curve) : undefined;
  const workingKg = e1 ? e1.set.kg : heaviest(sets);
  const atWeight = sets.filter((s) => Math.abs(s.kg - workingKg) < SAME_KG);
  const bestReps = Math.max(...atWeight.map((s) => s.reps));
  const totalReps = atWeight.reduce((n, s) => n + s.reps, 0);
  const today = { kg: workingKg, best: bestReps, atWeight: atWeight.map((s) => s.reps), ...(e1 ? { e1rm: e1.e1rm } : {}) };

  const within = (days: number | undefined) => (days === undefined ? occs : occs.filter((o) => o.date >= shiftDays(date, -days)));
  const windows: WindowComparison[] = [
    compareWindow("last", occs.slice(0, 1), today, curve, meaningful, heavier),
    compareWindow("6m", within(WINDOW_DAYS["6m"]), today, curve, meaningful, heavier),
    compareWindow("12m", within(WINDOW_DAYS["12m"]), today, curve, meaningful, heavier),
    compareWindow("all", occs, today, curve, meaningful, heavier),
  ];
  const last = windows[0]!;
  const notes: string[] = [];
  const above = sets.filter((s) => s.kg > workingKg + SAME_KG);
  if (above.length) notes.push(`Also ${above.map(setText).join(", ")} — heavier, compared below on the working sets.`);
  if (e.rir !== undefined && e.rir > 0) notes.push(`Logged with ${plural(e.rir, "rep")} in reserve — compared as done, not added.`);

  // --- against last time ---------------------------------------------------------
  let outcome: Outcome = "first", change = 0, headline: string;
  const todayText = atWeight.length > 1 ? `${setText({ kg: workingKg, reps: bestReps })} (${totalReps} reps over ${atWeight.length} sets)` : setText({ kg: workingKg, reps: bestReps });
  if (!occs.length) {
    headline = `${todayText} — first time logged`;
  } else if (last.bestReps) {
    const d = last.repDelta!, td = last.totalDelta ?? 0;
    outcome = d > 0 ? "up" : d < 0 ? "down" : td > 0 ? "up" : td < 0 ? "down" : "held";
    change = (d !== 0 ? d / last.bestReps.reps : td / Math.max(1, last.bestTotal?.reps ?? 1));
    const over = last.bestTotal ? ` over ${last.bestTotal.sets} sets` : "";
    const vs = d !== 0 ? `${d > 0 ? "+" : "−"}${plural(Math.abs(d), "rep")} on the best set`
      : td !== 0 ? `same best set, ${td > 0 ? "+" : "−"}${plural(Math.abs(td), "rep")}${over}` : "same as";
    headline = `${todayText} — ${vs}${vs === "same as" ? "" : " vs"} last time (${setText(last.bestReps)}${last.bestTotal ? `, ${last.bestTotal.reps} reps${over}` : ""})`;
  } else if (last.nearest) {
    const n = last.nearest, exp = n.expectedReps;
    const heavier = workingKg > n.kg;
    if (exp !== undefined) {
      const d = round1(bestReps - exp);
      // More weight and more reps than the curve predicts is progress, however small the margin;
      // a lighter weight has to beat it by a full rep, and a loss always needs a full rep.
      outcome = d >= 1 || (heavier && d > 0) ? "up" : d <= -1 ? "down" : "held";
      change = exp > 0 ? d / exp : 0;
      headline = `${todayText} — ${heavier ? "heavier" : "lighter"} than last time (${setText(n)}); the curve expects about ${Math.round(exp)}, so ${outcome === "up" ? "better than expected" : outcome === "down" ? "reps dropped more than expected" : "in line"}`;
    } else {
      // No curve to trade weight for reps: only a clear win or loss on both counts says anything.
      const better = heavier ? workingKg > n.kg : workingKg < n.kg;
      outcome = bestReps >= n.reps && better ? "up" : bestReps <= n.reps && !better ? (bestReps < n.reps ? "down" : "held") : "held";
      change = (bestReps - n.reps) / Math.max(1, n.reps);
      headline = `${todayText} — ${workingKg > n.kg ? "heavier" : "lighter"} than last time (${setText(n)})`;
    }
  } else {
    headline = todayText;
  }

  // --- records -----------------------------------------------------------------------
  let record: ExerciseEvaluation["record"];
  for (const w of windows.slice(1).reverse()) {
    if (!w.times) continue;
    const key = w.window as Exclude<WindowKey, "last">;
    // A rep record at the weight must also beat every heavier set of the window: 28 × 16 is no record beside 30 × 16.
    const beatsReps = w.repDelta !== undefined && w.repDelta > 0 && !occs
      .filter((o) => key === "all" || o.date >= shiftDays(date, -(WINDOW_DAYS[key] ?? 0)))
      .some((o) => o.sets.some((s) => s.kg > workingKg + SAME_KG && s.reps >= bestReps));
    const beatsE1 = w.e1rmPct !== undefined && w.e1rmPct > 100;
    const heavierEver = heavier && w.heaviestKg !== undefined && workingKg > 0 && workingKg > w.heaviestKg + SAME_KG && bestReps >= 1;
    if (beatsReps || beatsE1 || heavierEver) { record = key; break; }
  }
  // Only a 12-month or all-time record counts as one: beating the last six months at one weight
  // is routine when weights move every week. A 6-month best is still named, and scores as up.
  if (record && occs.length && record !== "6m") outcome = "record";
  else if (record === "6m" && outcome !== "first") outcome = "up";
  const six = windows[1]!;
  const heavierThanUsual = heavier && workingKg > 0 && six.times > 0 && six.heaviestKg !== undefined && workingKg > six.heaviestKg + SAME_KG;
  if (heavierThanUsual) notes.push(`More weight than anything in the last 6 months (heaviest ${kgText(six.heaviestKg!)}).`);

  // --- window lines ----------------------------------------------------------------
  let said: WhenSet | undefined, saidHeavier: WhenSet | undefined;
  for (const w of windows.slice(1)) {
    if (!w.times) continue;
    const words = WINDOW_WORDS[w.window as Exclude<WindowKey, "last">];
    // A wider window with the same best as a narrower one adds nothing.
    if (w.bestReps && w.repDelta !== undefined && w.repDelta < 0 && !(said && said.date === w.bestReps.date && said.reps === w.bestReps.reps)) {
      said = w.bestReps;
      notes.push(`Best ${workingKg ? `at ${kgText(workingKg)}` : "without load"} in ${words}: ${w.bestReps.reps} reps (${monthYear(w.bestReps.date)}${w.bestReps.source === "pr-log" ? ", PR log" : ""}) — ${Math.round((bestReps / w.bestReps.reps) * 100)}% of it.`);
    }
    const h = w.heavierForReps;
    if (h && !(saidHeavier && saidHeavier.date === h.date && saidHeavier.kg === h.kg && saidHeavier.reps === h.reps)) {
      saidHeavier = h;
      notes.push(`Heavier for ${plural(bestReps, "rep")} or more in ${words}: ${setText(h)} (${monthYear(h.date)}${h.source === "pr-log" ? ", PR log" : ""}) — ${kgText(h.kgDelta)} more than today.`);
    }
    if (w.window === "all" && w.bestE1rm && w.e1rmPct !== undefined && w.e1rmPct < 100) {
      notes.push(`Estimated 1RM ${round1(e1!.e1rm)} kg is ${w.e1rmPct}% of your all-time best (${setText(w.bestE1rm)}, ${monthYear(w.bestE1rm.date)}).`);
    }
  }

  let score = outcome === "record" ? 2 : outcome === "up" ? 1 : outcome === "held" ? 0 : outcome === "down" ? (change <= -0.15 ? -2 : -1) : 0;
  // A main lift close to its year's best is a good day whatever last time was: a single
  // fewer rep on a heavy bench near its best is not the same as losing ground.
  const compound = e.lift.family !== "other";
  const twelve = windows[2]!;
  const nearBest = compound && outcome !== "record" && outcome !== "first" && twelve.e1rmPct !== undefined && twelve.e1rmPct >= NEAR_BEST_PCT;
  // Level with the best (the same set again) is a tie, not "within 0%".
  const matchedBest = nearBest && twelve.e1rmPct! >= 100;
  if (nearBest) {
    score = Math.max(score, 1);
    const best = `${setText(twelve.bestE1rm!)}, ${monthYear(twelve.bestE1rm!.date)}`;
    notes.unshift(matchedBest
      ? `Matches your 12-month best estimated 1RM (${best}).`
      : `Within ${Math.round((100 - twelve.e1rmPct!) * 10) / 10}% of your 12-month best estimated 1RM (${best}).`);
  }
  return {
    index, exercise: e.exercise, key: liftKey(e), label: e.lift.label, ...(e.variant ? { variant: e.variant } : {}),
    workingKg, bestReps, totalReps, sets,
    ...(e1 ? { e1rm: e1.e1rm, estimator: e1.estimator } : {}),
    ...(e.rir !== undefined ? { rir: e.rir } : {}),
    windows, outcome, ...(record ? { record } : {}), ...(heavierThanUsual ? { heavierThanUsual } : {}),
    score, weight: compound ? COMPOUND_WEIGHT : 1, ...(nearBest ? { nearBest } : {}), ...(matchedBest ? { matchedBest } : {}), change: Math.round(change * 1000) / 1000, headline, notes,
    ...(blockSeconds !== undefined ? { blockSeconds } : {}),
  };
}

/** Every earlier time each lift was done, newest first, keyed `slug|variant`. */
export function occurrencesBefore(
  date: string, sessions: readonly LiftSession[], prLog: EvaluationInput["prLog"] = [],
): Map<string, Occurrence[]> {
  const byKey = new Map<string, Occurrence[]>();
  const add = (key: string, o: Occurrence) => (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(o);
  for (const s of sessions) {
    if (s.date >= date) continue;
    const blocks = sessionBlocks(s);
    for (const e of s.exercises) {
      const sets = plainSets(e.sets);
      if (!sets.length) continue;
      const block = blockSecondsOf(blocks, e.exercise);
      add(liftKey(e), { date: s.date, sets, sessionId: s.id, source: "log", ...(block !== undefined ? { blockSeconds: block } : {}) });
    }
  }
  // The PR log has no notches; it is the plain lift's history.
  for (const p of prLog) if (p.date < date && p.reps > 0) add(`${p.lift}|`, { date: p.date, sets: [{ kg: p.kg, reps: p.reps }], source: "pr-log" });
  for (const list of byKey.values()) list.sort((a, b) => b.date.localeCompare(a.date) || (a.source === "log" ? -1 : 1));
  return byKey;
}

function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** How many earlier sessions the typical duration and heart rate come from. */
export const TYPICAL_SESSIONS = 6;

function sessionContext(input: EvaluationInput): Context {
  const { session, sessions, recordings = {} } = input;
  const rec = (recordings[session.date] ?? [])[0];
  const blocks = sessionBlocks(session);
  const stamps = blocks.map((b) => b.toSeconds).filter((t): t is number => t !== undefined);
  const ctx: Context = {
    blocks,
    ...(rec ? { durationSeconds: rec.durationSeconds } : {}),
    ...(rec?.averageHeartRate ? { averageHeartRate: rec.averageHeartRate } : {}),
    ...(rec?.effort !== undefined ? { effort: rec.effort } : {}),
    ...(stamps.length ? { loggedSeconds: Math.max(...stamps) } : {}),
    ...(input.recovery ? { recovery: input.recovery } : {}),
  };
  // Typical: the same session's last few recordings; failing that, any session in the last 90 days.
  const earlier = [...sessions].filter((s) => s.date < session.date).sort((a, b) => b.date.localeCompare(a.date));
  const recOf = (s: LiftSession) => (recordings[s.date] ?? [])[0];
  let basis = `the last sessions of ${session.title}`;
  let pool = earlier.filter((s) => s.title === session.title && recOf(s)).slice(0, TYPICAL_SESSIONS);
  if (pool.length < 2) {
    basis = "your sessions of the last 90 days";
    pool = earlier.filter((s) => s.date >= shiftDays(session.date, -90) && recOf(s)).slice(0, TYPICAL_SESSIONS * 2);
  }
  if (pool.length >= 2) {
    const recs = pool.map(recOf).filter((r): r is SessionRecording => !!r);
    const dur = median(recs.map((r) => r.durationSeconds));
    const hr = median(recs.flatMap((r) => (r.averageHeartRate ? [r.averageHeartRate] : [])));
    const eff = median(recs.flatMap((r) => (r.effort !== undefined ? [r.effort] : [])));
    ctx.typical = {
      sessions: recs.length, basis,
      ...(dur !== undefined ? { durationSeconds: Math.round(dur) } : {}),
      ...(hr !== undefined ? { averageHeartRate: Math.round(hr) } : {}),
      ...(eff !== undefined ? { effort: Math.round(eff) } : {}),
    };
    if (dur && rec) ctx.durationRatio = Math.round((rec.durationSeconds / dur) * 100) / 100;
    if (hr !== undefined && rec?.averageHeartRate) ctx.heartRateDelta = Math.round(rec.averageHeartRate - hr);
  }
  return ctx;
}

/**
 * Main lifts (squat, bench, deadlift, press, pull-up and row families) count this many times
 * an accessory: near a PR on the bench says more about the day than a few reps lost on rear
 * delt flyes at the end of it.
 */
export const COMPOUND_WEIGHT = 3;
/** A main lift at or above this share of its 12-month best estimated 1RM scores at least as "up". */
export const NEAR_BEST_PCT = 97;

export function rate(exercises: readonly ExerciseEvaluation[], prior: readonly number[] = []): Rating | undefined {
  const counts: Record<Outcome, number> = { record: 0, up: 0, held: 0, down: 0, first: 0 };
  for (const e of exercises) counts[e.outcome]++;
  const compared = exercises.filter((e) => e.outcome !== "first");
  if (!compared.length) return undefined;
  const weight = compared.reduce((n, e) => n + (e.weight ?? 1), 0);
  const score = Math.round((compared.reduce((n, e) => n + e.score * (e.weight ?? 1), 0) / weight) * 100) / 100;
  return { ...band(score, prior), score, counts };
}

/** A session this much shorter than usual counts as short; this many bpm lower, as easy on the heart. */
export const SHORT_RATIO = 0.85;
export const LOWER_HR_BPM = 5;

function minutes(seconds: number): string { return `${Math.round(seconds / 60)} min`; }

/** The rules that read performance against context. One per case, checked in order. */
export function diagnose(rating: Rating | undefined, ctx: Context): Diagnosis {
  const because: string[] = [];
  const shorter = ctx.durationRatio !== undefined && ctx.durationRatio < SHORT_RATIO;
  const longer = ctx.durationRatio !== undefined && ctx.durationRatio > 2 - SHORT_RATIO;
  const hrLower = ctx.heartRateDelta !== undefined && ctx.heartRateDelta <= -LOWER_HR_BPM;
  const hrHigher = ctx.heartRateDelta !== undefined && ctx.heartRateDelta >= LOWER_HR_BPM;
  if (ctx.durationSeconds && ctx.typical?.durationSeconds) because.push(`${minutes(ctx.durationSeconds)} against a usual ${minutes(ctx.typical.durationSeconds)}`);
  if (ctx.averageHeartRate && ctx.typical?.averageHeartRate) because.push(`average heart rate ${Math.round(ctx.averageHeartRate)} against a usual ${ctx.typical.averageHeartRate} bpm`);
  if (ctx.recovery) because.push(`recovery ${ctx.recovery === "usual" ? "about usual" : `${ctx.recovery} your usual`} that morning`);
  const v = (key: string, tone: Diagnosis["tone"], headline: string): Diagnosis => ({ key, tone, headline, because });
  if (!rating) return v("no-history", "neutral", "Nothing earlier to compare with");
  // Read off the band, so the words agree with the rating beside them (relative when it is).
  const down = rating.key === "below" || rating.key === "poor", up = rating.key === "good" || rating.key === "excellent";
  if (down && shorter && (hrLower || ctx.heartRateDelta === undefined)) return v("rushed", "caution", "Looks rushed — shorter and easier on the heart than usual, and the numbers dropped");
  if (down && shorter) return v("short", "caution", "Shorter than usual, and the numbers dropped — less rest between sets?");
  if (down && ctx.recovery === "below") return v("off-day", "caution", "Off day — recovery was below your usual that morning");
  if (down && (hrHigher || longer)) return v("hard-work", "caution", "Hard work for less — the session cost more than usual and gave less; fatigue?");
  if (down) return v("below", "caution", "Below your recent level");
  if (up && shorter) return v("strong-quick", "good", "Strong and quick — better numbers in less time");
  if (up) return v("strong", "good", ctx.recovery === "below" ? "Strong day, despite recovery below your usual" : "Strong day");
  if (shorter) return v("efficient", "good", "Efficient — the same numbers in less time");
  return v("on-par", "neutral", "On par with your recent sessions");
}

/** The evaluation of one session against everything before it. */
export function evaluateSession(input: EvaluationInput): SessionEvaluation {
  const { session } = input;
  const occs = input.index ? before(input.index, session.date) : occurrencesBefore(session.date, input.sessions, input.prLog);
  const blocks = sessionBlocks(session);
  const exercises: ExerciseEvaluation[] = [];
  session.exercises.forEach((e, i) => {
    const list = occs.get(liftKey(e)) ?? [];
    const ev = evaluateExercise(i, e, list, session.date, input.curves?.get(e.lift.slug), blockSecondsOf(blocks, e.exercise));
    if (!ev) return;
    const lastLog = list.find((o) => o.source === "log");
    if (ev.blockSeconds !== undefined && lastLog?.blockSeconds !== undefined && lastLog === list[0]) ev.lastBlockSeconds = lastLog.blockSeconds;
    if (ev.outcome === "down" && ev.blockSeconds !== undefined && ev.lastBlockSeconds !== undefined && ev.blockSeconds < ev.lastBlockSeconds * 0.8) {
      ev.notes.push(`Its block took ${minutes(ev.blockSeconds)} against ${minutes(ev.lastBlockSeconds)} last time — less rest?`);
    }
    exercises.push(ev);
  });
  const rating = rate(exercises, input.priorScores);
  const context = sessionContext(input);
  const ranked = (pred: (e: ExerciseEvaluation) => boolean, by: (e: ExerciseEvaluation) => number) => exercises.filter(pred).sort((a, b) => by(a) - by(b));
  const recordRank = { all: 0, "12m": 1, "6m": 2 } as const;
  // Main lifts first, then the size of the record, then the size of the change.
  const main = (e: ExerciseEvaluation) => (e.weight > 1 ? 0 : 100);
  const good = ranked((e) => e.outcome === "record" || !!e.nearBest || (e.outcome === "up" && e.change >= 0.1),
    (e) => main(e) + (e.record ? recordRank[e.record] : e.nearBest ? 3 : 4) * 10 - e.change).slice(0, 3);
  const bad = ranked((e) => e.outcome === "down" && (e.score <= -2 || (e.weight > 1 && !e.nearBest)), (e) => main(e) + e.change).slice(0, 2);
  const standouts = [
    ...good.map((e) => ({ index: e.index, exercise: e.exercise, tone: "good" as const, headline: `${e.record ? (e.record === "all" ? "All-time record" : `Best in ${WINDOW_WORDS[e.record]}`) : e.matchedBest ? "Matched your best" : e.nearBest ? "Near your best" : "Big step up"}: ${e.headline}` })),
    ...bad.map((e) => ({ index: e.index, exercise: e.exercise, tone: "caution" as const, headline: `Dropped: ${e.headline}` })),
  ];
  return {
    sessionId: session.id, date: session.date, title: session.title, program: session.program,
    ...(rating ? { rating } : {}), diagnosis: diagnose(rating, context), standouts, exercises, context,
  };
}

/** Every occurrence of every lift, newest first: the history all sessions are judged against. */
export function historyIndex(sessions: readonly LiftSession[], prLog: EvaluationInput["prLog"] = []): Map<string, Occurrence[]> {
  return occurrencesBefore("9999-12-31", sessions, prLog);
}

function before(index: ReadonlyMap<string, readonly Occurrence[]>, date: string): Map<string, Occurrence[]> {
  const out = new Map<string, Occurrence[]>();
  for (const [key, list] of index) out.set(key, list.filter((o) => o.date < date));
  return out;
}

/** Each session's performance score (the rating's mean), from one shared index. Sessions with nothing to compare are absent. */
export function sessionScores(
  sessions: readonly LiftSession[], prLog?: EvaluationInput["prLog"], curves?: EvaluationInput["curves"],
): Map<string, { date: string; score: number }> {
  const index = historyIndex(sessions, prLog);
  const out = new Map<string, { date: string; score: number }>();
  for (const session of sessions) {
    const ev = evaluateSession({ session, sessions, index, ...(curves ? { curves } : {}) });
    if (ev.rating) out.set(session.id, { date: session.date, score: ev.rating.score });
  }
  return out;
}

/** The scores of the sessions in the {@link RATING_WINDOW_DAYS} before `date`. */
export function priorScoresFor(scores: ReadonlyMap<string, { date: string; score: number }>, date: string): number[] {
  const from = shiftDays(date, -RATING_WINDOW_DAYS);
  return [...scores.values()].filter((s) => s.date < date && s.date >= from).map((s) => s.score);
}

/** The year a session's rating is read against, for drawing: each earlier session and the bands' edges. */
export interface RatingDistribution {
  /** The sessions of the {@link RATING_WINDOW_DAYS} before, lowest score first. */
  sessions: Array<{ id: string; date: string; score: number }>;
  /**
   * Each band's span on the score scale, worst first. An edge sits halfway between the highest
   * score of one band and the lowest of the next, so a dot's band is the one it is drawn in.
   * A band no earlier session fell into is absent.
   */
  bands: Array<{ key: Rating["key"]; label: string; from: number; to: number }>;
}

/**
 * The previous year's sessions and where the bands fall among them — the same set and the same
 * percentile rule {@link band} rates the session against. Absent under {@link MIN_PRIOR_SESSIONS}.
 */
export function ratingDistribution(
  scores: ReadonlyMap<string, { date: string; score: number }>, date: string, lo = -2, hi = 2,
): RatingDistribution | undefined {
  const from = shiftDays(date, -RATING_WINDOW_DAYS);
  const sessions = [...scores].filter(([, s]) => s.date < date && s.date >= from)
    .map(([id, s]) => ({ id, date: s.date, score: s.score })).sort((a, b) => a.score - b.score || a.date.localeCompare(b.date));
  if (sessions.length < MIN_PRIOR_SESSIONS) return undefined;
  const prior = sessions.map((s) => s.score);
  const keyOf = (score: number) => RELATIVE_BANDS.find(([min]) => percentileOf(score, prior) >= min)![1];
  const bands: RatingDistribution["bands"] = [];
  for (const s of sessions) {
    const key = keyOf(s.score), last = bands[bands.length - 1];
    if (last && last.key === key) { last.to = s.score; continue; }
    if (last) { const edge = round2((last.to + s.score) / 2); last.to = edge; bands.push({ key, label: RATING_LABELS[key], from: edge, to: s.score }); }
    else bands.push({ key, label: RATING_LABELS[key], from: Math.min(lo, s.score), to: s.score });
  }
  bands[bands.length - 1]!.to = Math.max(hi, sessions[sessions.length - 1]!.score);
  return { sessions, bands };
}

function round2(n: number): number { return Math.round(n * 100) / 100; }

/** Every session's rating against its own previous year — the lifting log's column. */
export function ratingsFor(
  sessions: readonly LiftSession[], prLog?: EvaluationInput["prLog"], curves?: EvaluationInput["curves"],
): Record<string, Pick<Rating, "key" | "label" | "score" | "percentile" | "against">> {
  return ratingsFromScores(sessionScores(sessions, prLog, curves));
}

/** {@link ratingsFor} from scores already computed, so a cache of them serves the list too. */
export function ratingsFromScores(
  scores: ReadonlyMap<string, { date: string; score: number }>,
): Record<string, Pick<Rating, "key" | "label" | "score" | "percentile" | "against">> {
  const out: Record<string, Pick<Rating, "key" | "label" | "score" | "percentile" | "against">> = {};
  for (const [id, s] of scores) out[id] = { ...band(s.score, priorScoresFor(scores, s.date)), score: s.score };
  return out;
}
