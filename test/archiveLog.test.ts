import { describe, expect, it } from "vitest";
import { coachExerciseName, isCoachSheet, parseCoachCell, parseCoachSheet, parseColumnLog, repsWithNote, type ColumnLayout } from "../src/ingest/archiveLog.js";
import type { Cell } from "../src/ingest/xlsx.js";

/** A sheet from sparse cells: `{ "B4": "1a) Squat" }`. */
function sheet(cells: Record<string, Cell>): Cell[][] {
  const rows: Cell[][] = [];
  for (const [ref, v] of Object.entries(cells)) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref)!;
    const col = [...m[1]!].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const r = Number(m[2]) - 1;
    while (rows.length <= r) rows.push([]);
    const row = rows[r]!;
    while (row.length <= col) row.push(null);
    row[col] = v;
  }
  return rows.map((row) => row.map((v) => v ?? null));
}

describe("parseCoachCell", () => {
  it("reads weight x reps x sets, bodyweight and decimal commas", () => {
    expect(parseCoachCell("52,5x8x3")).toEqual(Array(3).fill({ kg: 52.5, reps: 8 }));
    expect(parseCoachCell("BWx10x2")).toEqual(Array(2).fill({ kg: "bw", reps: 10 }));
    expect(parseCoachCell("31x9z3")).toHaveLength(3);
  });
  it("reads explicit sets and refuses what it cannot be sure of", () => {
    expect(parseCoachCell("16x3,14x8,7")).toEqual([{ kg: 16, reps: 3 }, { kg: 14, reps: 8 }, { kg: 14, reps: 7 }]);
    expect(parseCoachCell("40x5x3,5")).toEqual([]);
    expect(parseCoachCell("skipt")).toEqual([]);
    expect(parseCoachCell("77.5")).toEqual([]);
  });
});

describe("coachExerciseName", () => {
  it("drops the order label and the aside", () => {
    expect(coachExerciseName("1c1) Dumbbell bench press")).toBe("Dumbbell bench press");
    expect(coachExerciseName("2) Flies (was eerst Suspended push-up)")).toBe("Flies");
    expect(coachExerciseName("2a) Pull-ups (hands out)")).toBe("Pull-ups (hands out)");
  });
});

const header = { A2: "Session (6-7x)", B2: "Exercise", C2: "Periodization", D2: "Increment (kg)" };

describe("parseCoachSheet", () => {
  it("dates each session block from the row above it and skips the undated intake column", () => {
    const rows = sheet({
      ...header,
      F3: "2030-01-02", G3: "2030-01-05",
      A4: "A", B4: "1a) Squat", C4: "> 5", E4: "100x3,90x5", F4: "90x5x5", G4: "skipt",
      A5: "Comments", F5: "2030-01-03", G5: "2030-01-06",
      A6: "B", B6: "1b) Chin-ups", C6: "> 7", E6: "BW+10x4", F6: "10x7x4", G6: "11x6x4",
    });
    expect(isCoachSheet(rows)).toBe(true);
    const r = parseCoachSheet(rows);
    expect(r.entries.map((e) => [e.date, e.session, e.exercise, e.sets.length])).toEqual([
      ["2030-01-02", "Session A", "Squat", 5],
      ["2030-01-03", "Session B", "Chin-ups", 4],
      ["2030-01-06", "Session B", "Chin-ups", 4],
    ]);
    expect(r.undated).toBe(2);
    expect(r.unread).toEqual([{ date: "2030-01-05", exercise: "Squat", written: "skipt", cell: "G4" }]);
    expect(r.entries[1]!.cells).toEqual(["B6 exercise", "F6 result", "F5 date"]);
    expect(r.entries[1]!.lift.slug).toBe("chin-up");
  });

  it("corrects a year typo and drops columns copied from an earlier sheet", () => {
    const rows = sheet({
      ...header,
      E3: "2030-02-01", F3: "2029-02-08", G3: "2030-02-15", H3: "2030-01-10",
      A4: "A", B4: "Squat", E4: "90x5x5", F4: "91x5x5", G4: "92x5x5", H4: "80x5x5",
    });
    const r = parseCoachSheet(rows);
    expect(r.entries.map((e) => e.date)).toEqual(["2030-02-01", "2030-02-08", "2030-02-15"]);
    expect(r.fixes).toHaveLength(2);
  });

  it("names the old exercise left of a switch marker", () => {
    const rows = sheet({
      ...header,
      E3: "2030-03-01", G3: "2030-03-08",
      A4: "A", B4: "3) Dumbbell bench press", E4: "10x12x3", F4: "DB BP", G4: "30x8x3",
    });
    const r = parseCoachSheet(rows);
    expect(r.entries.map((e) => [e.exercise, e.lift.slug])).toEqual([
      ["Suspended push-up", "suspended-push-up"],
      ["Dumbbell bench press", "db-bench-press"],
    ]);
    expect(r.undated).toBe(0);
  });
});

describe("repsWithNote", () => {
  it("keeps the reps of a set written with an aside", () => {
    expect(repsWithNote("5 (grip failed)")).toEqual({ reps: 5, note: "grip failed" });
    expect(repsWithNote("5.5 (grip failed)")).toEqual({ reps: 5, note: "grip failed" });
    expect(repsWithNote(7)).toEqual({ reps: 7, note: "" });
    expect(repsWithNote("duim")).toBeUndefined();
  });
});

describe("parseColumnLog", () => {
  const layout: ColumnLayout = {
    sheet: "Log", match: /^weighted chin$/i, dateCol: 0, from: 2, session: "Test",
    exercises: [
      { name: "Chinups", renamedBy: { note: /from here pullups/i, name: "Pullups" }, sets: [{ reps: 1 }, { reps: 2 }] },
      { name: "Weighted Chin", sets: [{ reps: 4, kg: 3 }, { reps: 5, kg: 3 }] },
    ],
    namedRows: { nameCol: 1, pattern: /pull.?ups?/i, exercise: { name: "x", repsList: 2 } },
  };

  it("reads each set, bodyweight where there is no weight column, and renames at a note", () => {
    const rows = sheet({
      D1: "Weighted Chin",
      A3: "2030-01-05", B3: 10, C3: 8, D3: 20, E3: 6, F3: "5 (grip failed)",
      A4: "2030-01-10", B4: "from here pullups",
      A6: "2030-01-12", B6: 9, C6: "pijn",
      B7: "Wide grip pullups", C7: "6,5,3",
    });
    const r = parseColumnLog(new Map([["Log", rows]]), [layout]);
    expect(r.entries.map((e) => [e.date, e.exercise, e.lift.slug, JSON.stringify(e.sets)])).toEqual([
      ["2030-01-05", "Chinups", "chin-up", JSON.stringify([{ kg: 0, reps: 10 }, { kg: 0, reps: 8 }])],
      ["2030-01-05", "Weighted Chin", "chin-up", JSON.stringify([{ kg: 20, reps: 6 }, { kg: 20, reps: 5 }])],
      ["2030-01-12", "Pullups", "pull-up", JSON.stringify([{ kg: 0, reps: 9 }])],
      ["2030-01-12", "Wide grip pullups", "pull-up", JSON.stringify([{ kg: 0, reps: 6 }, { kg: 0, reps: 5 }, { kg: 0, reps: 3 }])],
    ]);
    expect(r.entries[1]!.notes).toBe("grip failed");
    expect(r.unread.map((u) => u.written)).toEqual(["from here pullups", "pijn"]);
  });

  it("reads sets × reps at a weight, a text weight being bodyweight", () => {
    const counted: ColumnLayout = { sheet: "Log", match: /pullups/i, dateCol: 0, from: 1, session: "T", exercises: [{ name: "Pullups", counted: { sets: 1, reps: 2, kg: 3 } }] };
    const rows = sheet({ B1: "Pullups", A2: "2030-01-05", B2: 3, C2: 6, D2: "wide grip", A3: "2030-01-08", B3: 2, C3: 5, D3: 5 });
    const r = parseColumnLog(new Map([["Log", rows]]), [counted]);
    expect(r.entries.map((e) => e.sets)).toEqual([Array(3).fill({ kg: 0, reps: 6 }), Array(2).fill({ kg: 5, reps: 5 })]);
  });

  it("ignores a book with no matching header", () => {
    expect(parseColumnLog(new Map([["Log", sheet({ A1: "Datum" })]]), [layout]).entries).toEqual([]);
  });
});

describe("chin and pull names from the old logs", async () => {
  const { resolveLift } = await import("../src/domain/strength.js");
  it("resolves chins and dumbbell bench, and leaves the neck drill alone", () => {
    expect(resolveLift("Chins").slug).toBe("chin-up");
    expect(resolveLift("Weighted Chin").slug).toBe("chin-up");
    expect(resolveLift("Wide grip pullups na chins").slug).toBe("pull-up");
    expect(resolveLift("Cable neck flexion front/back & chin tuck").slug).not.toBe("chin-up");
    expect(resolveLift("Dumbbell bench press").slug).toBe("db-bench-press");
    expect(resolveLift("Bench press").slug).toBe("bench");
    expect(resolveLift("2. Incline DB Bench").slug).toBe("incline-db-press");
  });
});
