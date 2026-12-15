/**
 * Imports a weekly training log workbook — the "block tracker" sheet with session grids.
 *
 *   npm run block -- Cable_Rack_Summer_2025.xlsx [--dry-run] [--program "Cable Rack Summer 2025"] [--sheet Sheet1]
 *
 * Every exercise row becomes one `set` record: the date and session it sat under, the lift
 * it resolved to, the row weight, the stated RIR, and the sets as written. The Strength
 * page derives the session's top set from these; nothing is thrown away here.
 *
 * The program name labels the block on the PR chart; it defaults to the file name.
 * With WORKOUTS_STORAGE (or AzureWebJobsStorage) set — a dry run included — it lists what the
 * import does to the live rows: new, changed (with the fields), and rows of this program the
 * workbook no longer has. Only new and changed rows are written; `--prune` deletes the leftovers.
 * Writing needs the storage string; a dry run without it only parses.
 */
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import process from "node:process";
import { loadTableTarget } from "../src/config/index.js";
import { dedupeEntries, findGrids, parseBlockLog, type ExerciseEntry } from "../src/ingest/blockLog.js";
import { exerciseVariant } from "../src/domain/strength.js";
import { cellRef, readBorders, readWorkbook, sheetRef } from "../src/ingest/xlsx.js";
import { LiftRepository, type Provenance, type SetRecord } from "../src/storage/liftRepository.js";

/** `sourceFile` + `sourceCells` for a record read from `cells` ("G12 result") of one sheet. */
export function provenance(file: string | undefined, sheet: string | undefined, cells: string[] | undefined): Provenance {
  return {
    ...(file ? { sourceFile: basename(file) } : {}),
    ...(sheet !== undefined && cells?.length ? { sourceCells: cells.map((c) => sheetRef(sheet, c)).join(" · ") } : {}),
  };
}

export function toSetRecords(
  entries: Array<ExerciseEntry & { sheet?: string }>, program: string, now: string, source = "block-log",
  origin: { file?: string; sheet?: string } = {},
): SetRecord[] {
  return entries.map((e) => {
    const variant = exerciseVariant(e.exercise);
    return {
    kind: "set", date: e.date, program, session: e.session, exercise: e.exercise,
    ...(variant ? { variant } : {}),
    lift: e.lift.slug, family: e.lift.family, label: e.lift.label,
    ...(e.rowKg !== undefined ? { rowKg: e.rowKg } : {}),
    ...(e.rir !== undefined ? { rir: e.rir } : {}),
    ...(e.superset ? { superset: e.superset } : {}),
    ...(e.repeat ? { repeat: e.repeat } : {}),
    sets: JSON.stringify(e.sets),
    ...(e.notes ? { notes: e.notes } : {}),
    ...provenance(origin.file, e.sheet ?? origin.sheet, e.cells),
    source, recordedAt: now,
  } satisfies SetRecord;
  });
}

export interface LiveComparison {
  added: SetRecord[];
  changed: Array<{ record: SetRecord; was: SetRecord; fields: string[] }>;
  unchanged: number;
  /** Stored rows of this program the workbook no longer produces: a date or name fixed in the sheet, a lift rule changed. */
  leftover: SetRecord[];
}

/** Every stored field but the write time; an absent field and `undefined` are the same. */
const comparable = (r: SetRecord): Map<string, string> =>
  new Map(Object.entries(r).filter(([k, v]) => k !== "recordedAt" && v !== undefined && v !== null).map(([k, v]) => [k, JSON.stringify(v)]));

/**
 * What an import would do to the live rows: which rows are new, which change (and in which
 * fields), and which stored rows of the same program and source the workbook no longer has.
 * `live` should already be limited to that program and source.
 */
export function compareWithLive(fresh: SetRecord[], live: SetRecord[], keyOf: (r: SetRecord) => string): LiveComparison {
  const stored = new Map(live.map((r) => [keyOf(r), r]));
  const freshKeys = new Set<string>();
  const out: LiveComparison = { added: [], changed: [], unchanged: 0, leftover: [] };
  for (const record of fresh) {
    const key = keyOf(record);
    freshKeys.add(key);
    const was = stored.get(key);
    if (!was) { out.added.push(record); continue; }
    const a = comparable(record), b = comparable(was);
    const fields = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
    if (fields.length) out.changed.push({ record, was, fields }); else out.unchanged++;
  }
  out.leftover = live.filter((r) => !freshKeys.has(keyOf(r)));
  return out;
}

export function printComparison(c: LiveComparison): void {
  console.log(`\nAgainst the live table: ${c.added.length} new, ${c.changed.length} changed, ${c.unchanged} unchanged, ${c.leftover.length} only in the table`);
  for (const r of c.added) console.log(`  new      ${r.date} ${r.exercise} | ${r.sets}`);
  for (const { record: r, was, fields } of c.changed) {
    console.log(`  changed  ${r.date} ${r.exercise} (${fields.join(", ")})${fields.includes("sets") ? ` | was ${was.sets} now ${r.sets}` : ""}`);
  }
  for (const r of c.leftover) console.log(`  leftover ${r.date} ${r.exercise} | ${r.sets}`);
  if (c.leftover.length) console.log("  Leftover rows stay in the table unless the import runs with --prune.");
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false }, program: { type: "string" }, sheet: { type: "string" },
      prune: { type: "boolean", default: false },
    },
  });
  const file = positionals[0];
  if (!file) { console.log("Usage: npm run block -- <workbook.xlsx> [--dry-run] [--prune] [--program NAME] [--sheet NAME]"); process.exit(1); }

  const program = values.program ?? basename(file, extname(file)).replace(/[_-]+/g, " ").trim();
  const now = new Date().toISOString();
  const buffer = readFileSync(file);
  const sheets = readWorkbook(buffer);
  const sheetName = values.sheet ?? sheets.keys().next().value;
  const rows = sheetName !== undefined ? sheets.get(sheetName) : undefined;
  if (!rows) { console.error(`Sheet not found; the workbook has: ${[...sheets.keys()].join(", ")}`); process.exit(1); }

  // Cell borders carry the supersets: a box around the result cells done together.
  const parsed = parseBlockLog(rows, sheetName !== undefined ? readBorders(buffer).get(sheetName) : undefined);
  // Two grids under one date would store two rows under one key; keep the filled one, name the rest.
  const { entries, conflicts } = dedupeEntries(parsed);
  const records = toSetRecords(entries, program, now, "block-log", { file, ...(sheetName !== undefined ? { sheet: sheetName } : {}) });
  const dates = [...new Set(entries.map((e) => e.date))].sort();
  console.log(`Program           : ${program}`);
  console.log(`Sessions          : ${dates.length} dates, ${dates[0]} → ${dates[dates.length - 1]}`);
  console.log(`Exercise rows     : ${entries.length}, of which ${entries.filter((e) => e.sets.length === 0).length} with no sets parsed`);
  console.log(`In a superset     : ${entries.filter((e) => e.superset).length} rows, ${new Set(entries.filter((e) => e.superset).map((e) => `${e.date}|${e.superset}`)).size} supersets`);
  const perLift = new Map<string, number>();
  for (const e of entries) perLift.set(e.lift.label, (perLift.get(e.lift.label) ?? 0) + 1);
  for (const [label, n] of [...perLift].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${label}`);
  for (const e of entries.filter((x) => x.sets.length === 0 && x.rowKg)) console.log(`  unparsed: ${e.date} ${e.exercise} — reps cell empty or unreadable`);
  const unread = findGrids(rows).filter((g) => !g.date);
  if (unread.length) {
    console.log(`\nGrids whose date could not be read (their rows are skipped): ${unread.length}`);
    for (const g of unread) console.log(`  ${g.label} at ${g.dateCell ?? cellRef(g.row, g.L)}: ${JSON.stringify(g.dateText ?? "no date")}`);
  }
  if (conflicts.length) {
    const where = (e: ExerciseEntry) => e.cells?.find((c) => c.endsWith(" result"))?.replace(" result", "") ?? "?";
    console.log(`\nSame date, lift and exercise twice: ${conflicts.length} rows — a grid's date repeats another's`);
    for (const c of conflicts) {
      console.log(`  ${c.kept.date} ${c.kept.exercise}: kept ${where(c.kept)} (${c.kept.sets.length} sets), dropped ${where(c.dropped)} (${c.dropped.sets.length} sets)${c.unresolved ? " — both filled, fix the date in the sheet" : ""}`);
    }
  }

  // The comparison needs the storage string; a dry run without one still parses.
  let target: ReturnType<typeof loadTableTarget> | undefined;
  try { target = loadTableTarget(); } catch { target = undefined; }
  if (!target) {
    if (values["dry-run"]) { console.log("\nNo WORKOUTS_STORAGE: not compared with the live table.\nDry run — nothing written."); return; }
    loadTableTarget(); // throws the missing-setting error
    return;
  }
  const repository = LiftRepository.fromConnectionString(target.storageConnectionString, target.userId);
  await repository.ensureTable();
  const keyOf = (r: SetRecord) => repository.keys(r).rowKey;
  const live = (await repository.sets()).filter((r) => r.source === "block-log" && r.program === program);
  const comparison = compareWithLive(records, live, keyOf);
  printComparison(comparison);

  if (values["dry-run"]) { console.log("\nDry run — nothing written."); return; }
  // Only what differs is written, so an unchanged row keeps its recordedAt.
  const toWrite = [...comparison.added, ...comparison.changed.map((c) => c.record)];
  console.log(`\nWritten: ${toWrite.length ? await repository.upsertMany(toWrite) : 0} rows`);
  if (values.prune && comparison.leftover.length) console.log(`Deleted: ${await repository.deleteSets(comparison.leftover)} leftover rows`);
}

const invokedDirectly = process.argv[1]?.endsWith("import-block-log.js");
if (invokedDirectly) main().catch((e: unknown) => { console.error(`\nImport failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
