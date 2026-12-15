/**
 * Imports older training logs (2013–2015): the coached program's "Training" sheets in full,
 * and the pull-up / chin-up columns of the per-row trackers (`src/ingest/archiveLog.ts`).
 *
 *   npm run archive -- <workbook.xlsx> [more.xlsx …] [--dry-run] [--verbose]
 *
 * The layout is recognised from each workbook's headers; a file that matches none is
 * reported and skipped. The program name is the file name. Every row is a `set` record
 * (source "archive-log") with its file and cells. Before writing, the rows are compared with
 * the live table like the weekly log's import: new, changed, unchanged, and stored rows of
 * these programs that the parse no longer produces. Needs WORKOUTS_STORAGE unless --dry-run.
 */
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import process from "node:process";
import { loadTableTarget } from "../src/config/index.js";
import { isCoachSheet, parseCoachSheet, parseColumnLog, type ArchiveReport } from "../src/ingest/archiveLog.js";
import { readWorkbook } from "../src/ingest/xlsx.js";
import { LiftRepository, type SetRecord } from "../src/storage/liftRepository.js";
import { compareWithLive, printComparison, toSetRecords } from "./import-block-log.js";

const SOURCE = "archive-log";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean", default: false }, verbose: { type: "boolean", default: false } },
  });
  if (positionals.length === 0) { console.log("Usage: npm run archive -- <workbook.xlsx> [more…] [--dry-run] [--verbose]"); process.exit(1); }

  const now = new Date().toISOString();
  const records: SetRecord[] = [];
  const programs = new Set<string>();
  for (const file of positionals) {
    const program = basename(file, extname(file)).trim();
    const book = readWorkbook(readFileSync(file));
    const training = book.get("Training");
    const report: ArchiveReport = training && isCoachSheet(training) ? parseCoachSheet(training) : parseColumnLog(book);
    console.log(`\n${program}`);
    if (!report.entries.length) { console.log("  no layout recognised, or nothing logged — skipped"); continue; }
    programs.add(program);
    const dates = [...new Set(report.entries.map((e) => e.date))].sort();
    const sets = report.entries.reduce((n, e) => n + e.sets.length, 0);
    console.log(`  sessions ${dates.length} (${dates[0]} → ${dates.at(-1)}), exercise rows ${report.entries.length}, sets ${sets}`);
    console.log(`  skipped: ${report.undated} values in undated columns, ${report.unread.length} cells with no sets`);
    for (const f of report.fixes) console.log(`  fix: ${f}`);
    const names = new Map<string, { n: number; lift: string }>();
    for (const e of report.entries) names.set(e.exercise, { n: (names.get(e.exercise)?.n ?? 0) + 1, lift: e.lift.slug });
    console.log(`  exercises: ${[...names].map(([n, v]) => `${n} → ${v.lift} (${v.n})`).join(" · ")}`);
    if (values.verbose) for (const u of report.unread) console.log(`    unread ${u.date} ${u.cell} ${u.exercise}: ${u.written}`);
    records.push(...toSetRecords(report.entries, program, now, SOURCE, { file }));
  }

  let repository: LiftRepository | undefined;
  try {
    const target = loadTableTarget();
    repository = LiftRepository.fromConnectionString(target.storageConnectionString, target.userId);
  } catch {
    if (!values["dry-run"]) throw new Error("No WORKOUTS_STORAGE: nothing written.");
    console.log(`\nNo WORKOUTS_STORAGE: not compared with the live table. Dry run — ${records.length} rows.`);
    return;
  }
  const live = (await repository.sets()).filter((r) => r.source === SOURCE && programs.has(r.program));
  const comparison = compareWithLive(records, live, (r) => { const k = repository!.keys(r); return `${k.partitionKey}|${k.rowKey}`; });
  printComparison(comparison);
  // Two rows with one key would overwrite each other; say so rather than lose one quietly.
  const keys = new Map<string, number>();
  for (const r of records) { const k = repository.keys(r).rowKey; keys.set(k, (keys.get(k) ?? 0) + 1); }
  for (const [k, n] of keys) if (n > 1) console.log(`  duplicate key, ${n} rows: ${k}`);
  if (values["dry-run"]) { console.log("Dry run — nothing written."); return; }
  const changed = [...comparison.added, ...comparison.changed.map((c) => c.record)];
  console.log(`Written: ${changed.length ? await repository.upsertMany(changed) : 0} rows`);
}

main().catch((e: unknown) => { console.error(`\nImport failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
