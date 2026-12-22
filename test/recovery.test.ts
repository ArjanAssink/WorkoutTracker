import { describe, expect, it } from "vitest";
import {
  circularSd, dailyRecovery, nightOf, rateDay, rateWeek, weeklyRecovery, withBaselines, type RecoverySample,
} from "../src/domain/recovery.js";
import type { Workout } from "../src/domain/workout.js";
import { extractRecovery } from "../src/ingest/healthAutoExport.js";

const watch = "Watch", phone = "iPhone";
const seg = (stage: RecoverySample["stage"], start: string, end: string, sourceName = watch): RecoverySample =>
  ({ metric: "sleep", start, end, value: 1, stage, sourceName });

// A real-shaped night: in bed 23:10, asleep 23:30 → 06:50 with two short wakes.
const night = [
  seg("core", "2026-10-07 23:30:00 +0200", "2026-10-08 00:40:00 +0200"),
  seg("deep", "2026-10-08 00:40:00 +0200", "2026-10-08 01:30:00 +0200"),
  seg("core", "2026-10-08 01:30:00 +0200", "2026-10-08 03:00:00 +0200"),
  seg("awake", "2026-10-08 03:00:00 +0200", "2026-10-08 03:03:00 +0200"),
  seg("rem", "2026-10-08 03:03:00 +0200", "2026-10-08 04:00:00 +0200"),
  seg("core", "2026-10-08 04:00:00 +0200", "2026-10-08 06:20:00 +0200"),
  seg("awake", "2026-10-08 06:20:00 +0200", "2026-10-08 06:21:30 +0200"),
  seg("rem", "2026-10-08 06:21:30 +0200", "2026-10-08 06:50:00 +0200"),
  seg("inBed", "2026-10-07 23:10:00 +0200", "2026-10-08 06:55:00 +0200", phone),
];

describe("nightOf", () => {
  it("files a sleep by the morning it ends on, by wall clock", () => {
    expect(nightOf("2026-10-07 23:30:00 +0200")).toBe("2026-10-08");
    expect(nightOf("2026-10-08 02:00:00 +0200")).toBe("2026-10-08");
    expect(nightOf("2026-10-08 14:00:00 +0200")).toBe("2026-10-08"); // an afternoon nap stays with its day
    expect(nightOf("2026-10-08 16:00:00 +0200")).toBe("2026-10-09"); // an evening doze is the next night's
  });
});

describe("dailyRecovery — sleep", () => {
  it("assembles a staged night from the watch and ignores the phone's in-bed duplicate for totals", () => {
    const [d] = dailyRecovery({ samples: night }, "health-export");
    expect(d!.date).toBe("2026-10-08");
    expect(d!.sleepAsleepSeconds).toBe((70 + 50 + 90 + 57 + 140 + 28.5) * 60);
    expect(d!.sleepDeepSeconds).toBe(50 * 60);
    expect(d!.sleepRemSeconds).toBe((57 + 28.5) * 60);
    expect(d!.sleepAwakeSeconds).toBe(4.5 * 60);
    expect(d!.sleepAwakenings).toBe(2);
    expect(d!.sleepStaged).toBe(true);
    expect(d!.sleepSourceName).toBe(watch);
    expect(d!.sleepStart).toBe("2026-10-07T21:30:00.000Z");
    expect(d!.bedtimeMinutes).toBe(23 * 60 + 30);
    expect(d!.wakeMinutes).toBe(6 * 60 + 50);
  });

  it("falls back to in-bed time when no source has stages", () => {
    const [d] = dailyRecovery({ samples: [seg("inBed", "2017-01-03 23:00:00 +0100", "2017-01-04 07:00:00 +0100", "Clock")] }, "health-export");
    expect(d!.sleepAsleepSeconds).toBeUndefined(); // in-bed is not a measurement of sleep
    expect(d!.sleepInBedSeconds).toBe(8 * 3600);
    expect(d!.sleepStaged).toBe(false);
    expect(d!.bedtimeMinutes).toBe(23 * 60);
  });

  it("drops a fragment too short to be a night", () => {
    expect(dailyRecovery({ samples: [seg("core", "2026-10-08 14:00:00 +0200", "2026-10-08 14:10:00 +0200")] }, "health-export")).toEqual([]);
  });

  it("takes a pre-summarised night from Health Auto Export in hours", () => {
    const [d] = dailyRecovery({ nights: [{ end: "2026-10-08T06:50:00+02:00", start: "2026-10-07T23:30:00+02:00", asleepHours: 7, deepHours: 0.8, remHours: 1.4, coreHours: 4.8, awakeHours: 0.1, inBedHours: 7.7 }] }, "health-auto-export");
    expect(d!.date).toBe("2026-10-08");
    expect(d!.sleepAsleepSeconds).toBe(25200);
    expect(d!.sleepStaged).toBe(true);
    expect(d!.bedtimeMinutes).toBe(23 * 60 + 30);
  });
});

describe("dailyRecovery — the daytime and overnight quantities", () => {
  const q = (metric: RecoverySample["metric"], start: string, value: number): RecoverySample => ({ metric, start, end: start, value });
  it("averages HRV over the day, files respiratory rate under the morning, scales SpO₂ to percent", () => {
    const days = dailyRecovery({ samples: [
      q("restingHeartRate", "2026-10-08 00:18:00 +0200", 57.4),
      q("hrv", "2026-10-08 03:18:00 +0200", 60), q("hrv", "2026-10-08 15:00:00 +0200", 40),
      q("respiratoryRate", "2026-10-07 23:51:00 +0200", 14), q("respiratoryRate", "2026-10-08 05:00:00 +0200", 16),
      q("spo2", "2026-10-08 10:00:00 +0200", 0.97),
      q("wristTemperature", "2026-10-07 23:09:00 +0200", 36.41),
      q("daylight", "2026-10-08 10:23:00 +0200", 5), q("daylight", "2026-10-08 10:28:00 +0200", 5),
    ] }, "health-export");
    expect(days).toHaveLength(1);
    const d = days[0]!;
    expect(d).toMatchObject({ date: "2026-10-08", restingHeartRate: 57, hrv: 50, hrvSamples: 2, respiratoryRate: 15, spo2: 97, wristTemperature: 36.41, daylightMinutes: 10 });
  });
  it("takes the night's HRV from the readings between falling asleep and waking", () => {
    // The fixture night: asleep 23:30, awake 06:50 (+02:00).
    const days = dailyRecovery({ samples: [
      ...night,
      q("hrv", "2026-10-07 23:00:00 +0200", 30), // before falling asleep
      q("hrv", "2026-10-08 01:00:00 +0200", 70), q("hrv", "2026-10-08 03:18:00 +0200", 60),
      q("hrv", "2026-10-08 15:00:00 +0200", 40), // the afternoon
    ] }, "health-export");
    const d = days.find((x) => x.date === "2026-10-08")!;
    expect(d).toMatchObject({ hrvNight: 65, hrvNightSamples: 2, hrvSamples: 3 });
    expect(d.hrv).toBeCloseTo(56.7, 1);
    expect(days.find((x) => x.date === "2026-10-07")?.hrvNight).toBeUndefined(); // no night ends that day
  });
  it("takes the largest single source for the day's steps, never the sum of watch and phone", () => {
    const [d] = dailyRecovery({ samples: [
      { metric: "steps", start: "2026-10-07 08:04:41 +0200", end: "2026-10-07 08:05:34 +0200", value: 26, sourceName: "Watch" }, { metric: "steps", start: "2026-10-07 09:00:00 +0200", end: "2026-10-07 09:10:00 +0200", value: 9177, sourceName: "Watch" },
      { metric: "steps", start: "2026-10-07 08:04:00 +0200", end: "2026-10-07 09:00:00 +0200", value: 8844, sourceName: "iPhone" },
    ] }, "health-export");
    expect(d!.steps).toBe(9203);
  });
  it("rejects implausible values rather than storing a glitch", () => {
    expect(dailyRecovery({ samples: [q("restingHeartRate", "2026-10-08 00:18:00 +0200", 300)] }, "health-export")).toEqual([]);
  });
});

describe("withBaselines", () => {
  it("gives each day the median of its previous four weeks, once a week of values exists", () => {
    const days = Array.from({ length: 40 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), restingHeartRate: 55 + (i % 3), hrv: 50, source: "health-export" as const, recordedAt: "x",
    }));
    const v = withBaselines(days);
    expect(v[3]!.restingHeartRateBaseline).toBeUndefined();
    expect(v[10]!.restingHeartRateBaseline).toBe(56);
    expect(v[39]!.hrvBaseline).toBe(50);
  });
  it("gives each day its 60-day normal once two weeks of values exist, HRV on the log scale", () => {
    const days = Array.from({ length: 70 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), restingHeartRate: 55 + (i % 3), hrv: i % 2 ? 40 : 60, source: "health-export" as const, recordedAt: "x",
    }));
    const v = withBaselines(days);
    expect(v[13]!.hrvNormal).toBeUndefined();
    expect(v[14]!.restingHeartRateNormal?.n).toBe(14);
    expect(v[69]!.restingHeartRateNormal).toMatchObject({ mean: 56, n: 60 });
    expect(v[69]!.hrvNormal!.mean).toBeCloseTo((Math.log(40) + Math.log(60)) / 2, 3); // geometric, not 50
  });
});

describe("weeklyRecovery", () => {
  it("joins the week's training load with how its nights went", () => {
    const w = (startedAt: string, effort: number): Workout => ({ id: startedAt, activityType: "strength", startedAt, endedAt: startedAt, durationSeconds: 3600, effort, effortModel: "trimp", source: "shortcut", recordedAt: startedAt });
    const days = [
      { date: "2026-03-09", sleepAsleepSeconds: 7 * 3600, sleepDeepSeconds: 3600, sleepRemSeconds: 1.5 * 3600, sleepStaged: true, sleepAwakenings: 2, bedtimeMinutes: 23 * 60, restingHeartRate: 56, hrv: 48, source: "health-export" as const, recordedAt: "x" },
      { date: "2026-03-10", sleepAsleepSeconds: 6 * 3600, sleepDeepSeconds: 0.5 * 3600, sleepRemSeconds: 3600, sleepStaged: true, sleepAwakenings: 4, bedtimeMinutes: 24 * 60 + 30, restingHeartRate: 60, hrv: 40, source: "health-export" as const, recordedAt: "x" },
      { date: "2026-03-11", sleepAsleepSeconds: 8 * 3600, sleepDeepSeconds: 3600, sleepRemSeconds: 2 * 3600, sleepStaged: true, sleepAwakenings: 0, bedtimeMinutes: 22 * 60 + 30, restingHeartRate: 55, hrv: 55, source: "health-export" as const, recordedAt: "x" },
    ];
    const [week] = weeklyRecovery(days, [w("2026-03-09T07:00:00Z", 80), w("2026-03-11T07:00:00Z", 120)], new Date("2026-03-09T00:00:00Z"), new Date("2026-03-16T00:00:00Z"));
    expect(week).toMatchObject({ weekStart: "2026-03-09", sessions: 2, effort: 200, nights: 3, asleepSeconds: 7 * 3600, awakenings: 2, restingHeartRate: 57, hrv: 47.7 });
    expect(week!.deepPct).toBeCloseTo((2.5 / 21) * 100, 0);
    expect(week!.bedtimeSdMinutes).toBeGreaterThan(40);
    expect(week!.bedtimeMinutes).toBe(23 * 60);
  });
});

describe("circularSd", () => {
  it("treats times either side of midnight as close together", () => {
    expect(circularSd([23 * 60 + 50, 24 * 60 + 10, 10, 1430])).toBeLessThan(15);
    expect(circularSd([22 * 60, 2 * 60])).toBeGreaterThan(100);
  });
});

describe("extractRecovery — Health Auto Export metrics", () => {
  it("reads nights and the quantities, ignoring metrics it does not know", () => {
    const body = { data: { metrics: [
      { name: "sleep_analysis", units: "hr", data: [{ date: "2026-10-08 06:50:00 +0200", sleepStart: "2026-10-07 23:30:00 +0200", sleepEnd: "2026-10-08 06:50:00 +0200", inBed: 7.7, asleep: 0, totalSleep: 7, core: 4.8, deep: 0.8, rem: 1.4, awake: 0.1, source: "Watch" }] },
      { name: "resting_heart_rate", units: "bpm", data: [{ date: "2026-10-08 00:18:00 +0200", qty: 57 }] },
      { name: "heart_rate_variability", units: "ms", data: [{ date: "2026-10-08 03:18:00 +0200", qty: 48.2 }] },
      { name: "blood_oxygen_saturation", units: "%", data: [{ date: "2026-10-08 10:00:00 +0200", qty: 97 }] },
      { name: "step_count", units: "count", data: [{ date: "2026-10-08 10:00:00 +0200", qty: 9000 }] },
      { name: "flights_climbed", units: "count", data: [{ date: "2026-10-08 10:00:00 +0200", qty: 12 }] },
    ] } };
    const { samples, nights } = extractRecovery(body);
    expect(nights).toHaveLength(1);
    expect(nights[0]).toMatchObject({ asleepHours: 7, deepHours: 0.8, sourceName: "Watch" });
    expect(samples.map((s) => s.metric)).toEqual(["restingHeartRate", "hrv", "spo2", "steps"]);
    const [d] = dailyRecovery(extractRecovery(body), "health-auto-export");
    expect(d).toMatchObject({ date: "2026-10-08", restingHeartRate: 57, hrv: 48.2, spo2: 97, sleepAsleepSeconds: 25200, steps: 9000 });
  });
  it("reads a real watch night where `asleep` is the unspecified stage and `totalSleep` the total", () => {
    const body = { data: { metrics: [{ name: "sleep_analysis", units: "hr", data: [{ date: "2026-10-12 00:00:00 +0200", asleep: 0, totalSleep: 7.42, core: 4.9, deep: 0.7, rem: 1.82, awake: 0.12, inBed: 7.6, sleepStart: "2026-10-11 23:20:00 +0200", sleepEnd: "2026-10-12 06:52:00 +0200", inBedStart: "2026-10-11 23:10:00 +0200", inBedEnd: "2026-10-12 06:55:00 +0200", source: "Watch" }] }] } };
    const [d] = dailyRecovery(extractRecovery(body), "health-auto-export");
    expect(d).toMatchObject({ date: "2026-10-12", sleepAsleepSeconds: Math.round(7.42 * 3600), sleepDeepSeconds: Math.round(0.7 * 3600), sleepStaged: true, bedtimeMinutes: 23 * 60 + 20, wakeMinutes: 6 * 60 + 52 });
  });
  it("does not mistake the sleeping wrist temperature for the night", () => {
    const body = { data: { metrics: [{ name: "apple_sleeping_wrist_temperature", units: "degC", data: [{ date: "2026-10-08 07:00:00 +0200", qty: 36.1, source: "Watch" }] }] } };
    const { samples, nights } = extractRecovery(body);
    expect(nights).toEqual([]);
    expect(samples.map((s) => s.metric)).toEqual(["wristTemperature"]);
  });
  it("returns nothing for a payload without metrics", () => {
    expect(extractRecovery({ data: { workouts: [] } })).toEqual({ samples: [], nights: [] });
  });
});

describe("the recovery rating", () => {
  const typical = { asleepSeconds: 8 * 3600, awakenings: 3, respiratoryRate: 12.5 };
  // Normal: HRV 50 ms with an sd of 0.1 on the log scale (about ±10 %), resting HR 60 ± 2 bpm.
  const hrvNormal = { mean: Math.log(50), sd: 0.1, n: 60 }, restingHeartRateNormal = { mean: 60, sd: 2, n: 60 };
  const base = { date: "2026-10-08", source: "health-export" as const, recordedAt: "x", restingHeartRateBaseline: 60, hrvBaseline: 50, wristTemperatureBaseline: 36, hrvNormal, restingHeartRateNormal };

  it("scores a textbook night at 100 and labels it recovered", () => {
    const r = rateDay({ ...base, sleepAsleepSeconds: 8 * 3600, hrv: 55, restingHeartRate: 59, sleepAwakenings: 2, respiratoryRate: 12.3, wristTemperature: 35.9 }, typical)!;
    expect(r.score).toBe(100);
    expect(r.label).toBe("recovered");
    expect(r.components.map((c) => c.key)).toEqual(["sleep", "hrv", "rhr", "wakeups", "resp", "temp"]);
  });

  it("drops with short sleep, a raised resting pulse and a sunken HRV, each against its own spread", () => {
    // 1.75 sd below normal each: 1.25 sd past the smallest worthwhile change, 40 points per sd.
    const r = rateDay({ ...base, sleepAsleepSeconds: 6 * 3600, hrvNight: 50 * Math.exp(-0.175), hrvNightNormal: hrvNormal, restingHeartRate: 63.5 }, typical)!;
    const by = Object.fromEntries(r.components.map((c) => [c.key, c]));
    expect(by.sleep!.score).toBe(50);  // 6 of 8 hours: ratio 0.75
    expect(by.hrv!.score).toBe(50);
    expect(by.rhr!.score).toBe(50);
    expect(r.score).toBe(50);
    expect(r.label).toBe("under-recovered");
    expect(by.rhr!.detail).toBe("+3.5 bpm vs normal");
    expect(by.hrv!.detail).toBe("−16% vs normal");
  });

  it("prefers the asleep readings once they have a normal, and says when it falls back to the day's", () => {
    const night = rateDay({ ...base, sleepAsleepSeconds: 8 * 3600, hrv: 30, hrvNight: 50, hrvNightNormal: hrvNormal }, typical)!;
    expect(night.components.find((c) => c.key === "hrv")).toMatchObject({ score: 100, detail: "0% vs normal" });
    const day = rateDay({ ...base, sleepAsleepSeconds: 8 * 3600, hrv: 50, hrvNight: 50 }, typical)!; // no asleep normal yet
    expect(day.components.find((c) => c.key === "hrv")!.detail).toBe("0% vs normal (day average)");
  });

  it("does not mark down a change inside your day-to-day noise", () => {
    // −4 % with a ±10 % spread is 0.4 sd: inside the smallest worthwhile change.
    const r = rateDay({ ...base, sleepAsleepSeconds: 8 * 3600, hrv: 48, restingHeartRate: 60.8 }, typical)!;
    expect(r.components.find((c) => c.key === "hrv")!.score).toBe(100);
    expect(r.components.find((c) => c.key === "rhr")!.score).toBe(100);
  });

  it("judges the same drop by your own spread, with a floor for a very steady history", () => {
    const at = (sd: number) => rateDay({ ...base, hrvNormal: { ...hrvNormal, sd }, sleepAsleepSeconds: 8 * 3600, hrv: 40 }, typical)!
      .components.find((c) => c.key === "hrv")!.score;
    expect(at(0.25)).toBeGreaterThan(at(0.1));   // −20 % is under 1 sd for a noisy HRV, over 2 for a steady one
    expect(at(0.01)).toBe(at(0.08));             // the floor
    expect(at(0.1)).toBe(31);                    // ln(0.8) = −0.223 → z −2.23 → 100 − 1.73 × 40
  });

  it("has no HRV or resting-HR part until two weeks of normal exist", () => {
    const { hrvNormal: _h, restingHeartRateNormal: _r, ...young } = base;
    expect(rateDay({ ...young, sleepAsleepSeconds: 8 * 3600, hrv: 50, restingHeartRate: 60 }, typical)).toBeUndefined();
  });

  it("renormalises when a signal is missing, and refuses without sleep plus a heart signal", () => {
    const r = rateDay({ ...base, sleepAsleepSeconds: 8 * 3600, restingHeartRate: 60 }, typical)!;
    expect(r.score).toBe(100);
    expect(r.components).toHaveLength(2);
    expect(rateDay({ ...base, sleepAsleepSeconds: 8 * 3600 }, typical)).toBeUndefined();
    expect(rateDay({ ...base, hrv: 50, restingHeartRate: 60 }, typical)).toBeUndefined();
  });

  it("never rewards above the ceiling", () => {
    const r = rateDay({ ...base, sleepAsleepSeconds: 10 * 3600, hrv: 80, restingHeartRate: 50 }, typical)!;
    expect(r.score).toBe(100);
  });

  it("rates a week from its days and its bedtime regularity", () => {
    const good = rateDay({ ...base, sleepAsleepSeconds: 8 * 3600, hrv: 50, restingHeartRate: 60 }, typical)!;
    const poor = rateDay({ ...base, sleepAsleepSeconds: 6 * 3600, hrv: 40, restingHeartRate: 64 }, typical)!;
    const steady = rateWeek([good, good, poor], 20)!;
    const erratic = rateWeek([good, good, poor], 120)!;
    expect(steady.score).toBeGreaterThan(erratic.score);
    expect(steady.components.find((c) => c.key === "consistency")!.score).toBe(100);
    expect(erratic.components.find((c) => c.key === "consistency")!.score).toBe(0);
    expect(rateWeek([good, poor], 20)).toBeUndefined(); // two rated days is not a week
  });
});
