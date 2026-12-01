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
 * Needs WORKOUTS_STORAGE (or AzureWebJobsStorage) unless --dry-run.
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

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean", default: false }, program: { type: "string" }, sheet: { type: "string" } },
  });
  const file = positionals[0];
  if (!file) { console.log("Usage: npm run block -- <workbook.xlsx> [--dry-run] [--program NAME] [--sheet NAME]"); process.exit(1); }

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

  if (values["dry-run"]) { console.log("\nDry run — nothing written."); return; }
  const target = loadTableTarget();
  const repository = LiftRepository.fromConnectionString(target.storageConnectionString, target.userId);
  await repository.ensureTable();
  console.log(`\nWritten: ${await repository.upsertMany(records)} rows`);
}

const invokedDirectly = process.argv[1]?.endsWith("import-block-log.js");
if (invokedDirectly) main().catch((e: unknown) => { console.error(`\nImport failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
