import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { boxGroups, dedupeEntries, findGrids, parseBlockLog, parseRir, parseSetTokens } from "../src/ingest/blockLog.js";
import { cellRef, readWorkbook, type Cell, type CellBorder } from "../src/ingest/xlsx.js";

describe("parseSetTokens — every notation seen in the real log", () => {
  const reps = (s: string, kg?: number) => parseSetTokens(s, kg);
  it("plain reps at the row weight", () => {
    expect(reps("10,10,8", 85)).toEqual([{ kg: 85, reps: 10 }, { kg: 85, reps: 10 }, { kg: 85, reps: 8 }]);
  });
  it("explicit weight×reps, with later bare numbers inheriting the last weight", () => {
    expect(reps("100x1,95x10,8,6", 95)).toEqual([{ kg: 100, reps: 1 }, { kg: 95, reps: 10 }, { kg: 95, reps: 8 }, { kg: 95, reps: 6 }]);
    expect(reps("115x1,107.5x6,3,95x8", 107.5)).toEqual([{ kg: 115, reps: 1 }, { kg: 107.5, reps: 6 }, { kg: 107.5, reps: 3 }, { kg: 95, reps: 8 }]);
  });
  it("an x typed where a comma was meant", () => {
    expect(reps("105x1x100x8,6,5", 100)).toEqual([{ kg: 105, reps: 1 }, { kg: 100, reps: 8 }, { kg: 100, reps: 6 }, { kg: 100, reps: 5 }]);
  });
  it("a decimal comma inside a weight", () => {
    expect(reps("102,5x5,90x8", 102.5)).toEqual([{ kg: 102.5, reps: 5 }, { kg: 90, reps: 8 }]);
    expect(reps("122,5x1,112,5x8,6,102,5x5", 112.5)).toEqual([{ kg: 122.5, reps: 1 }, { kg: 112.5, reps: 8 }, { kg: 112.5, reps: 6 }, { kg: 102.5, reps: 5 }]);
    expect(reps("6,25x24", 5)).toEqual([{ kg: 6.25, reps: 24 }]);
  });
  it("dots used as separators", () => {
    expect(reps("10.7.-", 5)).toEqual([{ kg: 5, reps: 10 }, { kg: 5, reps: 7 }]);
  });
  it("bodyweight sets", () => {
    expect(reps("10,6,BWx7", 12.5)).toEqual([{ kg: 12.5, reps: 10 }, { kg: 12.5, reps: 6 }, { kg: "bw", reps: 7 }]);
  });
  it("myo-rep match sets", () => {
    expect(reps("14,MYO 14", 12)).toEqual([{ kg: 12, reps: 14 }, { kg: 12, reps: 14, myo: true }]);
    expect(reps("25,myo25", 15)).toEqual([{ kg: 15, reps: 25 }, { kg: 15, reps: 25, myo: true }]);
  });
  it("uncertain counts", () => {
    expect(reps("10,9,~5?", 85)).toEqual([{ kg: 85, reps: 10 }, { kg: 85, reps: 9 }, { kg: 85, reps: 5, uncertain: true }]);
    expect(reps("105x1,97.5x10,7 of 6?,5,90x6", 97.5)[2]).toEqual({ kg: 97.5, reps: 7, uncertain: true });
  });
  it("skipped and failed sets", () => {
    expect(reps("5,5,-", 85)).toEqual([{ kg: 85, reps: 5 }, { kg: 85, reps: 5 }]);
    expect(reps("8,8-", 0)).toEqual([{ kg: 0, reps: 8 }, { kg: 0, reps: 8 }]);
    expect(reps("5,3,0", 15)).toEqual([{ kg: 15, reps: 5 }, { kg: 15, reps: 3 }]);
    expect(reps("skipped ivm rechter front delt", 0)).toEqual([]);
    expect(reps("122.5x1,112.5x8,6,102.5x", 112.5)).toEqual([{ kg: 122.5, reps: 1 }, { kg: 112.5, reps: 8 }, { kg: 112.5, reps: 6 }]); // a weight with no reps is not a set
    expect(reps("", 0)).toEqual([]);
  });
  it("leaves the weight undefined when the row had none and the token gives none", () => {
    expect(reps("65x5,5,10,10,75x5", undefined)).toEqual([{ kg: 65, reps: 5 }, { kg: 65, reps: 5 }, { kg: 65, reps: 10 }, { kg: 65, reps: 10 }, { kg: 75, reps: 5 }]);
    expect(reps("1,3,3,3", undefined)[0]).toEqual({ kg: undefined, reps: 1 });
  });
});

describe("parseRir", () => {
  it("reads a stated RIR and the lower bound of a range", () => {
    expect(parseRir("2 RIR")).toBe(2);
    expect(parseRir("0--1 RIR")).toBe(0);
    expect(parseRir("0-1 RIR")).toBe(0);
  });
  it("falls back to the notes, else undefined for a bare rep target", () => {
    expect(parseRir("5", "last reps ~1 RIR")).toBe(1);
    expect(parseRir("5", "last rep 1-2 RIR")).toBe(1);
    expect(parseRir("5", "last set felt heavy")).toBeUndefined();
    expect(parseRir("1+1 MYO rep match")).toBeUndefined();
  });
});

describe("findGrids and parseBlockLog on a synthetic sheet", () => {
  const D = (s: string) => s;
  const sheet: Cell[][] = [
    ["Full Body A", "weight", null, null, "rep target", "sets", null, D("12/08/2025 - 1"), null, null, null, "Full Body B", null, null, "weight", null, "rep target", "sets", null, D("17/08/2025 - 1")],
    ["Slow Chinups (palms in)", 15, null, null, "2 RIR", 3, "7,4,4", 0.8, null, null, null, "Bow Bar Bench", null, null, 85, null, "2 RIR", 3, "10,9,~5?", "Bar: 18 safeties"],
    [null, null, null, null, null, null, null, "Morning weight", null, null, null, "Pullups", null, null, 0, null, "5", 3, "5,5,5", null],
    ["Full Body A", "weight", null, null, "rep target", "sets", null, D("24/08/2025 - 1")],
    ["Pullups", 10, null, null, "1 RIR", 3, "10,6,5", 0.9],
  ];
  it("finds both grids, with the label as the leftmost non-empty cell near 'weight'", () => {
    const grids = findGrids(sheet);
    expect(grids.map((g) => [g.label, g.L, g.date])).toEqual([["Full Body A", 0, "2025-08-12"], ["Full Body B", 11, "2025-08-17"], ["Full Body A", 0, "2025-08-24"]]);
  });
  it("attributes each exercise row to the latest grid above it in its own column", () => {
    const entries = parseBlockLog(sheet);
    expect(entries.map((e) => [e.date, e.exercise, e.rowKg, e.rir, e.sets.length])).toEqual([
      ["2025-08-12", "Slow Chinups (palms in)", 15, 2, 3],
      ["2025-08-17", "Bow Bar Bench", 85, 2, 3],
      ["2025-08-17", "Pullups", 0, undefined, 3],
      ["2025-08-24", "Pullups", 10, 1, 3],
    ]);
    expect(entries[1]!.lift.slug).toBe("buffalo-bench");
    expect(entries[1]!.sets[2]).toEqual({ kg: 85, reps: 5, uncertain: true });
    expect(entries[2]!.lift.family).toBe("pull");
  });
  it("ignores note lines sitting in a name column", () => {
    expect(parseBlockLog(sheet).some((e) => /morning weight/i.test(e.exercise))).toBe(false);
  });
});

describe("supersets from boxed result cells, and notes that stop at the next grid", () => {
  // Two grids side by side, close enough that the left grid's notes would run into the right one's names.
  const sheet: Cell[][] = [
    ["Session A", "weight", "sets", "01/09/2025", null, null, "Session B", "weight", "sets", "02/09/2025"],
    ["Bench press", 60, 3, "8,8,8", "felt good", null, "Squat", 80, 3, "5,5,5"],
    ["DB row", 30, 3, "10,10,10", null, null, "Calf raise", 40, 2, "15,15"],
    ["Face pull", 15, 2, "15,15", null, null, "Plank", 0, 1, "60"],
    ["Curl", 12, 2, "12,10", null, null, null, null, null, null],
    ["Lateral raise", 8, 2, "15,12", null, null, null, null, null, null],
  ];
  const box = (left: boolean, right: boolean, top: boolean, bottom: boolean): CellBorder => ({ left, right, top, bottom });
  const borders = new Map<string, CellBorder>([
    // Session A, result column D: bench + row boxed together; face pull alone (top and bottom);
    // curl + lateral raise in a box whose top is the face pull's bottom line.
    [cellRef(1, 3), box(true, true, true, false)], [cellRef(2, 3), box(true, true, false, false)],
    [cellRef(3, 3), box(true, true, true, true)], [cellRef(4, 3), box(true, true, false, false)], [cellRef(5, 3), box(true, true, false, true)],
    // Session B, column J: squat + calf raise; plank unboxed.
    [cellRef(1, 9), box(true, true, true, false)], [cellRef(2, 9), box(true, true, false, true)],
  ]);

  it("splits a run of boxed cells at every horizontal line", () => {
    expect([...boxGroups(1, 6, 3, borders)]).toEqual([[1, 1], [2, 1], [3, 2], [4, 3], [5, 3]]);
  });

  it("letters the boxes of two or more exercises per session; a box of one is no superset", () => {
    const entries = parseBlockLog(sheet, borders);
    expect(entries.map((e) => [e.exercise, e.superset ?? "-"])).toEqual([
      ["Bench press", "A"], ["DB row", "A"], ["Face pull", "-"], ["Curl", "B"], ["Lateral raise", "B"],
      ["Squat", "A"], ["Calf raise", "A"], ["Plank", "-"],
    ]);
    expect(parseBlockLog(sheet).every((e) => e.superset === undefined)).toBe(true);
  });

  it("reads notes only up to the next grid's exercise column", () => {
    const bench = parseBlockLog(sheet).find((e) => e.exercise === "Bench press")!;
    expect(bench.notes).toBe("felt good");
    expect(bench.cells).toContain("E2:F2 notes");
  });
});

describe("dedupeEntries — two grids under one date", () => {
  const sheet: Cell[][] = [
    ["Session A", "weight", "sets", "05/01/2026"],
    ["Bench press", 60, 3, "8,8,8"],
    ["Squat", 80, 3, "5,5,5"],
    [],
    // The same date again: an empty template, then a filled grid that disagrees on squat.
    ["Session A", "weight", "sets", "05/01/2026"],
    ["Bench press", 60, 3, null],
    ["Squat", 80, 3, "5,5,4"],
  ];
  it("never lets an empty row replace a filled one, and flags rows that disagree", () => {
    const { entries, conflicts } = dedupeEntries(parseBlockLog(sheet));
    expect(entries.map((e) => [e.exercise, e.sets.length, e.cells?.[2]])).toEqual([["Bench press", 3, "D2 result"], ["Squat", 3, "D7 result"]]);
    expect(conflicts.map((c) => [c.kept.exercise, c.unresolved])).toEqual([["Bench press", false], ["Squat", true]]);
  });
});

describe("dates with a typo, and an exercise done twice", () => {
  const sheet: Cell[][] = [
    ["Session A", "weight", "sets", "02/11/2025 - 10:00"],
    ["Bench press", 60, 3, "8,8,8"],
    [],
    // A stray space in the date: still 8 Nov, never filed under the grid above.
    ["Session B", "weight", "sets", "08/1 1/2025 - 11:28"],
    ["Rear delt fly", 5, 1, "25"],
    ["Bench press", 62.5, 3, "8,8,7"],
    ["Rear delt fly", 5, 1, "20"],
    [],
    ["Session C", "weight", "sets", "15/1?/2025"],
    ["Squat", 80, 3, "5,5,5"],
    // A cell Excel styled as a date comes out of the reader as ISO.
    ["Session D", "weight", "sets", null, "2025-11-20"],
    ["Dips", 0, 3, "8,6,6"],
    // A session written as a name and a date only, no column labels.
    ["Extra session", null, null, null, "2025-11-22", null, null, null, null, "Other grid", "weight", "sets", "23/11/2025"],
    ["Curl", 12, 2, "12,10"],
  ];
  it("reads a date with a space in it", () => {
    expect(findGrids(sheet).map((g) => g.date)).toEqual(["2025-11-02", "2025-11-08", undefined, "2025-11-20", "2025-11-22", "2025-11-23"]);
  });
  it("ends the grid above at a header whose date cannot be read, and skips its rows", () => {
    const entries = parseBlockLog(sheet);
    expect(entries.map((e) => [e.date, e.exercise])).toEqual([
      ["2025-11-02", "Bench press"], ["2025-11-08", "Rear delt fly"], ["2025-11-08", "Bench press"], ["2025-11-08", "Rear delt fly"], ["2025-11-20", "Dips"], ["2025-11-22", "Curl"],
    ]);
  });
  it("keeps both rows of an exercise done twice in one session", () => {
    const { entries, conflicts } = dedupeEntries(parseBlockLog(sheet));
    expect(conflicts).toEqual([]);
    expect(entries.filter((e) => e.exercise === "Rear delt fly").map((e) => [e.repeat, e.sets[0]?.reps])).toEqual([[undefined, 25], [2, 20]]);
  });
});

describe("the real weekly log", () => {
  const path = `${process.env["WORKOUT_SAMPLES_DIR"] ?? ""}/block2025.xlsx`; // personal; see strength.test.ts
  it("yields the bench and pull-up progression on distinct dates with real weights", () => {
    if (!process.env["WORKOUT_SAMPLES_DIR"]) return;
    let buf: Buffer; try { buf = readFileSync(path); } catch { return; }
    const entries = parseBlockLog(readWorkbook(buf).get("Sheet1")!);
    const bench = entries.filter((e) => e.lift.slug === "buffalo-bench");
    expect(bench.length).toBeGreaterThan(30);
    expect(new Set(bench.map((e) => e.date)).size).toBe(bench.length);        // one session per date
    const last = bench[bench.length - 1]!;
    expect(last.date).toBe("2026-10-06");
    expect(last.rowKg).toBe(102.5);
    expect(last.sets).toEqual([{ kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }]);
    const pulls = entries.filter((e) => e.lift.family === "pull" && !/assisted/i.test(e.exercise));
    expect(pulls.length).toBeGreaterThan(30);
    expect(pulls.find((e) => e.date === "2026-10-03")!.rowKg).toBe(16.25);
  });
});
