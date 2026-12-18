import { resolveLift } from "../domain/strength.js";
import { parseRir, parseSetTokens, type ExerciseEntry, type LoggedSet } from "./blockLog.js";
import { cellRef, type Cell } from "./xlsx.js";

/**
 * The Average to Savage 2.0 / SBS program workbooks (2020–2024).
 *
 * One sheet per weekly frequency ("4x", "2x wk1-13"…); only the sheet actually trained
 * carries session dates. Row 2 is a header repeated once per week: a block starts at each
 * "Weight" cell and runs to the next. Two layouts, told apart by their headers:
 *
 *   rep-out       Weight | Reps per normal set | Rep out target | Set goal | Reps on last set | Video | Notes
 *   last-set-rir  Weight | Reps per set | Last set RIR target | Set goal | Sets completed | RIR on last set | Video | Notes
 *
 * Down the sheet: a "Day N" row whose block cells carry that session's date
 * (`01/12/2020 - 15:50`, typed in the Notes column, sometimes in Weight), then one row per
 * exercise. Rows named "… TM" or prescribed "single @8" are training maxes, not sets.
 *
 * What the lifter typed, all seen in the real files:
 *   `15`                  reps on the AMRAP last set; the normal sets are the sheet's prescription
 *   `17,10,6`             each set's reps at the prescribed weight (accessories done RP-style)
 *   `105x1,100x9,7, 90x8` explicit weight×reps, bare numbers inheriting the last weight
 *   `rp:19,5,3`           rest-pause: one set and its mini-sets
 *   `(10,10,10,10)`       parenthesised
 *   `8,8,-` `removed` `?` `Skipped, not recovered`
 *   `1 RIR` in the reps-per-set column — the lifter's own RIR target
 * Weights are the sheet's formula (cached value) unless typed over; a text weight
 * (`handles & red band`) is kept as a note. Exercise names are kept exactly as written,
 * `3. Incline DB Press` included — the prefix is the bench notch.
 */

type Layout = "rep-out" | "last-set-rir";

interface Block {
  week: number;
  layout: Layout;
  from: number;
  to: number;
  weight: number;
  perSet: number | undefined;
  goal: number | undefined;
  result: number | undefined;
  rirLast: number | undefined;
  video: number | undefined;
  notes: number | undefined;
}

export interface SbsEntry extends ExerciseEntry {
  week: number;
  sheet: string;
}

export interface SbsReport {
  entries: SbsEntry[];
  /** Exercise cells with something typed in a block whose day had no date. */
  undated: number;
  trainingMaxRows: number;
  /** Results that produced no sets, with what was written — for the dry run to show. */
  unread: Array<{ date: string; exercise: string; written: string }>;
  /** Which sessions those undated results sat in, for the dry run. */
  undatedSessions: string[];
}

const text = (c: Cell | undefined): string => (c === null || c === undefined ? "" : String(c)).trim();
const num = (c: Cell | undefined): number | undefined => {
  if (typeof c === "number") return Number.isFinite(c) ? c : undefined;
  const t = text(c).replace(",", ".");
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
};

const DMY = /(\d{1,2})\/(\d{1,2})\/(\d{4})/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function cellDate(c: Cell | undefined): string | undefined {
  const t = text(c);
  let iso: string | undefined;
  const iso8601 = ISO.exec(t);
  if (iso8601) iso = t;
  else {
    const m = DMY.exec(t);
    if (m) iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  }
  if (!iso || Number.isNaN(Date.parse(`${iso}T00:00:00Z`))) return undefined;
  const year = Number(iso.slice(0, 4));
  return year >= 2010 && year <= 2035 ? iso : undefined;
}

export function findBlocks(header: Cell[], above: Cell[] = []): Block[] {
  const starts: number[] = [];
  header.forEach((c, j) => { if (text(c).toLowerCase() === "weight") starts.push(j); });
  return starts.map((from, i) => {
    const to = starts[i + 1] ?? from + 8;
    const col = new Map<string, number>();
    for (let j = from; j < to; j++) { const t = text(header[j]).toLowerCase(); if (t && !col.has(t)) col.set(t, j); }
    const layout: Layout = col.has("sets completed") ? "last-set-rir" : "rep-out";
    const weekMatch = /week\s*(\d+)/i.exec(text(above[from]));
    return {
      week: weekMatch ? Number(weekMatch[1]) : i + 1,
      layout, from, to, weight: from,
      perSet: col.get("reps per normal set") ?? col.get("reps per set"),
      goal: col.get("set goal"),
      result: layout === "rep-out" ? col.get("reps on last set") : col.get("sets completed"),
      rirLast: col.get("rir on last set"),
      video: col.get("video"),
      notes: col.get("notes"),
    };
  });
}

/** A note that opens with sets: `3,3,3,3,2 …`, `100x3,3,2 …` — two or more numbers in set notation. */
const SET_NOTATION = /^\s*(?:\d+(?:[.,]\d+)?x)?\d+(?:\s*,\s*(?:\d+(?:[.,]\d+)?x)?\d+)+(?=\s|$)/i;

/** More reps than this in one set is a typo, not a set. */
const MAX_REPS = 100;

/**
 * The Video or Notes cell sometimes names the exercise actually done that week, when it was
 * swapped for the programmed one ("Landmine Press" beside "Incline Bench"). A short name with an exercise word in it and none of a remark's words is read as
 * such a swap; anything else is a note.
 */
const EXERCISE_WORD = /\b(?:press|ohp|raises?|curls?|rows?|fl(?:y|ies|yes)|ext(?:ension|ention)?|pulldowns?|pull-?ups?|chin-?ups?|squats?|deadlifts?|rdls?|lunges?|dips?|shrugs?|prayer|pushdowns?|push-?ups?|hang|calf|thrust|landmine|bench|facepulls?|crunch(?:es)?|plank|good ?mornings?|carry|kickbacks?|swings?|bow ?bar|buffalo)\b/i;
const REMARK_WORD = /\b(?:ivm|voelde|voelt|felt|skip\w*|gestopt|stopped|last|na|because|due|te|was|maar|nog|weer|focus|met|with|instead|ipv|then|after|more|less|bij|op|door|tijdens|niet|geen|avg|hr|bpm|min|klaar|reps?|sets?|rir|kg|deed|gedaan|done|did|easy|hard|zwaar|licht|beter|better|worse|next|volgende|time|keer|tot|to|and|en|of|the|de|het|een|aan|al|van|om|voor|for|wennen|superset|zuur|fucked|sore|pijn|from|here|hier|vanaf)\b|\d/i;
export function swappedExercise(cell: string, programmed: string): string | undefined {
  const whole = cell.trim();
  // The name may lead a remark after a comma ("incline reverse band bow bar, single red band"),
  // or be what a test week tested ("bow bench rep test, …").
  const head = whole.split(",")[0]!.trim().replace(/\s+(?:rep\s+|max\s+)?test$/i, "");
  return swapName(whole, programmed) ?? (head !== whole ? swapName(head, programmed) : undefined);
}

function swapName(t: string, programmed: string): string | undefined {
  const words = t.split(/\s+/);
  if (words.length < 2 || words.length > 7 || t.length > 50) return undefined;
  if (!EXERCISE_WORD.test(t) || REMARK_WORD.test(t.replace(/^\d{1,2}\.\s*/, "").replace(/\s\d{1,2}\.\s/g, " "))) return undefined;
  const same = (a: string) => resolveLift(a).slug.replace(/s$/, "");
  return same(t) === same(programmed) ? undefined : t;
}

/**
 * The sets a Video or Notes cell writes out in full, when they agree with the bare result
 * beside it: the first set is that many reps at the row's weight. Anything else is a note.
 */
export function writtenSetsFor(cell: string, kg: number | undefined, result: number): LoggedSet[] | undefined {
  const at = SET_NOTATION.exec(cell)?.[0];
  if (!at) return undefined;
  const sets = parseSetTokens(at.trim(), kg).filter((s) => s.reps <= MAX_REPS);
  const first = sets[0];
  if (sets.length < 2 || !first || first.reps !== Math.round(result) || (kg !== undefined && first.kg !== kg)) return undefined;
  return sets;
}

const SKIP_RESULT = /^(removed|skip|\?+$|-+$|n\/?a$)/i;

/**
 * The sets one block of one exercise row describes. `perSet`/`goal` are the prescription;
 * `result` is what was typed. Returns no sets when nothing was done.
 */
export function blockSets(layout: Layout, result: Cell, kg: number | undefined, perSet: Cell, goal: Cell): LoggedSet[] {
  const reps = num(perSet);
  const sets = num(goal);
  const r = num(result);
  if (r !== undefined) {
    if (r <= 0) return [];
    if (layout === "last-set-rir") {
      // `Sets completed`: that many sets of the prescribed reps.
      if (reps === undefined || reps <= 0) return [];
      return Array.from({ length: Math.round(r) }, () => ({ kg, reps }));
    }
    // An AMRAP last set after the prescribed normal sets.
    const normal = reps !== undefined && sets !== undefined && sets > 1 ? sets - 1 : 0;
    return [...Array.from({ length: normal }, () => ({ kg, reps: reps!, assumed: true as const })), { kg, reps: Math.round(r) }];
  }
  let written = text(result);
  if (!written || SKIP_RESULT.test(written)) return [];
  const restPause = /^rp\s*:/i.test(written);
  written = written.replace(/^rp\s*:/i, "").replace(/[()]/g, "").trim();
  // A sentence after the numbers ("12, top set, then back-off sets") is a remark, kept in
  // the notes; only the notation before it is sets.
  const prose = /[a-z]{3,}/i.exec(written.replace(/myo|bw/gi, ""));
  if (prose) written = written.slice(0, written.search(new RegExp(`\\b${prose[0]}`, "i"))).replace(/[\s,;]+$/, "");
  // A comma lost between two counts ("12,15,1512") is not a set of 1,512 reps.
  const parsed = parseSetTokens(written, kg).filter((s) => s.reps <= MAX_REPS)
    // "20x50" on a 100 kg row is twenty reps at 50 kg, written the other way round.
    .map((s) => (kg && typeof s.kg === "number" && s.kg < kg * 0.5 && s.reps >= kg * 0.5 && s.reps <= kg * 1.5 && s.kg <= 30 ? { ...s, kg: s.reps, reps: s.kg } : s));
  return restPause ? parsed.map((s, i) => (i === 0 ? s : { ...s, restPause: true })) : parsed;
}

const isDayRow = (name: string): boolean => /^day\s*\d+/i.test(name);
const isSectionRow = (name: string): boolean => /^(accessories|weight|week\s*\d+)$/i.test(name);

/** Every logged exercise of one program sheet. */
export function parseSbsSheet(rows: Cell[][], sheet: string): SbsReport {
  const report: SbsReport = { entries: [], undated: 0, trainingMaxRows: 0, unread: [], undatedSessions: [] };
  const headerAt = rows.findIndex((r, i) => i < 6 && r.some((c) => text(c).toLowerCase() === "weight"));
  if (headerAt < 0) return report;
  const blocks = findBlocks(rows[headerAt]!, rows[headerAt - 1] ?? []);
  if (blocks.length === 0) return report;

  const blockDateAt = (r: Cell[], b: Block): { date: string; col: number } | undefined => {
    for (let j = b.from; j < b.to; j++) { const d = cellDate(r[j]); if (d) return { date: d, col: j }; }
    return undefined;
  };
  const blockDate = (r: Cell[], b: Block): string | undefined => blockDateAt(r, b)?.date;
  // Whatever else was typed beside a session's date is about the session ("bro day", "15 days").
  const blockNote = (r: Cell[], b: Block): string => r.slice(b.from, b.to).map(text).filter((t) => t && !cellDate(t)).join(" · ");

  let day = "";
  let dates: Array<string | undefined> = [];
  let dateCells: Array<string | undefined> = [];
  let dayNotes: string[] = [];
  // Sessions written by hand below the program grid: a dated row inside a week's block, then
  // exercises named in the column left of that week's Weight (the previous week's Notes).
  let extras: Array<{ date: string; n: number; note: string; cell: string } | undefined> = [];
  const undatedKeys = new Set<string>();
  for (let i = headerAt + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const name0 = text(r[0]);
    if (isDayRow(name0)) {
      day = name0;
      dates = blocks.map((b) => blockDate(r, b));
      dateCells = blocks.map((b) => { const at = blockDateAt(r, b); return at ? cellRef(i, at.col) : undefined; });
      dayNotes = blocks.map((b) => blockNote(r, b));
      extras = blocks.map(() => undefined);
      continue;
    }
    if (!day || (name0 && isSectionRow(name0))) continue;
    const trainingMax = name0 !== "" && (/\bTM\s*$/i.test(name0) || blocks.some((b) => b.perSet !== undefined && /single\s*@/i.test(text(r[b.perSet]))));
    if (trainingMax) { report.trainingMaxRows++; continue; }
    const startedHere = new Set<number>();
    if (!name0) {
      blocks.forEach((b, k) => {
        const at = blockDateAt(r, b);
        if (at) { extras[k] = { date: at.date, n: (extras[k]?.n ?? 0) + 1, note: blockNote(r, b), cell: cellRef(i, at.col) }; startedHere.add(k); }
      });
    }

    blocks.forEach((b, k) => {
      if (startedHere.has(k)) return;
      const extra = extras[k];
      const name = extra ? text(r[b.from - 1]) : name0;
      if (!name || isSectionRow(name) || /\bTM\s*$/i.test(name)) return;
      const result = b.result !== undefined ? r[b.result] : undefined;
      const date = extra?.date ?? dates[k];
      const session = extra ? `Week ${b.week} · extra ${extra.n}` : `Week ${b.week} · ${day}`;
      const sessionNote = extra ? extra.note : dayNotes[k];
      // A result left blank with the sets written in the note instead ("3,3,3,3,2 felt light").
      const noteText = b.notes !== undefined ? text(r[b.notes]) : "";
      const fromNote = !text(result) && SET_NOTATION.exec(noteText)?.[0];
      const typed = text(result) || (fromNote ? fromNote.trim() : "");
      if (!date) { if (typed && typed !== "0") { report.undated++; undatedKeys.add(`${sheet} · ${session}`); } return; }
      if (!typed) return;
      const kg = num(r[b.weight]);
      const weightText = kg === undefined ? text(r[b.weight]) : "";
      const perSet = b.perSet !== undefined ? r[b.perSet] ?? null : null;
      const goal = b.goal !== undefined ? r[b.goal] ?? null : null;
      let sets = blockSets(b.layout, fromNote ? typed : result ?? null, kg, perSet, goal);
      // A bare result with every set written out beside it ("12" and "60x12,50x8,8,8,40x10"):
      // the written sets are what was done, not the prescription rebuilt around the last set.
      const writtenCol = num(result) !== undefined
        ? [b.video, b.notes].find((c) => c !== undefined && writtenSetsFor(text(r[c]), kg, num(result)!) !== undefined)
        : undefined;
      if (writtenCol !== undefined) sets = writtenSetsFor(text(r[writtenCol]), kg, num(result)!)!;
      // "3 MYO Reps" as the set goal: `9,3,2` is an activation set and its match sets.
      if (/myo/i.test(text(goal)) && num(result) === undefined) sets = sets.map((s, n) => (n === 0 || s.restPause ? s : { ...s, myo: true }));
      const perSetText = text(perSet);
      const notes = [
        weightText && !cellDate(weightText) ? `weight: ${weightText}` : "",
        fromNote ? `sets from note` : num(result) === undefined ? `written: ${typed}` : "",
        num(goal) === undefined && text(goal) ? `goal: ${text(goal)}` : "",
        b.video !== undefined ? text(r[b.video]) : "",
        // Below the grid the Notes column doubles as the next week's name column.
        b.notes !== undefined && !(extras[k + 1] && blocks[k + 1]!.from - 1 === b.notes) ? text(r[b.notes]) : "",
        sessionNote ? `session: ${sessionNote}` : "",
      ].filter(Boolean).join(" | ");
      if (sets.length === 0) { report.unread.push({ date, exercise: name, written: typed }); return; }
      const rirLast = b.rirLast !== undefined ? num(r[b.rirLast] ?? null) : undefined;
      const rir = b.layout === "last-set-rir" ? rirLast : num(perSet) === undefined ? parseRir(perSetText) : undefined;
      const dateCell = extra ? extra.cell : dateCells[k];
      const swapCol = [b.video, b.notes].find((c) => c !== undefined && swappedExercise(text(r[c]), name) !== undefined);
      const swapped = swapCol !== undefined ? swappedExercise(text(r[swapCol]), name)! : undefined;
      const cells = [
        `${cellRef(i, extra ? b.from - 1 : 0)} exercise`, `${cellRef(i, b.weight)} weight`,
        ...(fromNote ? [`${cellRef(i, b.notes!)} result (in the note)`] : b.result !== undefined ? [`${cellRef(i, b.result)} result`] : []),
        ...(b.notes !== undefined && !fromNote && text(r[b.notes]) ? [`${cellRef(i, b.notes)} notes`] : []),
        ...(dateCell ? [`${dateCell} date`] : []),
      ];
      if (swapped !== undefined) cells.splice(1, 0, `${cellRef(i, swapCol!)} exercise done instead`);
      if (writtenCol !== undefined) cells.push(`${cellRef(i, writtenCol)} sets written out`);
      report.entries.push({
        date, session, exercise: swapped ?? name, lift: resolveLift(swapped ?? name),
        rowKg: kg, target: perSetText, rir, sets, notes: swapped !== undefined ? [`instead of: ${name}`, notes].filter(Boolean).join(" | ") : notes,
        cells, week: b.week, sheet,
      });
    });
  }
  report.undatedSessions = [...undatedKeys];
  return report;
}

/**
 * The whole workbook. Split sheets ("4x wk1-5" / "4x wk6-20") repeat the earlier weeks,
 * so the same session can appear twice: one entry per date, session and exercise, keeping
 * the one with the most sets.
 */
export function parseSbsWorkbook(sheets: Map<string, Cell[][]>): SbsReport {
  const all: SbsReport = { entries: [], undated: 0, trainingMaxRows: 0, unread: [], undatedSessions: [] };
  const best = new Map<string, SbsEntry>();
  for (const [name, rows] of sheets) {
    if (/^(quick setup|setup|untouched|instructions?)$/i.test(name.trim())) continue;
    const r = parseSbsSheet(rows, name);
    all.undated += r.undated;
    all.trainingMaxRows += r.trainingMaxRows;
    all.unread.push(...r.unread);
    all.undatedSessions.push(...r.undatedSessions);
    for (const e of r.entries) {
      // Case aside: one sheet names "BB Wrist Curls", the other the programmed lift with
      // "BB wrist curls" in its note. On equal sets across sheets the one naming it directly wins.
      const key = `${e.date}|${e.session}|${e.exercise.toLowerCase()}`;
      const prev = best.get(key);
      const swap = (x: SbsEntry) => x.notes.startsWith("instead of:");
      if (!prev || e.sets.length > prev.sets.length || (e.sets.length === prev.sets.length && e.sheet !== prev.sheet && swap(prev) && !swap(e))) best.set(key, e);
    }
  }
  all.entries = [...best.values()].sort((a, b) => a.date.localeCompare(b.date) || a.session.localeCompare(b.session));
  const seen = new Set(all.entries.map((e) => `${e.date}|${e.exercise}`));
  all.unread = all.unread.filter((u) => !seen.has(`${u.date}|${u.exercise}`));
  return all;
}
