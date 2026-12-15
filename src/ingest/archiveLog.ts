import { resolveLift } from "../domain/strength.js";
import { parseSetTokens, type ExerciseEntry, type LoggedSet } from "./blockLog.js";
import { cellDate } from "./sbsLog.js";
import { cellRef, type Cell } from "./xlsx.js";

/**
 * Older training logs (2013–2015), each a layout of its own. Two readers:
 *
 * **The coached program** (`parseCoachSheet`): a "Training" sheet whose header row reads
 * Session | Exercise | Periodization | Increment, then one block of exercise rows per session
 * (A, B, C in the first column). Above each block a row of dates, one per column; to the right
 * of the labels one column per session, each cell `weight x reps x sets` (`113,5x6x5`,
 * `BWx10x3`) or text (`skipt`, `enkel gekneusd`). The first value column is the intake test
 * and has no date; a column without a date is never read. Sheets copied forward from the
 * previous block keep that block's columns at the right, so a date earlier than the one
 * before it ends the block — unless it is a year typo (`2012-02-18` among 2015 dates), which
 * is corrected and reported.
 *
 * **Single-exercise columns** (`parseColumnLog`): trackers with a date per row and a few
 * columns per exercise, read for the pull-up and chin-up columns only. Which columns is
 * decided from the headers (`COLUMN_LAYOUTS`), never from the file name.
 */

export interface ArchiveEntry extends ExerciseEntry {
  sheet: string;
}

export interface ArchiveReport {
  entries: ArchiveEntry[];
  /** Value cells in columns with no date. */
  undated: number;
  /** Text where a result was expected: skipped sessions, injuries. Kept for the dry run. */
  unread: Array<{ date: string; exercise: string; written: string; cell: string }>;
  /** Dates corrected or columns dropped, in words, for the dry run. */
  fixes: string[];
}

const text = (c: Cell | undefined): string => (c === null || c === undefined ? "" : String(c)).trim();

const emptyReport = (): ArchiveReport => ({ entries: [], undated: 0, unread: [], fixes: [] });

/** `24x8x5` (5 sets of 8 at 24), `BWx10x3`, or anything `parseSetTokens` reads (`16x3,14x8,7`). */
export function parseCoachCell(raw: string): LoggedSet[] {
  const s = raw.trim().toLowerCase().replace(/(\d)z(\d)/g, "$1x$2");
  const m = /^(bw|\d+(?:[.,]\d+)?)\s*x\s*(\d+)\s*x\s*(\d+)$/.exec(s);
  if (m) {
    const kg = m[1] === "bw" ? "bw" : Number(m[1]!.replace(",", "."));
    const reps = Number(m[2]), sets = Number(m[3]);
    if (reps > 0 && sets > 0 && sets <= 12) return Array.from({ length: sets }, () => ({ kg, reps }));
    return [];
  }
  if (/x\s*\d+\s*x\s*\d+[,.]\d/.test(s)) return [];   // "117x5x3,5": sets unreadable
  return /\dx\d|^bw/.test(s) ? parseSetTokens(s.replace(/(\d),(\d)(?=x)/g, "$1.$2"), undefined) : [];
}

/**
 * The exercise a row held before a switch marked mid-row. In one 2015 sheet two rows were
 * relabelled by their new exercises when the program changed, and a marker cell (`DB BP`,
 * `Fies`) written in the gap column; the values to its left are the old exercise's, which the
 * previous block's sheet names.
 */
const BEFORE_SWITCH: Record<string, string> = {
  "db bp": "Suspended push-up",
  "fies": "Dumbbell bench press",
};

const isDate = (c: Cell | undefined): boolean => cellDate(c) !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(text(c));

/** The exercise name without the coach's order label (`1b) `, `1c1) `) or a "(was eerst …)" aside. */
export function coachExerciseName(raw: string): string {
  return raw.replace(/^\s*\d+[a-z]?\d*\)\s*/i, "").replace(/\s*\(was eerst[^)]*\)\s*/i, " ").replace(/\s+/g, " ").trim();
}

export function isCoachSheet(rows: Cell[][]): boolean {
  return rows.slice(0, 4).some((r) => text(r[2]).toLowerCase() === "periodization" && /exercise/i.test(text(r[1])));
}

export function parseCoachSheet(rows: Cell[][], sheet = "Training"): ArchiveReport {
  const report = emptyReport();
  const headerRow = rows.findIndex((r) => text(r[2]).toLowerCase() === "periodization");
  if (headerRow < 0) return report;

  // Exercise rows: a name in B, past the header, that is not a date or a comment. The session
  // letter is in A, or carried from the row above (one sheet left it out on a row).
  interface Row { r: number; group: string; name: string }
  const exerciseRows: Row[] = [];
  let group = "";
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const a = text(row[0]), b = text(row[1]);
    if (/^[A-Z]$/.test(a)) group = a;
    else if (a) { if (/^comments?$/i.test(a)) continue; if (a.length > 12) break; }
    if (!b || isDate(row[1]) || !group) continue;
    if (!row.slice(4).some((c) => text(c))) continue;   // a name with no values ("Reverse lunches")
    exerciseRows.push({ r, group, name: b });
  }

  const groups = [...new Set(exerciseRows.map((x) => x.group))];
  let previousLast = headerRow;
  for (const g of groups) {
    const members = exerciseRows.filter((x) => x.group === g);
    const first = members[0]!.r;
    // Each column's date: the nearest date above the block, below the previous block.
    const width = Math.max(...rows.slice(previousLast, first + members.length + 1).map((r) => r?.length ?? 0));
    const dates = new Map<number, { iso: string; ref: string }>();
    for (let c = 4; c < width; c++) {
      for (let r = first - 1; r > previousLast; r--) {
        const v = rows[r]?.[c];
        if (isDate(v)) { dates.set(c, { iso: text(v), ref: cellRef(r, c) }); break; }
      }
    }
    // Keep the dated columns while the dates run forward.
    const cols = [...dates.keys()].sort((a, b) => a - b);
    const kept = new Map<number, { iso: string; ref: string }>();
    let last = "";
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i]!;
      const d = dates.get(c)!;
      let iso = d.iso;
      if (last && iso <= last) {
        const next = dates.get(cols[i + 1] ?? -1)?.iso;
        const fixed = `${last.slice(0, 4)}${iso.slice(4)}`;
        if (fixed > last && (!next || fixed < next)) { report.fixes.push(`session ${g}: ${d.ref} ${iso} read as ${fixed}`); iso = fixed; }
        else { report.fixes.push(`session ${g}: columns from ${d.ref} (${iso}) dropped — dated before ${last}, copied from an earlier sheet`); break; }
      }
      kept.set(c, { iso, ref: d.ref });
      last = iso;
    }

    for (const { r, name } of members) {
      const row = rows[r] ?? [];
      const base = coachExerciseName(name);
      // A text marker in an undated column switches the exercise from there on.
      const switchAt = row.findIndex((v, c) => c > 4 && !dates.has(c) && text(v) && !/^\d+([.,]\d+)?$/.test(text(v)) && BEFORE_SWITCH[text(v).toLowerCase()]);
      for (let c = 4; c < row.length; c++) {
        const raw = text(row[c]);
        if (!raw) continue;
        const date = kept.get(c);
        if (!date) { if (!(switchAt >= 0 && c === switchAt)) report.undated++; continue; }
        const exercise = switchAt >= 0 && c < switchAt ? BEFORE_SWITCH[text(row[switchAt]).toLowerCase()]! : base;
        const sets = parseCoachCell(raw);
        if (!sets.length) { report.unread.push({ date: date.iso, exercise, written: raw, cell: cellRef(r, c) }); continue; }
        const rowKg = typeof sets[0]!.kg === "number" ? sets[0]!.kg : undefined;
        report.entries.push({
          date: date.iso, session: `Session ${g}`, exercise, lift: resolveLift(exercise),
          rowKg, target: text(row[2]), rir: undefined, sets, notes: "",
          cells: [`${cellRef(r, 1)} exercise`, `${cellRef(r, c)} result`, `${date.ref} date`], sheet,
        });
      }
    }
    previousLast = members[members.length - 1]!.r;
  }
  return report;
}

/** One exercise's columns in a per-row tracker. */
export interface ColumnExercise {
  /** The name to record. */
  name: string;
  /** A note in this exercise's first column that renames it from that row on ("vanaf hier pullups"). */
  renamedBy?: { note: RegExp; name: string };
  /** Each set's reps column and, when the set has its own, its weight column. Missing weight = bodyweight. */
  sets?: Array<{ reps: number; kg?: number }>;
  /** Or: a sets-count column, a reps column and one weight column (`5 | 6 | 0` = 5 × 6). */
  counted?: { sets: number; reps: number; kg: number };
  /** Reps of every set in one cell (`6,5,3`) — a row of its own, under a dated row. */
  repsList?: number;
}

export interface ColumnLayout {
  /** What identifies the sheet: a header cell's text, matched in the first rows. */
  sheet: string;
  match: RegExp;
  dateCol: number;
  /** First data row (0-based). */
  from: number;
  exercises: ColumnExercise[];
  /** Rows with no date that name an exercise in this column: the session above them. */
  namedRows?: { nameCol: number; pattern: RegExp; exercise: ColumnExercise };
  session: string;
}

/** The layouts the pull-up and chin-up columns are read from. Column numbers are 0-based. */
export const COLUMN_LAYOUTS: ColumnLayout[] = [
  { // Greyskull LP log (2013): chin-ups for reps until the note "vanaf hier pullups", and weighted chins.
    sheet: "Greyskull LP", match: /^weighted chin$/i, dateCol: 0, from: 4, session: "Greyskull LP",
    exercises: [
      { name: "Chinups", renamedBy: { note: /vanaf hier pull.?ups?/i, name: "Pullups" }, sets: [{ reps: 29 }, { reps: 30 }, { reps: 31 }] },
      { name: "Weighted Chin", sets: [{ reps: 33, kg: 32 }, { reps: 34, kg: 32 }] },
    ],
  },
  { // RPT tracker (2014): Chins, two reverse-pyramid sets with their own weights.
    sheet: "Sheet1", match: /^chins \(2x4-6\)$/i, dateCol: 0, from: 4, session: "RPT",
    exercises: [{ name: "Chins", sets: [{ reps: 7, kg: 8 }, { reps: 11, kg: 12 }] }],
  },
  { // GZCL / RPT tracker (2014): Chins as above, and wide-grip pull-ups written below a session.
    sheet: "Deadlift RPT", match: /^chins \(2x4-6 rpt\)$/i, dateCol: 0, from: 3, session: "Deadlift day",
    exercises: [{ name: "Chins", sets: [{ reps: 7, kg: 8 }, { reps: 11, kg: 12 }] }],
    namedRows: { nameCol: 2, pattern: /pull.?ups?/i, exercise: { name: "Wide grip pullups", repsList: 5 } },
  },
  { // Same tracker, bench days: the superset's barbell row became pull-ups under a "Pullups"
    // note in row 7; the weight column then says the grip ("wide grip"), so they are bodyweight.
    sheet: "Bench", match: /^superset b: barbell row$/i, dateCol: 0, from: 7, session: "Bench day",
    exercises: [{ name: "Pullups", counted: { sets: 10, reps: 11, kg: 12 } }],
  },
  { // Same tracker, extra days: neutral-grip pull-ups as sets × reps at a weight.
    sheet: "Extra dagen", match: /neutral pullups/i, dateCol: 0, from: 3, session: "Extra day",
    exercises: [{ name: "Neutral pullups", counted: { sets: 10, reps: 11, kg: 12 } }],
  },
];

const numberOf = (c: Cell | undefined): number | undefined => {
  if (typeof c === "number") return Number.isFinite(c) ? c : undefined;
  const t = text(c).replace(",", ".");
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
};

/** Reps with an aside, as the 2013 log wrote a failed set: `5 (grip failed)`, `5.5 (grip failed)` = 5. */
export function repsWithNote(c: Cell | undefined): { reps: number; note: string } | undefined {
  const plain = numberOf(c);
  if (plain !== undefined) return { reps: Math.floor(plain), note: "" };
  const m = /^(\d+)(?:[.,]\d+)?\s*\(([^)]*)\)\s*$/.exec(text(c));
  return m ? { reps: Number(m[1]), note: m[2]!.trim() } : undefined;
}

/** Reads the pull-up columns of every sheet in the book that matches a layout. */
export function parseColumnLog(book: Map<string, Cell[][]>, layouts: ColumnLayout[] = COLUMN_LAYOUTS): ArchiveReport {
  const report = emptyReport();
  for (const layout of layouts) {
    const rows = book.get(layout.sheet);
    if (!rows || !rows.slice(0, 4).some((r) => r.some((c) => layout.match.test(text(c))))) continue;
    let lastDate: { iso: string; ref: string } | undefined;
    const renamed = new Map<ColumnExercise, string>();
    for (let r = layout.from; r < rows.length; r++) {
      const row = rows[r] ?? [];
      const dateCell = row[layout.dateCol];
      if (isDate(dateCell)) lastDate = { iso: text(dateCell), ref: cellRef(r, layout.dateCol) };
      const date = isDate(dateCell) ? lastDate : undefined;

      if (!date) {
        const named = layout.namedRows;
        if (named && lastDate && named.pattern.test(text(row[named.nameCol]))) {
          const raw = text(row[named.exercise.repsList!]);
          const sets = raw.split(/[,;]/).map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0).map((reps) => ({ kg: 0, reps }));
          const exercise = text(row[named.nameCol]);
          if (sets.length) report.entries.push(entry(lastDate, layout, exercise, sets, [`${cellRef(r, named.nameCol)} exercise`, `${cellRef(r, named.exercise.repsList!)} result`, `${lastDate.ref} date`]));
        }
        continue;
      }

      for (const ex of layout.exercises) {
        const first = ex.sets?.[0]?.reps ?? ex.counted?.sets;
        if (ex.renamedBy && first !== undefined && ex.renamedBy.note.test(text(row[first]))) renamed.set(ex, ex.renamedBy.name);
        const name = renamed.get(ex) ?? ex.name;
        const sets: LoggedSet[] = [];
        const cells: string[] = [];
        const notes: string[] = [];
        if (ex.sets) {
          for (const s of ex.sets) {
            const read = repsWithNote(row[s.reps]);
            if (!read || read.reps <= 0) { if (text(row[s.reps]) && text(row[s.reps]) !== "0") report.unread.push({ date: date.iso, exercise: name, written: text(row[s.reps]), cell: cellRef(r, s.reps) }); continue; }
            if (read.note) notes.push(read.note);
            const kg = s.kg === undefined ? 0 : numberOf(row[s.kg]) ?? 0;
            sets.push({ kg, reps: read.reps });
            cells.push(cellRef(r, s.reps), ...(s.kg !== undefined ? [cellRef(r, s.kg)] : []));
          }
        } else if (ex.counted) {
          const n = numberOf(row[ex.counted.sets]), reps = numberOf(row[ex.counted.reps]);
          if (n && reps && n <= 12) {
            const kgCell = row[ex.counted.kg];
            const kg = numberOf(kgCell) ?? 0;
            for (let i = 0; i < n; i++) sets.push({ kg, reps });
            cells.push(cellRef(r, ex.counted.sets), cellRef(r, ex.counted.reps), cellRef(r, ex.counted.kg));
          }
        }
        if (sets.length) report.entries.push({ ...entry(date, layout, name, sets, [...cells.map((c) => `${c} result`), `${date.ref} date`]), notes: notes.join("; ") });
      }
    }
  }
  return report;
}

function entry(date: { iso: string }, layout: ColumnLayout, exercise: string, sets: LoggedSet[], cells: string[]): ArchiveEntry {
  const rowKg = typeof sets[0]!.kg === "number" ? sets[0]!.kg : undefined;
  return { date: date.iso, session: layout.session, exercise, lift: resolveLift(exercise), rowKg, target: "", rir: undefined, sets, notes: "", cells, sheet: layout.sheet };
}
