import { resolveLift, type Lift } from "../domain/strength.js";
import { cellRef, type Cell, type CellBorder } from "./xlsx.js";

/**
 * The weekly training log: one sheet, session grids laid side by side and stacked down.
 *
 * A grid starts at its label column ("Full Body A", "Push Hinge Pull", …). Its header row
 * carries "weight", "rep target", "sets" and a `dd/mm/yyyy - …` cell; the rows beneath are
 * exercises with the name at the label column and the values at the header's absolute
 * columns, reps in the column after "sets". Two things make this fiddly, both learned from
 * the real file: "Bar height" / "Safety height" columns may sit between the label and
 * "weight" and may be blank in the header row, so the label is the *leftmost* non-empty
 * cell within three columns of "weight" — not the nearest; and the reps are free text in
 * a dozen hand-written notations, handled by {@link parseSetTokens}.
 */

export interface LoggedSet {
  /** Load in kg; "bw" when the set was explicitly bodyweight (`BWx7`). */
  kg: number | "bw" | undefined;
  reps: number;
  /** Written with `~` or `?` — the lifter was not sure. */
  uncertain?: boolean;
  /** A myo-rep match set. */
  myo?: boolean;
  /** Prescribed by the program sheet and not written down — the sheet records only the last set. */
  assumed?: boolean;
  /** A rest-pause mini-set (`rp:19,5,3` — the sets after the first). */
  restPause?: boolean;
}

export interface ExerciseEntry {
  /** ISO date of the session. */
  date: string;
  session: string;
  exercise: string;
  lift: Lift;
  /** The row's working weight, when it was a number. */
  rowKg: number | undefined;
  target: string;
  /** Reps in reserve the set was taken to, when stated; undefined means not stated. */
  rir: number | undefined;
  sets: LoggedSet[];
  notes: string;
  /** The cells this entry was read from, each with its role: `A12 exercise`, `G12 result`, `H3 date`. */
  cells?: string[];
  /**
   * The superset this exercise was done in, "A", "B", … in session order: the log marks one
   * by a box drawn around the result cells of the exercises done together.
   */
  superset?: string;
  /** 2, 3, …: the same exercise done again later in the same session (rear delts at both ends). */
  repeat?: number;
}

export interface Grid {
  row: number;
  label: string;
  L: number;
  W: number;
  T: number | undefined;
  Z: number;
  /** Undefined when the header's date could not be read: the grid still ends the one above. */
  date: string | undefined;
  /** The header's date cell as written, for naming one that could not be read. */
  dateText?: string;
  /** Where the header's date was written, e.g. `C140`. */
  dateCell: string | undefined;
}

const text = (c: Cell | undefined): string => (c === null || c === undefined ? "" : typeof c === "number" ? String(c) : String(c)).trim();
// A stray space inside a date (`08/1 1/2025`) is a typo, not a different date.
const DATE = /(\d\s*\d)\s*\/\s*(\d\s*\d)\s*\/\s*(\d\s*\d\s*\d\s*\d)/;
/** Header text that looks like a date at all, readable or not. */
const DATE_LIKE = /\d\s*\/\s*\d/;

/** A cell Excel styled as a date arrives already as `YYYY-MM-DD` (see xlsx.ts). */
const ISO = /^\d{4}-\d{2}-\d{2}$/;

function isoDate(raw: string): string | undefined {
  if (ISO.test(raw)) return Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) ? undefined : raw;
  const m = DATE.exec(raw);
  if (!m) return undefined;
  const [d, mo, y] = [m[1]!, m[2]!, m[3]!].map((x) => x.replace(/\s+/g, ""));
  const iso = `${y}-${mo}-${d}`;
  return Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) ? undefined : iso;
}

export function findGrids(rows: Cell[][]): Grid[] {
  const grids: Grid[] = [];
  rows.forEach((r, i) => {
    r.forEach((cell, W) => {
      if (W === 0 || text(cell).toLowerCase() !== "weight") return;
      let L: number | undefined;
      for (let k = Math.max(0, W - 3); k < W; k++) if (text(r[k])) { L = k; break; }
      if (L === undefined) return;
      const cols = new Map<string, number>();
      for (let k = L; k < Math.min(r.length, L + 14); k++) { const t = text(r[k]).toLowerCase(); if (t && !cols.has(t)) cols.set(t, k); }
      const Z = cols.get("sets");
      if (Z === undefined) return;
      // A header whose date cannot be read still starts a new grid: otherwise its rows would
      // be filed under the session above it. Its rows are skipped and the import names it.
      const dateAt = r.slice(L, L + 14).findIndex((c) => DATE_LIKE.test(text(c)) || ISO.test(text(c)));
      const date = dateAt >= 0 ? isoDate(text(r[L + dateAt])) : undefined;
      grids.push({ row: i, label: text(r[L]), L, W, T: cols.get("rep target"), Z, date,
        ...(dateAt >= 0 ? { dateText: text(r[L + dateAt]) } : {}), dateCell: dateAt >= 0 ? cellRef(i, L + dateAt) : undefined });
    });
  });
  // A session written as just a name and a date, without the column labels: in a column that
  // already holds grids, a row with a name, a full date, and nothing in the weight or result
  // cells starts a session laid out like the grid above it.
  const labelled = new Set(grids.map((g) => `${g.row}|${g.L}`));
  for (const g of [...grids]) {
    const next = grids.filter((h) => h.L === g.L && h.row > g.row).reduce((m, h) => Math.min(m, h.row), rows.length);
    for (let i = g.row + 1; i < next; i++) {
      const r = rows[i] ?? [];
      if (labelled.has(`${i}|${g.L}`) || !text(r[g.L]) || text(r[g.W]) || text(r[g.Z + 1])) continue;
      const dateAt = r.slice(g.L + 1, g.L + 14).findIndex((c) => DATE.test(text(c)) || ISO.test(text(c)));
      const date = dateAt >= 0 ? isoDate(text(r[g.L + 1 + dateAt])) : undefined;
      if (!date) continue;
      grids.push({ ...g, row: i, label: text(r[g.L]), date, dateText: text(r[g.L + 1 + dateAt]), dateCell: cellRef(i, g.L + 1 + dateAt) });
      labelled.add(`${i}|${g.L}`);
    }
  }
  return grids.sort((a, b) => a.row - b.row || a.L - b.L);
}

/** `2 RIR` → 2, `0--1 RIR` → 0 (the lower bound), `1-2 rir` in the notes → 1. */
export function parseRir(target: string, notes = ""): number | undefined {
  for (const src of [target, notes]) {
    const range = /(\d+)\s*-+\s*(\d+)\s*rir/i.exec(src);
    if (range) return Math.min(Number(range[1]), Number(range[2]));
    const single = /(?:~\s*)?(\d+)\s*rir/i.exec(src);
    if (single) return Number(single[1]);
  }
  return undefined;
}

/**
 * Turns the reps cell into sets. Everything here was seen in the real log:
 *   `10,10,8`             reps at the row weight
 *   `100x1,95x10,8,6`     explicit weight×reps; later bare numbers inherit the last weight
 *   `105x1x100x8,6,5`     an "x" typed where a comma was meant
 *   `102,5x5,90x8`        a decimal comma inside a weight
 *   `10.7.-`              dots used as separators
 *   `BWx7`                bodyweight
 *   `14,MYO 14` `myo25`   myo-rep match sets
 *   `~5?` `7 of 6?`       uncertain counts
 *   `-` `0` `8,8-`        a skipped or failed set
 */
export function parseSetTokens(raw: string, rowKg: number | undefined): LoggedSet[] {
  let s = raw.trim().toLowerCase();
  if (!s || /^skipped/.test(s)) return [];
  // A decimal comma ("102,5x5") is indistinguishable from two sets ("5,10,75x5") by shape
  // alone; the row's own weight breaks the tie: a plate fraction is joined when the result
  // is within half to one-and-a-half times the row weight, which a back-off or top single is.
  if (rowKg !== undefined) {
    s = s.replace(/(^|,)(\d+),(5|25|75)(?=x)/g, (m, lead: string, whole: string, frac: string) => {
      const joined = Number(`${whole}.${frac}`);
      return joined >= rowKg * 0.5 && joined <= rowKg * 1.5 ? `${lead}${whole}.${frac}` : m;
    });
  }
  s = s.replace(/x(\d+)x/g, "x$1,");                   // "105x1x100x8" → "105x1,100x8"
  if (!s.includes("x") && /^\d+(\.\d+)+\.?-?$/.test(s) && (s.match(/\./g) ?? []).length >= 2) s = s.replace(/\./g, ","); // "10.7.-"
  const out: LoggedSet[] = [];
  let lastKg: number | "bw" | undefined;
  for (const tokenRaw of s.split(/[,;]/)) {
    const token = tokenRaw.trim().replace(/-+$/, "");
    if (!token || token === "–") continue;
    let m: RegExpExecArray | null;
    if (/^\d+(?:\.\d+)?\s*x$/.test(token)) continue;  // "102.5x" — a set begun and never written down
    if ((m = /^bw\s*x\s*(\d+)/.exec(token))) { lastKg = "bw"; out.push({ kg: "bw", reps: Number(m[1]) }); continue; }
    if ((m = /^(\d+(?:\.\d+)?)\s*x\s*(\d+)/.exec(token))) { lastKg = Number(m[1]); const reps = Number(m[2]); if (reps > 0) out.push({ kg: lastKg, reps }); continue; }
    const myo = /myo/.test(token);
    if ((m = /(\d+)/.exec(token))) {
      const reps = Number(m[1]);
      if (reps <= 0) continue;
      const uncertain = /[~?]/.test(token) || /\bof\b/.test(token);
      out.push({ kg: lastKg ?? rowKg, reps, ...(uncertain ? { uncertain: true } : {}), ...(myo ? { myo: true } : {}) });
    }
  }
  return out;
}

/**
 * Superset groups from the boxes around a grid's result cells. A run of rows whose result
 * cell has a left and a right line is one box until a horizontal line splits it — the
 * bottom of one cell or the top of the next, since Excel draws either as the same line.
 * Returns a group number per sheet row; a box of one row is an exercise on its own.
 */
export function boxGroups(rowsFrom: number, rowsTo: number, column: number, borders: ReadonlyMap<string, CellBorder>): Map<number, number> {
  const out = new Map<number, number>();
  let group = 0, previous: CellBorder | undefined;
  for (let i = rowsFrom; i < rowsTo; i++) {
    const b = borders.get(cellRef(i, column));
    const boxed = !!b && b.left && b.right;
    if (!boxed) { previous = undefined; continue; }
    if (!previous || previous.bottom || b.top) group++;
    out.set(i, group);
    previous = b;
  }
  return out;
}

/** Every exercise row in the sheet, attributed to its session. `borders` (the sheet's, from `readBorders`) adds supersets. */
export function parseBlockLog(rows: Cell[][], borders?: ReadonlyMap<string, CellBorder>): ExerciseEntry[] {
  const grids = findGrids(rows);
  const byColumn = new Map<number, Grid[]>();
  for (const g of grids) (byColumn.get(g.L) ?? byColumn.set(g.L, []).get(g.L)!).push(g);
  const headerRows = new Set(grids.map((g) => g.row));
  const entries: ExerciseEntry[] = [];
  // Grids sit side by side: a row's notes end where the next grid's exercise column starts,
  // or the next grid's exercise name would be read as this one's note.
  const columns = [...byColumn.keys()].sort((a, b) => a - b);
  const notesEnd = (g: Grid) => Math.min(g.Z + 6, columns.find((c) => c > g.L) ?? Infinity);
  const perGrid = new Map<Grid, ExerciseEntry[]>();
  const groupOf = new Map<Grid, Map<number, number>>();
  const boxOf = new Map<ExerciseEntry, number>();

  rows.forEach((r, i) => {
    if (headerRows.has(i)) return;
    for (const [L, list] of byColumn) {
      const name = text(r[L]);
      if (!name) continue;
      const grid = [...list].reverse().find((g) => g.row < i);
      if (!grid?.date) continue;
      // Another grid may have started in this column since; the latest header above wins,
      // which is what the reverse find gives us.
      const kgText = text(r[grid.W]);
      const rowKg = /^\d+(\.\d+)?$/.test(kgText) ? Number(kgText) : undefined;
      const target = grid.T !== undefined ? text(r[grid.T]) : "";
      const repsText = text(r[grid.Z + 1]);
      const end = notesEnd(grid);
      const notes = r.slice(grid.Z + 2, end).map(text).filter(Boolean).join(" ");
      if (!repsText && !kgText) continue; // a note line in the name column, not an exercise
      if (borders && !groupOf.has(grid)) {
        const next = list.find((g) => g.row > grid.row)?.row ?? rows.length;
        groupOf.set(grid, boxGroups(grid.row + 1, next, grid.Z + 1, borders));
      }
      const entry: ExerciseEntry = {
        date: grid.date, session: grid.label, exercise: name, lift: resolveLift(name), rowKg, target,
        rir: parseRir(target, notes), sets: parseSetTokens(repsText, rowKg), notes,
        cells: [`${cellRef(i, L)} exercise`, `${cellRef(i, grid.W)} weight`, `${cellRef(i, grid.Z + 1)} result`,
          ...(notes ? [`${cellRef(i, grid.Z + 2)}:${cellRef(i, end - 1)} notes`] : []), ...(grid.dateCell ? [`${grid.dateCell} date`] : [])],
      };
      const group = groupOf.get(grid)?.get(i);
      if (group !== undefined) boxOf.set(entry, group);
      entries.push(entry);
      (perGrid.get(grid) ?? perGrid.set(grid, []).get(grid)!).push(entry);
    }
  });
  // A box holding two or more exercises is a superset; letter them in session order.
  for (const list of perGrid.values()) {
    // The same exercise twice in one session is two rows, not a clash: number the later ones.
    const seen = new Map<string, number>();
    for (const e of list) {
      const k = `${e.lift.slug}|${entrySlug(e.exercise)}`;
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      if (n > 1) e.repeat = n;
    }
    const sizes = new Map<number, number>();
    for (const e of list) { const g = boxOf.get(e); if (g !== undefined) sizes.set(g, (sizes.get(g) ?? 0) + 1); }
    const letters = new Map<number, string>();
    for (const e of list) {
      const g = boxOf.get(e);
      if (g === undefined || (sizes.get(g) ?? 0) < 2) continue;
      if (!letters.has(g)) letters.set(g, String.fromCharCode(65 + letters.size));
      e.superset = letters.get(g)!;
    }
  }
  return entries.sort((a, b) => a.date.localeCompare(b.date));
}

const entrySlug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Two rows the importer would store under one key (date, lift, exercise), and the one kept. */
export interface KeyConflict {
  key: string;
  kept: ExerciseEntry;
  dropped: ExerciseEntry;
  /** Both rows had sets and they differ: nothing can tell which is right; the sheet needs fixing. */
  unresolved: boolean;
}

/**
 * One entry per stored key. A grid whose date repeats another's — a template copied ahead,
 * a date typed twice — puts two rows under one key, and the table keeps whichever is written
 * last; an empty row must never replace a filled one. The row with more sets wins; on a tie
 * the later one, as before. Every collision is returned so the import can name the cells.
 */
export function dedupeEntries(entries: readonly ExerciseEntry[]): { entries: ExerciseEntry[]; conflicts: KeyConflict[] } {
  const best = new Map<string, ExerciseEntry>();
  const conflicts: KeyConflict[] = [];
  for (const e of entries) {
    const key = `${e.date}|${e.lift.slug}|${entrySlug(e.exercise)}${e.repeat ? `|${e.repeat}` : ""}`;
    const prev = best.get(key);
    if (!prev) { best.set(key, e); continue; }
    const keep = e.sets.length >= prev.sets.length ? e : prev, drop = keep === e ? prev : e;
    best.set(key, keep);
    conflicts.push({ key, kept: keep, dropped: drop, unresolved: drop.sets.length > 0 && JSON.stringify(drop.sets) !== JSON.stringify(keep.sets) });
  }
  const kept = new Set(best.values());
  return { entries: entries.filter((e) => kept.has(e)), conflicts };
}
