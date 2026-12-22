import { readFile } from "node:fs/promises";
import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { config } from "../config/index.js";
import { NORMAL_DAYS, TYPICAL_NIGHT_DAYS, recoveryReport } from "../domain/recovery.js";
import { LOAD_LEAD_IN_DAYS, READINESS_LEAD_IN_DAYS, readiness } from "../domain/readiness.js";
import { RangeError_, resolveRange } from "../http/dateRange.js";
import { isAuthorised } from "../http/auth.js";
import { badRequest, ok, serverError, unauthorised } from "../http/responses.js";
import { getRecoveryRepository, getRepository } from "./shared.js";

/**
 * `/api/recovery`          the Recovery page (sleep, resting HR, HRV against training load)
 * `/api/recovery/data`     what it reads: one row per day with baselines, the weekly join
 *                          with effort, and what a typical night looks like over the range
 */

export async function recoveryData(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const settings = config();
  if (!isAuthorised(request, settings.ingestApiKey)) return unauthorised();
  let range;
  try {
    range = resolveRange(new URL(request.url).searchParams);
  } catch (error) {
    if (error instanceof RangeError_) return badRequest(error.message);
    throw error;
  }
  try {
    const toDate = range.to.toISOString().slice(0, 10);
    // The rating's normals need 60 days before the range; the typical night needs a quarter.
    const leadIn = new Date(range.from.getTime() - Math.max(NORMAL_DAYS, TYPICAL_NIGHT_DAYS) * 86_400_000).toISOString().slice(0, 10);
    const [allDays, workouts] = await Promise.all([
      (await getRecoveryRepository()).list(leadIn, toDate),
      (await getRepository()).listAll({ from: range.from, to: range.to }),
    ]);
    const { days, weeks, typical, current } = recoveryReport(allDays, workouts, range.from, range.to);
    return ok({ from: range.from.toISOString(), to: range.to.toISOString(), days, weeks, typical, current });
  } catch (error) {
    context.error("Failed to build recovery data", error);
    return serverError("Failed to build recovery data");
  }
}

/**
 * `/api/recovery/readiness?asOf=YYYY-MM-DD` — the dashboard's "Today" card: the latest
 * rated night against the 60 days before it, training load (acute:chronic), and the verdict
 * that reads the two. Independent of any range; ratings use the same typical night as the
 * Recovery page with a range ending today, so the two pages agree on the number.
 */
export async function readinessData(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  const settings = config();
  if (!isAuthorised(request, settings.ingestApiKey)) return unauthorised();
  const asOfParam = new URL(request.url).searchParams.get("asOf");
  if (asOfParam !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(asOfParam) || Number.isNaN(Date.parse(asOfParam)))) return badRequest("asOf must be YYYY-MM-DD");
  const asOf = asOfParam ?? new Date().toISOString().slice(0, 10);
  const day = (offset: number) => new Date(Date.parse(`${asOf}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  try {
    const [days, workouts] = await Promise.all([
      (await getRecoveryRepository()).list(day(-READINESS_LEAD_IN_DAYS), asOf),
      (await getRepository()).listAll({ from: new Date(`${day(-LOAD_LEAD_IN_DAYS)}T00:00:00Z`), to: new Date(`${day(1)}T00:00:00Z`) }),
    ]);
    return ok(readiness(days, workouts, asOf));
  } catch (error) {
    context.error("Failed to build readiness", error);
    return serverError("Failed to build readiness");
  }
}

const PAGE_PATH = new URL("../../../public/recovery.html", import.meta.url);
let pagePromise: Promise<string> | undefined;

export async function recoveryPage(_request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    pagePromise ??= readFile(PAGE_PATH, "utf8");
    return {
      status: 200,
      body: await pagePromise,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" },
    };
  } catch (error) {
    pagePromise = undefined;
    context.error("Could not read the recovery page", error);
    return { status: 500, body: "Recovery page is not available in this deployment." };
  }
}

app.http("recoveryPage", { route: "api/recovery", methods: ["GET"], authLevel: "anonymous", handler: recoveryPage });
app.http("readinessData", { route: "api/recovery/readiness", methods: ["GET"], authLevel: "anonymous", handler: readinessData });
app.http("recoveryData", { route: "api/recovery/data", methods: ["GET"], authLevel: "anonymous", handler: recoveryData });
