/**
 * Imports Average to Savage 2.0 / SBS program workbooks.
 *
 *   npm run sbs -- "SBS Hypertrophy Template June 2021.xlsx" [more.xlsx …] [--dry-run] [--verbose] [--prune]
 *
 * Each file is one block; the program name is the file name. Every logged exercise of every
 * dated session becomes one `set` record (source "sbs-log"), name exactly as written. Like the
 * weekly log's import it compares with the live rows of those programs first and writes only
 * new and changed rows; `--prune` deletes the stored rows the workbooks no longer produce (a
 * lift rule or a swap read changed their key). A dry run compares when the storage string is set.
 */
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import process from "node:process";
import { loadTableTarget } from "../src/config/index.js";
import { exerciseVariant } from "../src/domain/strength.js";
import { parseSbsWorkbook } from "../src/ingest/sbsLog.js";
import { readWorkbook } from "../src/ingest/xlsx.js";
import { LiftRepository, type SetRecord } from "../src/storage/liftRepository.js";
import { compareWithLive, printComparison, toSetRecords } from "./import-block-log.js";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean", default: false }, verbose: { type: "boolean", default: false }, prune: { type: "boolean", default: false } },
  });
  if (positionals.length === 0) { console.log("Usage: npm run sbs -- <workbook.xlsx> [more…] [--dry-run] [--verbose]"); process.exit(1); }

  const now = new Date().toISOString();
  const records: SetRecord[] = [];
  const programs = new Set<string>();
  for (const file of positionals) {
    const program = basename(file, extname(file)).trim();
    programs.add(program);
    const report = parseSbsWorkbook(readWorkbook(readFileSync(file)));
    const dates = [...new Set(report.entries.map((e) => e.date))].sort();
    const sets = report.entries.reduce((n, e) => n + e.sets.length, 0);
    const assumed = report.entries.reduce((n, e) => n + e.sets.filter((s) => s.assumed).length, 0);
    console.log(`\n${program}`);
    console.log(`  sessions ${dates.length} (${dates[0] ?? "-"} → ${dates.at(-1) ?? "-"}), exercise rows ${report.entries.length}, sets ${sets} (${assumed} prescribed, not written)`);
    console.log(`  skipped: ${report.trainingMaxRows} training-max rows, ${report.undated} results in undated sessions, ${report.unread.length} results with no sets`);
    const names = new Map<string, number>();
    for (const e of report.entries) names.set(e.exercise, (names.get(e.exercise) ?? 0) + 1);
    const variants = [...names.keys()].filter((n) => exerciseVariant(n)).sort();
    if (variants.length) console.log(`  variants: ${variants.join(" · ")}`);
    if (values.verbose) {
      for (const [n, c] of [...names].sort((a, b) => b[1] - a[1])) console.log(`    ${String(c).padStart(3)}  ${n}`);
      for (const u of report.undatedSessions) console.log(`    undated ${u}`);
      for (const u of report.unread) console.log(`    unread ${u.date} ${u.exercise}: ${u.written}`);
      for (const e of report.entries.filter((x) => x.notes.startsWith("instead of:"))) console.log(`    swap ${e.date} ${(e.notes.split(" | ")[0] ?? "").slice(12)} → ${e.exercise}`);
      for (const e of report.entries.filter((x) => x.notes.includes("written:"))) console.log(`    ${e.date} ${e.exercise}: ${JSON.stringify(e.sets)}  [${e.notes}]`);
    }
    records.push(...toSetRecords(report.entries, program, now, "sbs-log", { file }));
  }

  let target: ReturnType<typeof loadTableTarget> | undefined;
  try { target = loadTableTarget(); } catch { target = undefined; }
  if (!target) {
    if (values["dry-run"]) { console.log(`\nNo WORKOUTS_STORAGE: not compared with the live table.\nDry run — ${records.length} rows, nothing written.`); return; }
    loadTableTarget(); // throws the missing-setting error
    return;
  }
  const repository = LiftRepository.fromConnectionString(target.storageConnectionString, target.userId);
  await repository.ensureTable();
  const keyOf = (r: SetRecord) => repository.keys(r).rowKey;
  const live = (await repository.sets()).filter((r) => r.source === "sbs-log" && r.program !== undefined && programs.has(r.program));
  const comparison = compareWithLive(records, live, keyOf);
  printComparison(comparison);
  if (values["dry-run"]) { console.log("\nDry run — nothing written."); return; }
  const toWrite = [...comparison.added, ...comparison.changed.map((c) => c.record)];
  console.log(`\nWritten: ${toWrite.length ? await repository.upsertMany(toWrite) : 0} rows`);
  if (values.prune && comparison.leftover.length) console.log(`Deleted: ${await repository.deleteSets(comparison.leftover)} leftover rows`);
}

main().catch((e: unknown) => { console.error(`\nImport failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
