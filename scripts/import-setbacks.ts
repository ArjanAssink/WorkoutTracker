/**
 * Imports setback episodes (injuries, tweaks, illness) for the Strength page's overlay.
 *
 *   npm run setbacks -- setback-episodes.json [--dry-run] [--replace]
 *
 * The file is a JSON array of episodes as `domain/setbacks.ts` describes them, each with its
 * sources (workbook, cell, date, note). It is derived from the training logs by the scripts
 * kept with the personal archive, never from this repository. `--replace` deletes stored
 * episodes the file no longer has — use it whenever the whole set was re-derived.
 * Needs WORKOUTS_STORAGE (or AzureWebJobsStorage) unless --dry-run.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import process from "node:process";
import { loadTableTarget } from "../src/config/index.js";
import { parseSetback, setbackKey, type Setback } from "../src/domain/setbacks.js";
import { SetbackRepository } from "../src/storage/setbackRepository.js";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean", default: false }, replace: { type: "boolean", default: false } },
  });
  const file = positionals[0];
  if (!file) { console.log("Usage: npm run setbacks -- <episodes.json> [--dry-run] [--replace]"); process.exit(1); }

  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(raw)) { console.error("Expected a JSON array of episodes."); process.exit(1); }
  const good: Setback[] = [];
  const problems: string[] = [];
  raw.forEach((r, i) => { const s = parseSetback(r); if (typeof s === "string") problems.push(`#${i}: ${s}`); else good.push(s); });
  const keys = new Set<string>();
  for (const s of good) { if (keys.has(setbackKey(s))) problems.push(`duplicate ${setbackKey(s)}`); keys.add(setbackKey(s)); }

  const byTrack = new Map<string, number>();
  for (const s of good) byTrack.set(s.track, (byTrack.get(s.track) ?? 0) + 1);
  console.log(`Episodes          : ${good.length} valid, ${problems.length} rejected`);
  console.log(`Span              : ${good[0]?.start ?? "-"} → ${good.at(-1)?.end ?? "-"}`);
  console.log(`Sources           : ${good.reduce((n, s) => n + s.sources.length, 0)} notes`);
  for (const [t, n] of [...byTrack].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)}  ${t}`);
  for (const p of problems) console.log(`  rejected ${p}`);
  if (problems.length) { console.error("\nNothing written: fix the rejected rows first."); process.exit(1); }

  if (values["dry-run"]) { console.log("\nDry run — nothing written."); return; }
  const target = loadTableTarget();
  const repository = SetbackRepository.fromConnectionString(target.storageConnectionString, target.userId);
  await repository.ensureTable();
  const { written, deleted } = await repository.save(good, values.replace);
  console.log(`\nWritten: ${written} episodes${values.replace ? `, deleted ${deleted} no longer derived` : ""}`);
}

main().catch((e: unknown) => { console.error(`\nImport failed: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
