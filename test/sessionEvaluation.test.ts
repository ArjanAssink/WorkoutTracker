import { describe, expect, it } from "vitest";
import type { LiftSession, SessionExercise, SessionRecording } from "../src/domain/liftSessions.js";
import { band, COMPOUND_WEIGHT, diagnose, evaluateSession, percentileOf, ratingsFor, ratingDistribution, expectedReps, parseElapsed, rate, sessionBlocks, type Context, type ExerciseEvaluation } from "../src/domain/sessionEvaluation.js";

const ex = (name: string, slug: string, sets: Array<{ kg?: number; reps: number; myo?: boolean }>, over: Partial<SessionExercise> = {}): SessionExercise => ({
  exercise: name, lift: { slug, family: "bench", label: name }, sets, volumeKg: 0, reps: 0, notes: [], ...over,
});
const session = (date: string, title: string, exercises: SessionExercise[]): LiftSession => ({
  id: date, date, program: "P", title, label: title, source: "block-log", exercises, notes: [],
  totals: { exercises: exercises.length, sets: 0, reps: 0, volumeKg: 0 },
});
const incline = (variant: string, kg: number, ...reps: number[]) => ex(`${variant}. Incline DB Press`, "incline-db-press", reps.map((r) => ({ kg, reps: r })), { variant });

describe("parseElapsed", () => {
  it("reads mm:ss and h:mm:ss, ignoring what follows", () => {
    expect(parseElapsed("8:55")).toBe(535);
    expect(parseElapsed("44:30 -a")).toBe(2670);
    expect(parseElapsed("1:02:30")).toBe(3750);
    expect(parseElapsed("left shoulder felt off")).toBeUndefined();
  });
});

describe("sessionBlocks", () => {
  it("cuts the session at its stamps; the rest is an open block", () => {
    const s = session("2026-12-01", "A", [
      ex("a", "a", [{ reps: 5 }], { notes: ["8:55"] }), ex("b", "b", [{ reps: 5 }]), ex("c", "c", [{ reps: 5 }], { notes: ["32:00"] }), ex("d", "d", [{ reps: 5 }]),
    ]);
    expect(sessionBlocks(s)).toEqual([
      { exercises: ["a"], fromSeconds: 0, toSeconds: 535 },
      { exercises: ["b", "c"], fromSeconds: 535, toSeconds: 1920 },
      { exercises: ["d"], fromSeconds: 1920 },
    ]);
  });
});

describe("expectedReps", () => {
  it("follows Wendler without a curve", () => {
    // 24 × 20 → 1RM ≈ 39.98; at 28 that is ≈ 12.9 reps.
    expect(expectedReps({ kg: 24, reps: 20 }, 28, undefined)).toBeCloseTo(12.9, 0);
  });
  it("uses the personal curve when given", () => {
    expect(expectedReps({ kg: 100, reps: 5 }, 100, { k: 0.02, anchorKg: 110, anchorReps: 1, points: 4 })).toBe(5);
  });
});

describe("evaluateSession", () => {
  const today = session("2026-12-01", "Full Body A", [incline("2", 28, 16, 11)]);

  it("compares a notch only with the same notch", () => {
    const history = [
      session("2026-11-28", "Push", [incline("1", 28, 18, 9)]),
      session("2026-11-10", "Full Body A", [incline("2", 28, 17, 10)]),
    ];
    const ev = evaluateSession({ session: today, sessions: [today, ...history] });
    const e = ev.exercises[0]!;
    expect(e.windows[0]!.date).toBe("2026-11-10");
    expect(e.windows[0]!.repDelta).toBe(-1);
    expect(e.outcome).toBe("down");
  });

  it("finds the best at the weight per window and says how close", () => {
    const history = [
      session("2026-11-10", "A", [incline("2", 28, 16, 10)]),
      session("2026-09-12", "A", [incline("2", 28, 19, 12)]),
      session("2025-03-01", "A", [incline("2", 28, 21)]),
    ];
    const e = evaluateSession({ session: today, sessions: [today, ...history] }).exercises[0]!;
    const [last, six, twelve, all] = e.windows;
    expect(last!.repDelta).toBe(0);
    expect(last!.totalDelta).toBe(1);
    expect(e.outcome).toBe("up"); // same best set, one more rep in total
    expect(six!.bestReps).toMatchObject({ reps: 19, date: "2026-09-12" });
    expect(twelve!.bestReps!.reps).toBe(19);
    expect(all!.bestReps).toMatchObject({ reps: 21, date: "2025-03-01" });
    expect(e.notes.some((n) => n.includes("19 reps") && n.includes("84%"))).toBe(true);
  });

  it("compares a new weight with what the curve expects", () => {
    const history = [session("2026-11-10", "A", [incline("2", 24, 20)])];
    const e = evaluateSession({ session: today, sessions: [today, ...history] }).exercises[0]!;
    expect(e.windows[0]!.nearest).toMatchObject({ kg: 24, reps: 20 });
    expect(e.windows[0]!.nearest!.expectedReps).toBeCloseTo(12.9, 0);
    // 16 at 28 beats the ~13 expected, and 28 is heavier than anything before: a record.
    expect(e.outcome).toBe("record");
    expect(e.heavierThanUsual).toBe(true);
    expect(e.headline).toContain("better than expected");
  });

  it("calls a heavier weight up when it beats the curve by less than a rep, a lighter one held", () => {
    const row = (date: string, kg: number, reps: number) => session(date, "A", [ex("Row", "row", [{ kg, reps }])]);
    const expect13 = expectedReps({ kg: 24, reps: 20 }, 28, undefined)!;
    const reps = Math.ceil(expect13); // within a rep above the ~12.9 expected
    expect(reps - expect13).toBeGreaterThan(0);
    expect(reps - expect13).toBeLessThan(1);
    const heavier = row("2026-12-01", 28, reps);
    const up = evaluateSession({ session: heavier, sessions: [heavier, row("2026-11-24", 24, 20), row("2026-10-01", 40, 20)] }).exercises[0]!;
    expect(up.outcome).toBe("up");
    expect(up.headline).toContain("better than expected");
    // The other way: 24 for one rep more than 28 × 13 predicts is no gain.
    const lighterExpect = expectedReps({ kg: 28, reps: 13 }, 24, undefined)!;
    const lighterReps = Math.ceil(lighterExpect);
    expect(lighterReps - lighterExpect).toBeGreaterThan(0);
    expect(lighterReps - lighterExpect).toBeLessThan(1);
    const lighter = row("2026-12-01", 24, lighterReps);
    const held = evaluateSession({ session: lighter, sessions: [lighter, row("2026-11-24", 28, 13), row("2026-10-01", 40, 30)] }).exercises[0]!;
    expect(held.outcome).toBe("held");
  });

  it("does not call a rep record when a heavier set had as many reps", () => {
    const history = [session("2026-11-10", "A", [incline("2", 28, 14), incline("2", 30, 16)])];
    const e = evaluateSession({ session: today, sessions: [today, ...history] }).exercises[0]!;
    expect(e.record).toBeUndefined();
  });

  it("finds a heavier weight done for as many reps, per window", () => {
    const squat = (date: string, kg: number, reps: number) => session(date, "A", [ex("Squat", "squat", [{ kg, reps }])]);
    const today = squat("2026-12-01", 100, 5);
    const history = [squat("2026-11-20", 100, 5), squat("2026-09-01", 105, 5), squat("2026-08-01", 110, 4), squat("2025-01-10", 115, 6)];
    const e = evaluateSession({ session: today, sessions: [today, ...history] }).exercises[0]!;
    const [last, six, twelve, all] = e.windows;
    expect(last!.heavierForReps).toBeUndefined();
    expect(six!.heavierForReps).toMatchObject({ kg: 105, reps: 5, date: "2026-09-01", kgDelta: 5 }); // 110 × 4 is not 5 reps
    expect(twelve!.heavierForReps).toMatchObject({ kg: 105 });
    expect(all!.heavierForReps).toMatchObject({ kg: 115, reps: 6, kgDelta: 15 });
    // Said once per distinct set: 6 months, then all time; 12 months repeats 6 months.
    expect(e.notes.filter((n) => n.startsWith("Heavier for 5 reps or more"))).toHaveLength(2);
  });

  it("never calls assistance heavier", () => {
    const a = (date: string, kg: number) => session(date, "A", [ex("Assisted pull-up", "assisted-pull-up", [{ kg, reps: 8 }])]);
    const today = a("2026-12-01", 20);
    const e = evaluateSession({ session: today, sessions: [today, a("2026-11-01", 30)] }).exercises[0]!;
    expect(e.windows.every((w) => w.heavierForReps === undefined)).toBe(true);
  });

  it("counts the PR log for a lift without a notch, as done, ignoring RIR", () => {
    const squat = session("2026-12-01", "A", [ex("Squat", "squat", [{ kg: 100, reps: 5 }], { rir: 2 })]);
    const e = evaluateSession({ session: squat, sessions: [squat], prLog: [{ date: "2014-05-01", lift: "squat", kg: 100, reps: 8 }] }).exercises[0]!;
    expect(e.windows[3]!.bestReps).toMatchObject({ reps: 8, source: "pr-log" });
    expect(e.windows[1]!.times).toBe(0);
    expect(e.notes.some((n) => n.includes("in reserve"))).toBe(true);
  });

  it("leaves myo and rest-pause mini-sets out", () => {
    const s = session("2026-12-01", "A", [ex("Y raise", "y", [{ kg: 20, reps: 22 }, { kg: 20, reps: 25, myo: true }])]);
    const e = evaluateSession({ session: s, sessions: [s] }).exercises[0]!;
    expect(e.bestReps).toBe(22);
    expect(e.outcome).toBe("first");
  });

  it("puts the session's recording against the typical one of the same title", () => {
    const rec = (date: string, mins: number, hr: number): SessionRecording => ({ id: date, startedAt: `${date}T14:00:00Z`, activityType: "strength", durationSeconds: mins * 60, averageHeartRate: hr });
    const history = [
      session("2026-11-24", "Full Body A", [incline("2", 28, 18)]),
      session("2026-11-17", "Full Body A", [incline("2", 28, 18)]),
    ];
    const recordings = { "2026-12-01": [rec("2026-12-01", 40, 120)], "2026-11-24": [rec("2026-11-24", 60, 135)], "2026-11-17": [rec("2026-11-17", 62, 133)] };
    const ev = evaluateSession({ session: today, sessions: [today, ...history], recordings });
    expect(ev.context.typical).toMatchObject({ durationSeconds: 3660, averageHeartRate: 134, sessions: 2 });
    expect(ev.context.durationRatio).toBeCloseTo(0.66, 2);
    expect(ev.diagnosis.key).toBe("rushed");
  });
});

describe("rate and diagnose", () => {
  const e = (outcome: ExerciseEvaluation["outcome"], score: number, weight = 1) => ({ outcome, score, weight } as ExerciseEvaluation);
  it("averages the per-lift outcomes and leaves first times out", () => {
    expect(rate([e("record", 2), e("up", 1), e("first", 0)])).toMatchObject({ key: "excellent", score: 1.5 });
    expect(rate([e("held", 0), e("down", -1), e("up", 1)])!.key).toBe("average");
    expect(rate([e("first", 0)])).toBeUndefined();
  });
  it("reads a drop against context", () => {
    const below = rate([e("down", -1), e("down", -2)]);
    const ctx = (over: Partial<Context>): Context => ({ blocks: [], ...over });
    expect(diagnose(below, ctx({ recovery: "below" })).key).toBe("off-day");
    expect(diagnose(below, ctx({ durationRatio: 1.25, heartRateDelta: 8 })).key).toBe("hard-work");
    expect(diagnose(rate([e("held", 0)]), ctx({ durationRatio: 0.7 })).key).toBe("efficient");
  });
});

describe("relative rating", () => {
  it("places a score among earlier sessions, ties counting half", () => {
    expect(percentileOf(1, [0, 0.5, 1, 2])).toBe(63);
  });
  it("bands against your own year once there are twenty sessions", () => {
    const prior = Array.from({ length: 20 }, (_, i) => i / 10); // 0 … 1.9: records every week
    expect(band(1.5, prior)).toMatchObject({ key: "good", label: "Good", percentile: 78, against: 20 });
    expect(band(0.2, prior)).toMatchObject({ key: "below", label: "Below average" });
    expect(band(1.95, prior).key).toBe("excellent");
    // Too few to compare with: the score's own scale.
    expect(band(1.5, prior.slice(0, 5))).toEqual({ key: "excellent", label: "Excellent" });
  });
  it("rates every session from one shared history", () => {
    const sessions = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, 1 + i * 7)).toISOString().slice(0, 10);
      return session(date, "A", [incline("2", 28, 10 + (i % 4))]);
    });
    const ratings = ratingsFor(sessions);
    expect(Object.keys(ratings)).toHaveLength(29); // the first has nothing before it
    const last = ratings[sessions[29]!.id]!;
    expect(last.against).toBeGreaterThanOrEqual(20);
    const direct = evaluateSession({ session: sessions[29]!, sessions }).rating!;
    expect(last.score).toBe(direct.score);
  });
});

describe("weighting", () => {
  const e = (outcome: ExerciseEvaluation["outcome"], score: number, weight = 1) => ({ outcome, score, weight } as ExerciseEvaluation);
  it("counts a main lift three times an accessory", () => {
    // Bench up, two accessories down: (3·1 − 1 − 1) / 5 = 0.2, not (1 − 1 − 1) / 3.
    expect(rate([e("up", 1, COMPOUND_WEIGHT), e("down", -1), e("down", -1)])!.score).toBe(0.2);
  });

  it("scores a main lift near its 12-month best as at least up, and puts it first", () => {
    const bench = (date: string, kg: number, reps: number) => ({ ...ex("Bench", "bench", [{ kg, reps }]), lift: { slug: "bench", family: "bench" as const, label: "Bench" } });
    const flyes = (date: string, reps: number) => ex("Rear delt flyes", "rear-delt-flyes", [{ kg: 10, reps }], { lift: { slug: "rear-delt-flyes", family: "other", label: "Rear delt flyes" } });
    const history = [
      session("2026-11-24", "A", [bench("", 100, 6), flyes("", 22)]),
      session("2026-09-01", "A", [bench("", 102.5, 5), flyes("", 20)]),
    ];
    // One rep fewer at 100 than last time, but within 3% of the year's best; flyes down 8 reps.
    const today = session("2026-12-01", "A", [bench("", 100, 5), flyes("", 14)]);
    const ev = evaluateSession({ session: today, sessions: [today, ...history] });
    const [b, f] = ev.exercises;
    expect(b!.nearBest).toBe(true);
    expect(b!.score).toBe(1);
    expect(b!.weight).toBe(COMPOUND_WEIGHT);
    expect(f!.score).toBe(-2);
    expect(ev.rating!.score).toBe(0.25); // (3·1 − 2) / 4
    expect(ev.standouts[0]).toMatchObject({ exercise: "Bench", tone: "good" });
    expect(b!.matchedBest).toBeUndefined();
  });

  it("calls a main lift that ties its 12-month best a match, not near it", () => {
    const bench = (kg: number, reps: number) => ({ ...ex("Bench", "bench", [{ kg, reps }]), lift: { slug: "bench", family: "bench" as const, label: "Bench" } });
    const history = [session("2026-11-24", "A", [bench(100, 5)]), session("2026-09-01", "A", [bench(100, 6)])];
    const today = session("2026-12-01", "A", [bench(100, 6)]);
    const [b] = evaluateSession({ session: today, sessions: [today, ...history] }).exercises;
    expect(b!.record).toBeUndefined();
    expect(b!.nearBest).toBe(true);
    expect(b!.matchedBest).toBe(true);
    expect(b!.notes[0]).toMatch(/^Matches your 12-month best/);
  });
});

describe("working weight", () => {
  it("is the top set's, not a heavier single before the work", () => {
    const bench = (date: string, sets: Array<{ kg: number; reps: number }>) => session(date, "A", [ex("Bench", "bench", sets)]);
    const today = bench("2026-12-03", [{ kg: 107.5, reps: 1 }, { kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }]);
    const e = evaluateSession({ session: today, sessions: [today, bench("2026-11-24", [{ kg: 102.5, reps: 5 }, { kg: 102.5, reps: 4 }, { kg: 102.5, reps: 4 }])] }).exercises[0]!;
    expect(e.workingKg).toBe(102.5);
    expect(e.totalReps).toBe(15);
    expect(e.windows[0]!.totalDelta).toBe(2);
    expect(e.notes.some((n) => n.startsWith("Also 107.5 kg × 1"))).toBe(true);
  });

  it("between two equally close weights, compares with the set nearer today's reps", () => {
    const bench = (date: string, sets: Array<{ kg: number; reps: number }>) => session(date, "A", [ex("Bench", "bench", sets)]);
    const today = bench("2026-12-03", [{ kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }]);
    const e = evaluateSession({ session: today, sessions: [today, bench("2026-11-24", [{ kg: 105, reps: 1 }, { kg: 100, reps: 6 }, { kg: 100, reps: 6 }])] }).exercises[0]!;
    expect(e.windows[0]!.nearest?.kg).toBe(100);
  });
});

describe("ratingDistribution", () => {
  const scores = new Map<string, { date: string; score: number }>();
  // 40 sessions in the year before, scores −1.95 … +1.95 in 0.1 steps; one older and one later that must not count.
  for (let i = 0; i < 40; i++) scores.set(`s${i}`, { date: `2026-${String(1 + (i % 11)).padStart(2, "0")}-${String(1 + i % 28).padStart(2, "0")}`, score: Math.round((-1.95 + i * 0.1) * 100) / 100 });
  scores.set("old", { date: "2025-01-01", score: 2 });
  scores.set("later", { date: "2026-12-20", score: -2 });

  it("is the previous year only, lowest first", () => {
    const d = ratingDistribution(scores, "2026-12-04")!;
    expect(d.sessions).toHaveLength(40);
    expect(d.sessions[0]!.score).toBe(-1.95);
    expect(d.sessions.map((s) => s.id)).not.toContain("old");
  });

  it("draws each earlier session inside the band it rates as", () => {
    const d = ratingDistribution(scores, "2026-12-04")!;
    expect(d.bands.map((b) => b.key)).toEqual(["poor", "below", "average", "good", "excellent"]);
    const prior = d.sessions.map((s) => s.score);
    for (const s of d.sessions) {
      const drawn = d.bands.find((b) => s.score >= b.from && s.score <= b.to)!;
      expect(drawn.key).toBe(band(s.score, prior).key);
    }
    expect(d.bands[0]!.from).toBe(-2);
    expect(d.bands[4]!.to).toBe(2);
  });

  it("is absent with too few sessions to rate against", () => {
    expect(ratingDistribution(new Map([["a", { date: "2026-11-01", score: 1 }]]), "2026-12-04")).toBeUndefined();
  });
});
