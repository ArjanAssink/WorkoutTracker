import { describe, expect, it } from "vitest";
import { compareWithLive } from "../scripts/import-block-log.js";
import type { SetRecord } from "../src/storage/liftRepository.js";

const row = (extra: Partial<SetRecord> = {}): SetRecord => ({
  kind: "set", date: "2030-01-07", program: "Test Block", session: "Push", exercise: "Bench",
  lift: "bench", family: "bench", label: "Bench", sets: JSON.stringify([{ kg: 50, reps: 5 }]),
  source: "block-log", recordedAt: "2030-01-07T10:00:00Z", ...extra,
});
const keyOf = (r: SetRecord) => `${r.date}|${r.lift}|${r.exercise}`;

describe("compareWithLive", () => {
  it("sorts the workbook's rows into new, changed and unchanged", () => {
    const live = [row(), row({ date: "2030-01-09", sets: JSON.stringify([{ kg: 0, reps: 999 }]) })];
    const fresh = [
      row({ recordedAt: "2030-02-01T00:00:00Z" }),
      row({ date: "2030-01-09", sets: JSON.stringify([{ kg: 0, reps: 9 }, { kg: 0, reps: 9 }]) }),
      row({ date: "2030-01-11" }),
    ];
    const c = compareWithLive(fresh, live, keyOf);
    expect(c.unchanged).toBe(1);
    expect(c.added.map((r) => r.date)).toEqual(["2030-01-11"]);
    expect(c.changed).toHaveLength(1);
    expect(c.changed[0]?.fields).toEqual(["sets"]);
    expect(c.leftover).toEqual([]);
  });

  it("does not count the write time or an absent optional field as a change", () => {
    const c = compareWithLive([row({ recordedAt: "later" })], [{ ...row(), notes: undefined } as SetRecord], keyOf);
    expect(c.unchanged).toBe(1);
    expect(c.changed).toEqual([]);
  });

  it("names a field that appeared or disappeared", () => {
    const c = compareWithLive([row({ rir: 2 })], [row({ notes: "felt heavy" })], keyOf);
    expect(c.changed[0]?.fields).toEqual(["notes", "rir"]);
  });

  it("lists stored rows the workbook no longer produces", () => {
    const moved = row({ date: "2030-01-08" });
    const c = compareWithLive([row()], [row(), moved], keyOf);
    expect(c.leftover).toEqual([moved]);
  });
});
