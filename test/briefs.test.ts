import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpRequest, InvocationContext } from "@azure/functions";
import { resetConfig } from "../src/config/index.js";
import { brief, localToday } from "../src/functions/brief.js";
import {
  buildBrief, hours, liftBrief, liftSessionsBrief, ordinal, rankLifts, readinessBrief, recoveryBrief, sessionBrief, trainingBrief, weeksBrief, weightBrief, workoutsBrief,
} from "../src/mcp/briefs.js";
import type { ApiCall } from "../src/mcp/tools.js";

const lift = (slug: string, family: string, label: string) => ({ slug, family, label });
const LIFTS = [lift("close-grip-bench", "bench", "Close-grip bench"), lift("bench", "bench", "Bench press"), lift("pull-up", "pull", "Pull-up"), lift("ssb-squat", "squat", "SSB squat"), lift("squat", "squat", "Back squat")];

describe("rankLifts", () => {
  it("prefers the exact lift, then the family's own, then any containing it", () => {
    expect(rankLifts(LIFTS, "bench").map((l) => l.slug)).toEqual(["bench", "close-grip-bench"]);
    expect(rankLifts(LIFTS, "Squats")[0]!.slug).toBe("squat");
    expect(rankLifts(LIFTS, "SSB squat")[0]!.slug).toBe("ssb-squat");
  });

  it("reads spoken forms: spaces, plurals, case", () => {
    expect(rankLifts(LIFTS, "pull ups")[0]!.slug).toBe("pull-up");
    expect(rankLifts(LIFTS, "close grip bench")[0]!.slug).toBe("close-grip-bench");
    expect(rankLifts(LIFTS, "curl")).toEqual([]);
  });
});

describe("liftBrief", () => {
  const body = {
    prs: [
      { lift: lift("bench", "bench", "Bench press"), points: [
        { date: "2024-01-10", kg: 100, reps: 5, e1rm: 112 },
        { date: "2026-06-01", kg: 90, reps: 5, e1rm: 100 },
        { date: "2026-09-15", kg: 92.5, reps: 6, e1rm: 104, rir: 1, submax: true },
      ] },
      { lift: lift("pull-up", "pull", "Pull-up"), points: [{ date: "2026-11-01", kg: 20, loadKg: 100, reps: 5, e1rm: 37 }] },
      { lift: lift("close-grip-bench", "bench", "Close-grip bench"), points: [] },
    ],
  };

  it("gives the best ever, the best this year, the latest sets and the trend", () => {
    const text = liftBrief(body, "bench", "2026-12-02").text;
    expect(text).toContain("Bench press.");
    expect(text).toContain("Best ever: 112 (100 kg × 5 on 2024-01-10)");
    expect(text).toContain("Best in the last 12 months: 104 (92.5 kg × 6 on 2026-09-15)");
    expect(text).toContain("Latest is 93% of the best ever.");
    expect(text).toContain("Three months before the latest (2026-06-01): e1RM 100, so +4 kg since.");
    expect(text).toContain("- 2026-09-15: 92.5 kg × 6 (1 in reserve, not to failure), e1RM 104");
    expect(text).toContain("their e1RM is a floor");
    expect(text).toContain('Other lifts matching "bench": Close-grip bench.');
    expect(text.indexOf("2026-09-15: ")).toBeLessThan(text.indexOf("2026-06-01: "));
  });

  it("skips the trend line when the previous set is years back", () => {
    const old = { prs: [{ lift: lift("squat", "squat", "Back squat"), points: [{ date: "2019-04-01", kg: 140, reps: 5, e1rm: 160 }, { date: "2026-05-01", kg: 80, reps: 5, e1rm: 92 }] }] };
    expect(liftBrief(old, "squat", "2026-12-02").text).not.toContain("Three months before");
  });

  it("writes pull-ups as bodyweight plus the added load", () => {
    const text = liftBrief(body, "pull ups", "2026-12-02").text;
    expect(text).toContain("counting only the load added to bodyweight");
    expect(text).toContain("bodyweight + 20 kg × 5");
  });

  it("names the lifts on record when nothing matches", () => {
    expect(liftBrief(body, "curl", "2026-12-02").text).toBe('No lift matches "curl". Lifts on record: Bench press, Pull-up, Close-grip bench.');
  });
});

describe("liftSessionsBrief", () => {
  const sessions = {
    sessions: [
      { id: "2026-12-01", date: "2026-12-01", title: "Full Body A", exercises: [
        { exercise: "Bench", lift: lift("bench", "bench", "Bench press"), sets: [{ kg: 90, reps: 5 }, { kg: 90, reps: 5 }, { kg: 90, reps: 5 }, { kg: 85, reps: 8 }], rir: 1 },
        { exercise: "Plank", lift: lift("plank", "other", "Plank"), sets: [] },
        { exercise: "Rows", lift: lift("row", "row", "Row"), sets: [{ kg: 60, reps: 10 }] },
      ] },
      { id: "2026-11-28", date: "2026-11-28", title: "Legs", exercises: [{ exercise: "Squat", lift: lift("squat", "squat", "Back squat"), sets: [{ kg: 100, reps: 5 }] }] },
    ],
  };
  const ratings = { ratings: { "2026-12-01": { label: "Good", percentile: 72 }, "2026-11-28": { label: "Poor", percentile: 3 } } };

  it("lists sessions with a lift's sets, collapsing identical ones", () => {
    const text = liftSessionsBrief(sessions, ratings, "bench", 6).text;
    expect(text).toContain('2026-12-01 "Full Body A" — rated good (72nd percentile of the year before), 3 exercises:');
    expect(text).toContain("- Bench press: 90 kg × 5 ×3, 85 kg × 8 (1 in reserve)");
    expect(text).not.toContain("Row");
    expect(text).not.toContain("2026-11-28");
  });

  it("without a lift lists every exercise that has sets", () => {
    const text = liftSessionsBrief(sessions, ratings, undefined, 6).text;
    expect(text).toContain("- Row: 60 kg × 10");
    expect(text).not.toContain("Plank");
    expect(text).toContain("rated poor (3rd percentile");
  });
});

it("ordinal", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 50, 72, 103].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "50th", "72nd", "103rd"]);
  expect([59, 60, 3600, 3660 + 540].map(hours)).toEqual(["1 min", "1 min", "1 h 00 min", "1 h 10 min"]);
});

describe("sessionBrief", () => {
  it("gives the rating, the diagnosis and one line per exercise", () => {
    const text = sessionBrief({
      date: "2026-12-01", title: "Full Body A", program: "Block",
      rating: { label: "Average", percentile: 50, against: 100, counts: { record: 1, up: 2, held: 0, down: 1 } },
      diagnosis: { headline: "On par", because: ["60 min against a usual 60 min"] },
      exercises: [{ label: "Bench press", headline: "90 kg × 5 — same as last time" }],
    }).text;
    expect(text).toBe([
      'Lifting session 2026-12-01 "Full Body A" (Block).',
      "Rating: Average, 50th percentile of the 100 sessions in the year before (1 record, 2 up, 1 down).",
      "Diagnosis: On par — 60 min against a usual 60 min.",
      "Per exercise, against the last time and the best at the same weight:",
      "- Bench press: 90 kg × 5 — same as last time",
    ].join("\n"));
  });
});

describe("readinessBrief", () => {
  it("leads with the verdict and keeps recovery and load apart", () => {
    const text = readinessBrief({
      asOf: "2026-12-02",
      verdict: { headline: "Train as planned", because: ["recovery about usual"] },
      recovery: { band: "below", usual: { days: 60 }, rating: { score: 61, label: "fair", components: [{ label: "Sleep", detail: "−90 min vs typical" }] } },
      load: { ratio: 1.05, band: "balanced", last7Effort: 170, typical7Effort: 200 },
    }).text;
    expect(text.split("\n")[1]).toBe("Verdict: Train as planned (recovery about usual).");
    expect(text).toContain('61/100, "fair", below usual against the previous 60 nights');
    expect(text).toContain("- Sleep: −90 min vs typical");
    expect(text).toContain("acute:chronic ratio 1.05 (balanced)");
  });
  it("gives each part's points and weight, and how they add up to the score", () => {
    const text = readinessBrief({
      asOf: "2026-12-22",
      recovery: { band: "below", usual: { days: 60 }, rating: { score: 71, label: "okay", components: [
        { key: "sleep", label: "Sleep", score: 100, weight: 30, detail: "+5 min vs typical" },
        { key: "rhr", label: "Resting HR", score: 30, weight: 30, detail: "+6 bpm vs normal" },
        { key: "hrv", label: "HRV", score: 80, weight: 40, detail: "−20% vs normal" },
      ] } },
    }).text;
    expect(text).toContain("- Resting HR: +6 bpm vs normal → 30/100 points, weighs 30%, adds 9.0");
    expect(text).toContain("How it adds up: 30.0 + 9.0 + 32.0 = 71.0, shown as 71");
  });
});

describe("weeksBrief", () => {
  const week = (weekStart: string, verdict: string, totalSessions: number) => ({ weekStart, verdict, totalSessions, effort: 200.4, effortRatio: 1, targets: [{ label: "BJJ", actual: 2, sessions: 2 }] });

  it("counts the streak over complete weeks only, past the weeks shown", () => {
    const body = { weeks: [week("2026-11-02", "short", 1), week("2026-11-09", "good", 5), week("2026-11-16", "perfect", 6), week("2026-11-23", "very good", 6), week("2026-11-30", "short", 1)] };
    const text = weeksBrief(body, "2026-12-02", 2).text;
    expect(text).toContain("Current streak: 3 complete weeks at good or better.");
    expect(text).toContain("Week of 2026-11-30 (in progress): so far short; 1 session (BJJ 2/2); effort 200, 100% of typical.");
    expect(text).toContain("Week of 2026-11-23: very good");
    expect(text).not.toContain("2026-11-16");
  });

  it("says 'at least' when every week fetched counts", () => {
    expect(weeksBrief({ weeks: [week("2026-11-23", "good", 5)] }, "2026-12-02", 4).text).toContain("at least 1 complete week");
  });
});

describe("training, workouts, weight, recovery", () => {
  it("training totals and the split by activity", () => {
    const text = trainingBrief({ totals: { workouts: 3, activeDays: 3, durationSeconds: 9000, distanceMeters: 5000, effort: 150.4 }, byActivity: [{ label: "Running", workouts: 1, durationSeconds: 1800, distanceMeters: 5000, effort: 40 }] }, 28, undefined).text;
    expect(text).toBe("Last 28 days: 3 workouts on 3 days, 2 h 30 min, 5 km, effort 150 TRIMP.\nBy activity:\n- Running: 1×, 30 min, 5 km, effort 40");
  });

  it("workouts newest first, in local time", () => {
    const body = { workouts: [
      { startedAt: "2026-11-01T18:00:00Z", label: "BJJ", durationSeconds: 5400, averageHeartRate: 120.4, effort: 80 },
      { startedAt: "2026-11-03T23:30:00Z", label: "Walking", durationSeconds: 1200, distanceMeters: 1500 },
    ] };
    const text = workoutsBrief(body, 10, "Europe/Amsterdam").text;
    expect(text.split("\n")).toEqual([
      "Workouts, newest first (2 of 2 in range; local time):",
      "- 2026-11-04 00:30 Walking: 20 min, 1.5 km",
      "- 2026-11-01 19:00 BJJ: 1 h 30 min, avg HR 120, effort 80",
    ]);
  });

  it("weight: latest, the 7-day averages at each end, the range", () => {
    const weights = ["2026-11-01", "2026-11-02", "2026-11-20", "2026-11-28", "2026-11-30"].map((date, i) => ({ date, kg: [80, 81, 79, 78, 79][i] }));
    const text = weightBrief({ weights }, 30).text;
    expect(text).toContain("Latest: 79 kg on 2026-11-30.");
    expect(text).toContain("7-day average now 78.5 kg; at the start of the period (2026-11-01) 80.5 kg; change −2 kg.");
    expect(text).toContain("Lowest 78 kg (2026-11-28), highest 81 kg (2026-11-02).");
  });

  it("recovery per night, newest first, leaving out what is missing", () => {
    const text = recoveryBrief({ typical: { asleepSeconds: 27000, hrv: 50, restingHeartRate: 58 }, days: [
      { date: "2026-12-01", sleepAsleepSeconds: 25200, hrv: 48.6, restingHeartRate: 60, rating: { score: 80, label: "ok" } },
      { date: "2026-12-02", sleepAsleepSeconds: 28800 },
    ] }).text;
    expect(text.split("\n").slice(1)).toEqual([
      "Typical night: 7 h 30 min asleep, HRV 50 ms, resting HR 58 bpm.",
      "- 2026-12-02: slept 8 h 00 min",
      "- 2026-12-01: rating 80 (ok), slept 7 h 00 min, HRV 49 ms, resting HR 60",
    ]);
  });
});

describe("buildBrief", () => {
  function fakeApi(responses: Record<string, unknown>) {
    const calls: Array<{ path: string; query: Record<string, string> }> = [];
    const api: ApiCall = async (path, query) => {
      calls.push({ path, query });
      return path in responses ? { status: 200, body: responses[path] } : { status: 500, body: { error: "boom" } };
    };
    return { api, calls };
  }

  it("asks each endpoint with defaults relative to today", async () => {
    const { api, calls } = fakeApi({ "api/lifts/sessions": { sessions: [] }, "api/weekly": { weeks: [] }, "api/workouts": { workouts: [] } });
    await buildBrief(api, "lift-sessions", { lift: "bench" }, "2026-12-02", "UTC");
    await buildBrief(api, "weeks", { weeks: "2" }, "2026-12-02", "UTC");
    await buildBrief(api, "workouts", { activity: "BJJ" }, "2026-12-02", "UTC");
    expect(calls).toEqual([
      { path: "api/lifts/sessions", query: { from: "2025-12-02", to: "2026-12-02" } },
      { path: "api/lifts/ratings", query: {} },
      { path: "api/weekly", query: { weeks: "52", until: "today" } },
      { path: "api/workouts", query: { days: "14", activityType: "BJJ" } },
    ]);
  });

  it("still lists sessions when the ratings fail", async () => {
    const { api } = fakeApi({ "api/lifts/sessions": { sessions: [{ id: "2026-12-01", date: "2026-12-01", exercises: [{ exercise: "Bench", sets: [{ kg: 90, reps: 5 }] }] }] } });
    expect((await buildBrief(api, "lift-sessions", {}, "2026-12-02", "UTC")).text).toContain('2026-12-01 "session", 1 exercises:');
  });

  it("rejects bad parameters before calling anything", async () => {
    const { api, calls } = fakeApi({});
    await expect(buildBrief(api, "lift", {}, "2026-12-02", "UTC")).rejects.toThrow("'lift' is required");
    await expect(buildBrief(api, "weeks", { weeks: "99" }, "2026-12-02", "UTC")).rejects.toThrow("from 1 to 26");
    await expect(buildBrief(api, "session", { session: "yesterday" }, "2026-12-02", "UTC")).rejects.toThrow("YYYY-MM-DD");
    expect(calls).toHaveLength(0);
  });

  it("passes an endpoint's error on", async () => {
    await expect(buildBrief(fakeApi({}).api, "readiness", {}, "2026-12-02", "UTC")).rejects.toThrow("boom");
  });
});

describe("GET /api/brief/{topic}", () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env["INGEST_API_KEY"] = "ingest-key";
    process.env["AzureWebJobsStorage"] = "UseDevelopmentStorage=true";
    resetConfig();
  });
  afterEach(() => {
    process.env = { ...env };
    resetConfig();
  });
  const call = (topic: string, key?: string) =>
    brief(new HttpRequest({ url: `https://x/api/brief/${topic}`, method: "GET", params: { topic }, headers: key ? { "x-api-key": key } : {} }), new InvocationContext());

  it("wants the ingest key", async () => {
    expect((await call("readiness")).status).toBe(401);
  });

  it("names the topics for an unknown one, and rejects bad parameters with 400", async () => {
    const unknown = await call("nope", "ingest-key");
    expect(unknown.status).toBe(404);
    expect(JSON.stringify(unknown.jsonBody)).toContain("lift, lift-sessions, session");
    expect((await call("lift", "ingest-key")).status).toBe(400);
  });

  it("dates today in Amsterdam", () => {
    expect(localToday(new Date("2026-12-01T23:30:00Z"))).toBe("2026-12-02");
  });
});
