import { describe, expect, it } from "vitest";
import type { LiftSession, SessionExercise, SessionRecording } from "../src/domain/liftSessions.js";
import { diagnose, evaluateSession, expectedReps, parseElapsed, rate, sessionBlocks, type Context, type ExerciseEvaluation } from "../src/domain/sessionEvaluation.js";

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

  it("does not call a rep record when a heavier set had as many reps", () => {
    const history = [session("2026-11-10", "A", [incline("2", 28, 14), incline("2", 30, 16)])];
    const e = evaluateSession({ session: today, sessions: [today, ...history] }).exercises[0]!;
    expect(e.record).toBeUndefined();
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
  const e = (outcome: ExerciseEvaluation["outcome"], score: number) => ({ outcome, score } as ExerciseEvaluation);
  it("averages the per-lift outcomes and leaves first times out", () => {
    expect(rate([e("record", 2), e("up", 1), e("first", 0)])).toMatchObject({ key: "excellent", score: 1.5 });
    expect(rate([e("held", 0), e("down", -1), e("up", 1)])!.key).toBe("on-par");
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
