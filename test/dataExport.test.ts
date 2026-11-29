import { describe, expect, it } from "vitest";
import { buildDerived, buildExport, EXPORT_TABLES, plain, redactSettings, type ExportTable, type StoredRow } from "../src/domain/dataExport.js";
import { DEFAULT_PROFILE } from "../src/domain/effort.js";
import { DEFAULT_GOALS } from "../src/domain/goals.js";
import { buildHistogram, encodeHistogram } from "../src/domain/heartRateZones.js";
import type { Workout } from "../src/domain/workout.js";

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
function workout(date: string, extra: Partial<Workout> = {}): Workout {
  const at = `${date}T17:00:00.000Z`;
  return { id: `id-${date}`, activityType: "running", startedAt: at, endedAt: at, durationSeconds: 3600, effort: 80, effortModel: "trimp", source: "manual", recordedAt: at, ...extra };
}
const row = (partitionKey: string, rowKey: string, props: Record<string, unknown>): StoredRow => ({ partitionKey, rowKey, timestamp: "2026-11-01T00:00:00Z", ...props });
const emptyTables = () => Object.fromEntries(EXPORT_TABLES.map((t) => [t, [] as StoredRow[]])) as Record<ExportTable, StoredRow[]>;

describe("redactSettings", () => {
  it("drops tokens and secrets and says which", () => {
    const { rows, redacted } = redactSettings([
      row("me|settings", "strava.tokens", { value: "{}" }),
      row("me|settings", "notifications.readThrough", { value: "\"x\"" }),
      row("me|settings", "some.clientSecret", { value: "\"x\"" }),
      row("me|settings", "week.annotation.2026-11-02", { value: "{}" }),
    ]);
    expect(rows.map((r) => r.rowKey)).toEqual(["notifications.readThrough", "week.annotation.2026-11-02"]);
    expect(redacted).toEqual(["some.clientSecret", "strava.tokens"]);
  });
});

describe("plain", () => {
  it("removes the storage keys and keeps every property", () => {
    expect(plain(row("me|2026-11", "k", { id: "a", effort: 3 }))).toEqual({ id: "a", effort: 3 });
  });
});

describe("buildExport", () => {
  it("keeps rows as stored, counts every table, and redacts settings", () => {
    const tables = emptyTables();
    tables.workouts = [row("me|2026-11", "2026-11-02T17:00:00.000Z|a", { id: "a" })];
    tables.lifts = [row("me|set", "2026-11-02|squat|squat", { sets: "[{\"reps\":5,\"kg\":100}]" })];
    tables.settings = [row("me|settings", "strava.tokens", { value: "{\"access\":\"secret\"}" })];
    const doc = buildExport(tables, { x: 1 }, new Date("2026-11-29T10:00:00Z"));
    expect(doc.format).toBe("workout-tracker-export");
    expect(doc.exportedAt).toBe("2026-11-29T10:00:00.000Z");
    expect(Object.keys(doc.counts).sort()).toEqual([...EXPORT_TABLES].sort());
    expect(doc.counts).toMatchObject({ workouts: 1, lifts: 1, settings: 0, heartrate: 0 });
    expect(doc.tables.lifts![0]).toEqual(tables.lifts[0]); // JSON-in-string columns stay strings
    expect(doc.redacted).toEqual(["strava.tokens"]);
    expect(JSON.stringify(doc)).not.toContain("secret\"");
    expect(doc.derived).toEqual({ x: 1 });
  });
});

describe("buildDerived", () => {
  const now = new Date("2026-11-29T10:00:00Z");
  const t0 = Date.parse("2026-11-20T17:00:00Z");
  const samples = Array.from({ length: 60 }, (_, i) => ({ at: t0 + i * 60_000, bpm: 150 }));
  const zoned = workout("2026-11-20", { heartRateHistogram: encodeHistogram(buildHistogram(samples, t0, t0 + 3_600_000)!), maxHeartRateReference: 190 });
  const workouts = [workout("2025-01-06"), ...Array.from({ length: 40 }, (_, i) => workout(shift("2026-02-02", i * 7))), zoned];

  it("covers the whole history and every workout", () => {
    const d = buildDerived({ workouts, recoveryDays: [], weights: [], routes: [], profile: DEFAULT_PROFILE, goalSchedule: DEFAULT_GOALS, comparisonFrom: undefined, now });
    expect(d.workouts).toHaveLength(workouts.length);
    expect(d.workouts[0]!.activity).toBe("Running");
    const z = d.workouts.find((w) => w.id === zoned.id)!;
    expect(z.heartRateZoneSeconds!.reduce((a, b) => a + b, 0)).toBeGreaterThan(3000);
    expect(d.weeks!.weeks[0]!.weekStart).toBe("2025-01-06");
    expect(d.weeks!.weeks.at(-1)!.weekStart).toBe("2026-11-23");
    expect(d.summary!.yearly.buckets.map((b) => b.workouts)).toEqual([1, 41]);
    expect(d.recovery).toBeNull();
    // The whole thing must survive JSON.
    expect(() => JSON.parse(JSON.stringify(d))).not.toThrow();
  });

  it("does not throw on an empty store", () => {
    const d = buildDerived({ workouts: [], recoveryDays: [], weights: [], routes: [], profile: DEFAULT_PROFILE, goalSchedule: DEFAULT_GOALS, comparisonFrom: undefined, now });
    expect(d.weeks).toBeNull();
    expect(d.workouts).toEqual([]);
  });
});
