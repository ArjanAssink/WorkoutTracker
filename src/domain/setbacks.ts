import type { LiftFamily } from "./strength.js";

/**
 * Setbacks: injuries, tweaks and illnesses read out of the training logs' own notes, merged
 * into episodes (one body part, notes less than three weeks apart). They are drawn behind the
 * Strength page's lift lines so a dip can be read against what was going on at the time.
 *
 * The episodes are derived outside the app, from the workbooks, by the scripts kept with the
 * personal archive; this module only validates what is imported and decides which setbacks
 * belong on which lift's chart. Every episode keeps its sources — workbook, exact cell, date,
 * the note as written — so any band on the chart can be traced back to what was typed.
 */

export const SETBACK_TRACKS = [
  "shoulder", "neck", "elbow", "knee", "lower back", "upper back", "hip", "wrist/hand",
  "pec", "ribs", "lat/tricep", "leg", "surgery", "illness",
] as const;
export type SetbackTrack = (typeof SETBACK_TRACKS)[number];

export interface SetbackSource {
  file: string;
  /** Excel reference, sheet included: `'2x wk1-13'!U21`. */
  cell: string;
  date: string;
  note: string;
}

export interface Setback {
  track: SetbackTrack;
  /** First and last note that mention it. */
  start: string;
  end: string;
  /** When training was first affected: earlier than `start` when a "first session back" note followed time off. */
  affectedFrom: string;
  /** The first logged session after the last mention; absent when ongoing or when the log has a gap. */
  clearOn?: string;
  /** Days from `affectedFrom` to `clearOn`. */
  affectedDays?: number;
  /** Still mentioned near the end of the logs. */
  ongoing: boolean;
  /** Why `affectedDays` is missing, when it is ("no session logged for 90 days after"). */
  recoveryNote?: string;
  /** Duration a note itself gave ("2 weken ziek"), in days. */
  reportedDays?: number;
  side?: "L" | "R" | "L/R";
  /** For illness: cold, flu, covid, stomach… */
  detail?: string;
  /** What the notes blamed. "lifting" also covers "noticed during a lift". */
  attributedTo: Array<"BJJ" | "lifting" | "surgery">;
  skipped: number;
  stopped: number;
  reduced: number;
  sources: SetbackSource[];
}

/**
 * Which body parts bear on which lift family. Illness, neck, ribs, wrist/hand and surgery
 * bear on everything: a cold or a stiff neck changes every session.
 */
const RELEVANT: Record<SetbackTrack, LiftFamily[] | "all"> = {
  shoulder: ["bench", "press", "pull", "row"],
  neck: "all",
  elbow: ["bench", "press", "pull", "row"],
  knee: ["squat", "deadlift"],
  "lower back": ["squat", "deadlift", "row"],
  "upper back": ["squat", "deadlift", "row"],
  hip: ["squat", "deadlift"],
  "wrist/hand": "all",
  pec: ["bench", "press"],
  ribs: "all",
  "lat/tricep": ["bench", "press", "pull", "row"],
  leg: ["squat", "deadlift"],
  surgery: "all",
  illness: "all",
};

export function relevantTo(track: SetbackTrack, family: LiftFamily): boolean {
  const r = RELEVANT[track];
  return r === "all" || r.includes(family);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates one imported episode. Returns a problem description instead of throwing, so an
 * import can report every bad row at once. Identity and dates are strict; counts default to 0.
 */
export function parseSetback(raw: unknown): Setback | string {
  if (!raw || typeof raw !== "object") return "not an object";
  const r = raw as Record<string, unknown>;
  const track = r["track"];
  if (typeof track !== "string" || !(SETBACK_TRACKS as readonly string[]).includes(track)) return `unknown track ${JSON.stringify(track)}`;
  for (const k of ["start", "end", "affectedFrom"]) if (typeof r[k] !== "string" || !ISO.test(r[k] as string)) return `${k} is not a YYYY-MM-DD date`;
  const start = r["start"] as string, end = r["end"] as string, affectedFrom = r["affectedFrom"] as string;
  if (end < start) return "end is before start";
  if (affectedFrom > start) return "affectedFrom is after start";
  const clearOn = typeof r["clearOn"] === "string" && ISO.test(r["clearOn"]) ? r["clearOn"] : undefined;
  if (clearOn !== undefined && clearOn <= end) return "clearOn is not after the last note";
  const n = (k: string): number => (typeof r[k] === "number" && Number.isFinite(r[k]) && (r[k] as number) >= 0 ? Math.round(r[k] as number) : 0);
  const sources = Array.isArray(r["sources"]) ? r["sources"] : [];
  const parsedSources: SetbackSource[] = [];
  for (const s of sources) {
    const o = s as Record<string, unknown>;
    if (typeof o?.["file"] !== "string" || typeof o["cell"] !== "string" || typeof o["note"] !== "string" || typeof o["date"] !== "string" || !ISO.test(o["date"])) return "a source lacks file, cell, date or note";
    parsedSources.push({ file: o["file"], cell: o["cell"], date: o["date"], note: o["note"] });
  }
  if (parsedSources.length === 0) return "no sources";
  const side = r["side"] === "L" || r["side"] === "R" || r["side"] === "L/R" ? r["side"] : undefined;
  const attributedTo = (Array.isArray(r["attributedTo"]) ? r["attributedTo"] : []).filter((a): a is "BJJ" | "lifting" | "surgery" => a === "BJJ" || a === "lifting" || a === "surgery");
  const affectedDays = clearOn ? Math.round((Date.parse(`${clearOn}T00:00:00Z`) - Date.parse(`${affectedFrom}T00:00:00Z`)) / 86_400_000) : undefined;
  return {
    track: track as SetbackTrack, start, end, affectedFrom,
    ...(clearOn ? { clearOn } : {}),
    ...(affectedDays !== undefined ? { affectedDays } : {}),
    ongoing: r["ongoing"] === true,
    ...(typeof r["recoveryNote"] === "string" && r["recoveryNote"] ? { recoveryNote: r["recoveryNote"] } : {}),
    ...(n("reportedDays") ? { reportedDays: n("reportedDays") } : {}),
    ...(side ? { side } : {}),
    ...(typeof r["detail"] === "string" && r["detail"] ? { detail: r["detail"] } : {}),
    attributedTo, skipped: n("skipped"), stopped: n("stopped"), reduced: n("reduced"),
    sources: parsedSources,
  };
}

/** A stable key per episode: its start and its track. Two episodes of one track cannot share a start. */
export const setbackKey = (s: Pick<Setback, "start" | "track">): string => `${s.start}|${s.track}`;
