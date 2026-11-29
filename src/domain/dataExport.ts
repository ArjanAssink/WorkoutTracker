import type { AthleteProfile } from "./effort.js";
import type { BodyWeight } from "./bodyWeight.js";
import { displayName } from "./activityType.js";
import { reviewWeeks, TYPICAL_WINDOW_WEEKS, type GoalSchedule, type GoalSpec } from "./goals.js";
import { presentWorkout, zoneModel } from "./heartRateZones.js";
import { analysePatterns } from "./patterns.js";
import { readiness } from "./readiness.js";
import { recoveryReport, type RecoveryDay } from "./recovery.js";
import { homeOf, type RouteRecord } from "./routes.js";
import { startOfIsoWeek, summarise } from "./summary.js";
import type { Workout } from "./workout.js";

/**
 * The full data export: every stored row, plus the calculations the pages show.
 *
 * `tables` is the backup half — each table's rows exactly as stored (keys, the service
 * timestamp, JSON-in-string columns left as strings), so the file could be written back
 * one-for-one. `derived` is the reading half, computed here from the same rows so it can
 * never disagree with them. Secrets are the one thing removed: a settings row whose key
 * names a token or secret (the Strava OAuth tokens) is dropped and listed in `redacted`.
 */

export const EXPORT_FORMAT = "workout-tracker-export";
export const EXPORT_VERSION = 1;

/** Every table the app writes, by role; the workouts table's name is configurable. */
export const EXPORT_TABLES = [
  "workouts", "bodyweight", "lifts", "recovery", "routes", "heartrate", "tags",
  "strava", "milestones", "notifications", "settings", "setbacks",
] as const;
export type ExportTable = (typeof EXPORT_TABLES)[number];

export type StoredRow = { partitionKey: string; rowKey: string; timestamp?: string } & Record<string, unknown>;

const SECRET_KEY = /token|secret|password|credential|api[-_.]?key/i;

/** Settings rows minus anything secret; the dropped keys are returned so the file says what is missing. */
export function redactSettings(rows: StoredRow[]): { rows: StoredRow[]; redacted: string[] } {
  const redacted = rows.filter((r) => SECRET_KEY.test(r.rowKey)).map((r) => r.rowKey).sort();
  return { rows: rows.filter((r) => !SECRET_KEY.test(r.rowKey)), redacted };
}

/** A stored row as the domain sees it: keys and the service timestamp removed. */
export function plain<T>(row: StoredRow): T {
  const { partitionKey: _p, rowKey: _r, timestamp: _t, ...rest } = row;
  return rest as T;
}

export interface DerivedInput {
  workouts: Workout[];
  recoveryDays: RecoveryDay[];
  weights: BodyWeight[];
  routes: RouteRecord[];
  profile: AthleteProfile;
  goalSchedule: GoalSchedule | GoalSpec;
  comparisonFrom: string | undefined;
  now: Date;
}

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The calculations, over the whole history:
 *
 *   workouts   per workout, the display name and time in each heart-rate zone (against
 *              the max it was scored with) — the stored rows carry only the histogram
 *   weeks      every ISO week judged against the goals in force that week, with the
 *              typical week behind it and the streak (the dashboard's goal tracker)
 *   summary    monthly and yearly totals with the per-activity split
 *   recovery   each day with baselines and its rating, weekly recovery against load, and
 *              the typical night (of the last 90 days, as the Recovery page shows today)
 *   readiness  today's card: recovery against usual, acute:chronic load, the verdict
 *   patterns   the computed findings of the Recovery page's patterns section
 */
export function buildDerived(input: DerivedInput) {
  const { profile, now } = input;
  const workouts = [...input.workouts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const days = [...input.recoveryDays].sort((a, b) => a.date.localeCompare(b.date));
  const end = new Date(startOfIsoWeek(now).getTime() + 7 * DAY); // end of the week in progress
  const firstWorkout = workouts[0] ? new Date(workouts[0].startedAt) : undefined;

  const weeks = firstWorkout
    ? reviewWeeks(workouts, input.goalSchedule, startOfIsoWeek(firstWorkout), end, {
      leadInWeeks: TYPICAL_WINDOW_WEEKS,
      ...(input.comparisonFrom ? { comparisonFrom: input.comparisonFrom } : {}),
    })
    : undefined;

  const summary = firstWorkout
    ? {
      monthly: summarise(workouts, "month", firstWorkout, end, profile),
      yearly: summarise(workouts, "year", firstWorkout, end, profile),
    }
    : undefined;

  const recovery = days[0]
    ? recoveryReport(days, workouts, new Date(`${days[0].date}T00:00:00Z`), new Date(`${isoDay(new Date(now.getTime() + DAY))}T00:00:00Z`))
    : undefined;

  const home = homeOf(input.routes);
  return {
    heartRateZoneModel: zoneModel(profile.restingHeartRate, profile.maxHeartRate),
    workouts: workouts.map((w) => {
      const { heartRateZones, heartRateZoneBpm } = presentWorkout(w, profile.restingHeartRate, profile.maxHeartRate);
      return {
        id: w.id, startedAt: w.startedAt, activityType: w.activityType, activity: displayName(w.activityType),
        ...(heartRateZones ? { heartRateZoneSeconds: heartRateZones, heartRateZoneBpm } : {}),
      };
    }),
    weeks: weeks ?? null,
    summary: summary ?? null,
    recovery: recovery ?? null,
    readiness: readiness(days, workouts, isoDay(now)),
    patterns: analysePatterns(days, workouts, input.weights, "Europe/Amsterdam", home) ?? null,
  };
}

export interface ExportDocument {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: string;
  counts: Record<string, number>;
  redacted: string[];
  notes: string[];
  tables: Record<string, StoredRow[]>;
  derived: Record<string, unknown>;
}

export function buildExport(
  tables: Record<ExportTable, StoredRow[]>,
  derived: Record<string, unknown>,
  now: Date,
): ExportDocument {
  const { rows: settings, redacted } = redactSettings(tables.settings);
  const out = { ...tables, settings };
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    counts: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])),
    redacted,
    notes: [
      "tables: every stored row as written — PartitionKey, RowKey, the service timestamp, and JSON-in-string columns (lift sets, tags, settings values) left as strings.",
      "Units: seconds, metres, kilocalories, kilograms. Instants are ISO-8601 UTC; dates are local YYYY-MM-DD.",
      "routes.polyline is a Google encoded polyline (precision 5); heartrate.series and workouts.heartRateHistogram are the app's compact encodings — derived.workouts carries the zones read from them.",
      "Photos are not embedded: their records are in tables.strava (PartitionKey …|photos|YYYY); the images stay in blob storage.",
      "Settings whose key names a token or secret are left out; see redacted.",
    ],
    tables: out,
    derived,
  };
}
