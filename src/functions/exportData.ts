import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import type { BodyWeight } from "../domain/bodyWeight.js";
import { buildDerived, buildExport, EXPORT_TABLES, plain, type ExportTable, type StoredRow } from "../domain/dataExport.js";
import type { RecoveryDay } from "../domain/recovery.js";
import type { RouteRecord } from "../domain/routes.js";
import type { Workout } from "../domain/workout.js";
import { isAuthorised } from "../http/auth.js";
import { serverError, unauthorised } from "../http/responses.js";
import { dumpTable } from "../storage/tableDump.js";
import { buildLiftsReport } from "./getLifts.js";
import { readComparisonFrom } from "./weeklyComparison.js";

const gzip = promisify(gzipCallback);

/**
 * `GET /api/export` — everything, as one JSON file (`x-api-key` or `Authorization: Bearer`).
 *
 * The raw rows of every table plus the derived calculations (`domain/dataExport.ts`). Sent
 * gzip-compressed when the client accepts it, as an attachment named by date, so the same
 * URL serves the in-app button and a scheduled `curl` on a NAS. A failing calculation is
 * reported in `derivedErrors` rather than failing the export — the raw rows are the backup.
 */
export async function exportData(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const settings = config();
  if (!isAuthorised(request, settings.ingestApiKey)) return unauthorised();

  const now = new Date();
  let tables: Record<ExportTable, StoredRow[]>;
  try {
    const physical = (t: ExportTable) => (t === "workouts" ? settings.tableName : t);
    const dumps = await Promise.all(EXPORT_TABLES.map((t) => dumpTable(settings.storageConnectionString, physical(t), settings.userId)));
    tables = Object.fromEntries(EXPORT_TABLES.map((t, i) => [t, dumps[i]!])) as Record<ExportTable, StoredRow[]>;
  } catch (error) {
    context.error("Failed to read tables for export", error);
    return serverError("Failed to read tables for export");
  }

  const derived: Record<string, unknown> = {};
  const derivedErrors: string[] = [];
  try {
    Object.assign(derived, buildDerived({
      workouts: tables.workouts.map((r) => plain<Workout>(r)),
      recoveryDays: tables.recovery.map((r) => plain<RecoveryDay>(r)),
      weights: tables.bodyweight.map((r) => plain<BodyWeight>(r)),
      routes: tables.routes.map((r) => plain<RouteRecord>(r)),
      profile: settings.profile,
      goalSchedule: settings.goalSchedule,
      comparisonFrom: await readComparisonFrom(),
      now,
    }));
  } catch (error) {
    context.error("Export: derived calculations failed", error);
    derivedErrors.push("workouts, weeks, summary, recovery, readiness, patterns");
  }
  try {
    derived["strength"] = await buildLiftsReport();
  } catch (error) {
    context.error("Export: strength report failed", error);
    derivedErrors.push("strength");
  }

  const document = { ...buildExport(tables, derived, now), ...(derivedErrors.length ? { derivedErrors } : {}) };
  const json = Buffer.from(JSON.stringify(document), "utf8");
  const compress = /\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "");
  const body = compress ? await gzip(json) : json;
  context.log(`Export: ${Object.values(document.counts).reduce((a, b) => a + b, 0)} rows, ${json.length} bytes${compress ? ` (${body.length} gzipped)` : ""}`);

  return {
    status: 200,
    body,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="workout-tracker-export-${now.toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
      vary: "accept-encoding",
      ...(compress ? { "content-encoding": "gzip" } : {}),
    },
  };
}

app.http("exportData", { route: "api/export", methods: ["GET"], authLevel: "anonymous", handler: exportData });
