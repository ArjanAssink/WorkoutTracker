import { describe, expect, it } from "vitest";
import { exerciseVariant, resolveLift } from "../src/domain/strength.js";
import { blockSets, cellDate, parseSbsSheet, parseSbsWorkbook, swappedExercise, writtenSetsFor } from "../src/ingest/sbsLog.js";
import { cellRef, sheetRef, type Cell } from "../src/ingest/xlsx.js";
import { provenance } from "../scripts/import-block-log.js";

describe("exerciseVariant — the bench notch in the name", () => {
  it("reads an N. prefix and keeps the lift the same", () => {
    expect(exerciseVariant("1. Incline DB Press")).toBe("1");
    expect(exerciseVariant("3. incline DB curl")).toBe("3");
    expect(resolveLift("2. Incline DB Press").slug).toBe(resolveLift("3. Incline DB Press").slug);
  });
  it("ignores a coach's exercise order and names with no prefix", () => {
    expect(exerciseVariant("2) Pull-ups")).toBeUndefined();
    expect(exerciseVariant("Bow Bar Bench")).toBeUndefined();
  });
  it("finds the notch mid-name too", () => {
    expect(exerciseVariant("SA crossbody 4. incline DB Lateral Raise")).toBe("4");
    expect(exerciseVariant("Chest Supported on end of 4. Incl Bench")).toBe("4");
    expect(exerciseVariant("Low Incline Bench (2 rubber tiles under)")).toBeUndefined();
    expect(exerciseVariant("Neck Bends L,R,F,B")).toBeUndefined();
  });
});

describe("cellDate", () => {
  it("reads the session stamps as typed", () => {
    expect(cellDate("01/12/2030 - 10:00")).toBe("2030-12-01");
    expect(cellDate("15/03/2030  10:00 ")).toBe("2030-03-15");
    expect(cellDate("08/10/2030 - extra session")).toBe("2030-10-08");
    expect(cellDate("2021-06-22")).toBe("2021-06-22");
    expect(cellDate("10/7")).toBeUndefined();
    expect(cellDate(114)).toBeUndefined();
  });
});

describe("blockSets — every notation seen in the SBS files", () => {
  it("an AMRAP last set after the prescribed normal sets", () => {
    expect(blockSets("rep-out", 15, 20, 7, 5)).toEqual([
      { kg: 20, reps: 7, assumed: true }, { kg: 20, reps: 7, assumed: true },
      { kg: 20, reps: 7, assumed: true }, { kg: 20, reps: 7, assumed: true }, { kg: 20, reps: 15 },
    ]);
  });
  it("reps only, at the prescribed weight — `16,9,8`", () => {
    expect(blockSets("rep-out", "16,9,8", 10, "1 RIR", 3)).toEqual([{ kg: 10, reps: 16 }, { kg: 10, reps: 9 }, { kg: 10, reps: 8 }]);
  });
  it("one number when the reps-per-set column holds an RIR target", () => {
    expect(blockSets("rep-out", 14, 10, "1 RIR", 3)).toEqual([{ kg: 10, reps: 14 }]);
  });
  it("explicit weights with bare reps inheriting — `105x1,100x9,7, 90x8`", () => {
    expect(blockSets("rep-out", "105x1,100x9,7, 90x8", 100, 5, 5)).toEqual([
      { kg: 105, reps: 1 }, { kg: 100, reps: 9 }, { kg: 100, reps: 7 }, { kg: 90, reps: 8 },
    ]);
  });
  it("rest-pause and parentheses", () => {
    expect(blockSets("last-set-rir", "rp:19,5,3", 15, 10, 3)).toEqual([
      { kg: 15, reps: 19 }, { kg: 15, reps: 5, restPause: true }, { kg: 15, reps: 3, restPause: true },
    ]);
    expect(blockSets("rep-out", "(10,10,10,10)", 0, 10, 4)).toHaveLength(4);
  });
  it("sets completed in the RIR layout", () => {
    expect(blockSets("last-set-rir", 4, 80, 5, 5)).toEqual(Array.from({ length: 4 }, () => ({ kg: 80, reps: 5 })));
  });
  it("nothing done", () => {
    for (const r of ["removed", "?", "Skipped, not recovered", "-", 0, "", null]) expect(blockSets("rep-out", r as Cell, 10, 12, 3)).toEqual([]);
    expect(blockSets("rep-out", "8,8,-", 10, 12, 3)).toEqual([{ kg: 10, reps: 8 }, { kg: 10, reps: 8 }]);
  });
});

// Two weeks of the rep-out layout, shaped like the December 2021 file.
const H = ["Weight", "Reps per normal set", "Rep out target", "Set goal", "Reps on last set", "Video", "Notes"];
const sheet: Cell[][] = [
  [null, "Week 1", null, null, null, null, null, null, "Week 2"],
  [null, ...H, ...H],
  ["Day 1", "bro day", null, null, null, null, null, "01/12/2030 - 10:00", null, null, null, null, null, null, null],
  ["Parallel SSB Squat TM", 100, "single @8", null, null, null, null, null, 101, "single @8"],
  ["Parallel SSB Squat", 60, 5, 10, 5, 12, null, "deep", 65, 4, 8, 5, 14],
  ["3. Incline DB Press", 20, "1 RIR", 14, 3, "16,9,8", null, null, 21, "1 RIR", 12, 3, "removed"],
  ["Accessories"],
  ["Pushups", "handles & red band", 15, 17, 3, 18],
  ["Day 2", null, null, null, null, null, null, null],
  ["Bow Bench", 70, 5, 10, 5, 11],
];

describe("parseSbsSheet", () => {
  const r = parseSbsSheet(sheet, "4x");
  it("reads dated sessions only, skipping training-max rows and the undated day", () => {
    expect(r.entries.map((e) => [e.date, e.session, e.exercise, e.sets.length])).toEqual([
      ["2030-12-01", "Week 1 · Day 1", "Parallel SSB Squat", 5],
      ["2030-12-01", "Week 1 · Day 1", "3. Incline DB Press", 3],
      ["2030-12-01", "Week 1 · Day 1", "Pushups", 3],
    ]);
    expect(r.trainingMaxRows).toBe(1);
    expect(r.undated).toBe(3); // week 2 of day 1 has no date; day 2 has none either
  });
  it("keeps the RIR target, the text weight and the day's note", () => {
    const incline = r.entries.find((e) => e.exercise.startsWith("3."))!;
    expect(incline.rir).toBe(1);
    expect(incline.notes).toContain("written: 16,9,8");
    const pushups = r.entries.find((e) => e.exercise === "Pushups")!;
    expect(pushups.rowKg).toBeUndefined();
    expect(pushups.notes).toContain("weight: handles & red band");
    expect(pushups.notes).toContain("session: bro day");
  });
});

describe("parseSbsWorkbook", () => {
  it("collapses the weeks a split sheet repeats, and ignores the setup sheets", () => {
    const sheets = new Map<string, Cell[][]>([["Quick Setup", [["Weight"]]], ["4x wk1-5", sheet], ["4x wk6-20", sheet]]);
    const r = parseSbsWorkbook(sheets);
    expect(r.entries).toHaveLength(3);
  });
  it("keeps the sheet that names a lift directly over one that has it as a swap in the note", () => {
    // The earlier sheet still has the programmed lift, with what was done in week 1's Notes.
    const programmed = sheet.map((row) => (row[0] === "Pushups" ? ["Dips", ...row.slice(1, 7), "pushups"] : [...row]));
    const r = parseSbsWorkbook(new Map<string, Cell[][]>([["4x wk1-5", programmed], ["4x wk6-20", sheet]]));
    const pushups = r.entries.filter((e) => /pushups/i.test(e.exercise));
    expect(pushups).toHaveLength(1);
    expect(pushups[0]!.exercise).toBe("Pushups");
    expect(pushups[0]!.sheet).toBe("4x wk6-20");
  });
});

describe("sessions written by hand below the grid", () => {
  // Week 2's block: the date in its Notes column, names in the column left of its Weight.
  const rows: Cell[][] = [
    [null, "Week 1", null, null, null, null, null, null, "Week 2"],
    [null, ...H, ...H],
    ["Day 4", null, null, null, null, null, null, "10/08/2030", null, null, null, null, null, null, null],
    ["Bow Bench", 70, 5, 10, 5, 11],
    [],
    [null, null, null, null, null, null, null, null, "first session after a break", null, null, null, null, null, "20/08/2030 - 10:00"],
    [null, null, null, null, null, null, null, "Zercher Bow Bar", 50, 8, null, 3, 10],
    [null, null, null, null, null, null, null, "Leg Raise", 0, "1 RIR", null, "3 MYO Reps", "9,3,2", "3 breaths", "avg hr noted"],
  ];
  const r = parseSbsSheet(rows, "4x wk6-20");
  it("dates them by their own row and names them from the column left of Weight", () => {
    expect(r.entries.map((e) => [e.date, e.session, e.exercise])).toEqual([
      ["2030-08-10", "Week 1 · Day 4", "Bow Bench"],
      ["2030-08-20", "Week 2 · extra 1", "Zercher Bow Bar"],
      ["2030-08-20", "Week 2 · extra 1", "Leg Raise"],
    ]);
    expect(r.entries[1]!.sets).toHaveLength(3);
    expect(r.entries[1]!.notes).toContain("session: first session after a break");
  });
  it("reads a MYO set goal as an activation set and its match sets", () => {
    expect(r.entries[2]!.sets).toEqual([{ kg: 0, reps: 9 }, { kg: 0, reps: 3, myo: true }, { kg: 0, reps: 2, myo: true }]);
    expect(r.entries[2]!.rir).toBe(1);
    expect(r.entries[2]!.notes).toContain("avg hr noted");
  });
});

describe("sets written in the note when the result was left blank", () => {
  const rows: Cell[][] = [
    [null, "Week 1"], [null, ...H],
    ["Day 1", null, null, null, null, null, null, "15/03/2030 - 10:00"],
    ["Parallel SSB Squat", 90, 3, 6, 5, null, null, "3,3,3,3,2 felt light"],
    ["SSB Good Morning", 40, 5, 10, 5, null, null, "skipped, building back up"],
  ];
  it("reads the sets from the note and nothing from a plain remark", () => {
    const r = parseSbsSheet(rows, "4x");
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]!.sets.map((s) => s.reps)).toEqual([3, 3, 3, 3, 2]);
    expect(r.entries[0]!.notes).toContain("sets from note");
  });
});

describe("provenance — every row points back at its cells", () => {
  it("writes Excel references", () => {
    expect(cellRef(0, 0)).toBe("A1");
    expect(cellRef(11, 6)).toBe("G12");
    expect(cellRef(4, 25)).toBe("Z5");
    expect(cellRef(4, 26)).toBe("AA5");
    expect(cellRef(0, 701)).toBe("ZZ1");
    expect(cellRef(0, 702)).toBe("AAA1");
    expect(sheetRef("Sheet1", "G12")).toBe("Sheet1!G12");
    expect(sheetRef("4x wk6-20", "G12")).toBe("'4x wk6-20'!G12");
    expect(sheetRef("Coach's", "A1")).toBe("'Coach''s'!A1");
  });
  it("names the exercise, weight, result and date cells of an SBS row", () => {
    const r = parseSbsSheet(sheet, "4x");
    const incline = r.entries.find((e) => e.exercise.startsWith("3."))!;
    // Row 6 of the grid; week 1's block starts at column B, its date sits on the Day row (row 3).
    expect(incline.cells).toEqual(["A6 exercise", "B6 weight", "F6 result", "H3 date"]);
  });
  it("points at the note when the sets were written there", () => {
    const rows: Cell[][] = [
      [null, "Week 1"], [null, ...H],
      ["Day 1", null, null, null, null, null, null, "15/03/2030 - 10:00"],
      ["Parallel SSB Squat", 90, 3, 6, 5, null, null, "3,3,3,3,2 felt light"],
    ];
    expect(parseSbsSheet(rows, "4x").entries[0]!.cells).toEqual(["A4 exercise", "B4 weight", "H4 result (in the note)", "H3 date"]);
  });
  it("prefixes the sheet and keeps only the file name", () => {
    expect(provenance("/some/folder/Block.xlsx", "4x wk1-5", ["A6 exercise", "F6 result"]))
      .toEqual({ sourceFile: "Block.xlsx", sourceCells: "'4x wk1-5'!A6 exercise · '4x wk1-5'!F6 result" });
    expect(provenance(undefined, undefined, undefined)).toEqual({});
  });
});

describe("what a hand-written result really says", () => {
  it("reads only the notation before a remark", () => {
    expect(blockSets("rep-out", "12, top set, then 3x5x60kg back-offs", 100, 5, 5)).toEqual([{ kg: 100, reps: 12 }]);
    expect(blockSets("rep-out", "11,7,stopped, tired", 20, 12, 3)).toEqual([{ kg: 20, reps: 11 }, { kg: 20, reps: 7 }]);
    expect(blockSets("rep-out", "12,MYO 12", 10, 12, 3)).toHaveLength(2);
  });
  it("drops a count no set could have, and turns round reps × kg", () => {
    expect(blockSets("rep-out", "12,15,1512", 10, 15, 3)).toEqual([{ kg: 10, reps: 12 }, { kg: 10, reps: 15 }]);
    expect(blockSets("rep-out", "20x50", 100, 5, 3)).toEqual([{ kg: 50, reps: 20 }]);
  });
});

describe("swappedExercise — the exercise written in the notes instead of the programmed one", () => {
  it("reads a short exercise name as the swap", () => {
    expect(swappedExercise("Landmine Single Arm Press", "2. Incline Bench")).toBe("Landmine Single Arm Press");
    expect(swappedExercise("DB 3. Incline Rows", "Cable Lat Pulldown")).toBe("DB 3. Incline Rows");
  });
  it("leaves remarks, numbers and the same exercise alone", () => {
    expect(swappedExercise("rug al zuur van RDLs", "T-bar rows")).toBeUndefined();
    expect(swappedExercise("skipped due to the shoulder", "Bench")).toBeUndefined();
    expect(swappedExercise("avg hr 130bpm (90-160)", "Calf Raise")).toBeUndefined();
    expect(swappedExercise("butterfly raises", "Butterfly raise")).toBeUndefined();
    expect(swappedExercise("deep", "Squat")).toBeUndefined();
    expect(swappedExercise("bow bar from here", "Close Grip Bow Bench")).toBeUndefined();
  });
  it("reads a name that leads a remark after a comma, and what a test week tested", () => {
    expect(swappedExercise("incline reverse band bow bar, single red band", "OHP")).toBe("incline reverse band bow bar");
    expect(swappedExercise("bicep curls, elbow cranky, stopped after 2 sets", "Chinups")).toBe("bicep curls");
    expect(swappedExercise("bow bench rep test, arms limiting at the end", "OHP")).toBe("bow bench");
    expect(swappedExercise("felt heavy, bench next time", "OHP")).toBeUndefined();
  });
});

describe("writtenSetsFor — every set written out beside a bare result", () => {
  it("takes the written sets when the first one is the result at the row's weight", () => {
    expect(writtenSetsFor("60x12,50x8,8,8,40x10", 60, 12)).toEqual([
      { kg: 60, reps: 12 }, { kg: 50, reps: 8 }, { kg: 50, reps: 8 }, { kg: 50, reps: 8 }, { kg: 40, reps: 10 },
    ]);
  });
  it("leaves a note that disagrees with the result, or is not sets, alone", () => {
    expect(writtenSetsFor("60x11,50x8", 60, 12)).toBeUndefined();
    expect(writtenSetsFor("55x12,50x8", 60, 12)).toBeUndefined();
    expect(writtenSetsFor("1 loop minder strak dan vorige week", 65, 13)).toBeUndefined();
  });
});
