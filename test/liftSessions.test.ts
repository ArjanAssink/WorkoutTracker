import { describe, expect, it } from "vitest";
import {
  applyStrengthPoints, bestSet, buildSessions, filterSessions, sessionIndex, localDay, parseRowNotes, parseSessionFilter, recordingsByDay, restoreExcelTime, splitSessionLabel, type SetRow,
} from "../src/domain/liftSessions.js";

const row = (over: Partial<SetRow>): SetRow => ({
  date: "2026-11-28", program: "Program X", session: "Session C", exercise: "Snatch grip RDL",
  lift: "sg-rdl", family: "deadlift", label: "Snatch-grip RDL", sets: JSON.stringify([{ kg: 120, reps: 5 }, { kg: 120, reps: 3 }]),
  source: "block-log", sourceFile: "Program X.xlsx",
  sourceCells: "Sheet1!W643 exercise · Sheet1!X643 weight · Sheet1!AC643 result · Sheet1!AD638 date", ...over,
});

describe("splitSessionLabel", () => {
  it("takes the week off an SBS label", () => {
    expect(splitSessionLabel("Week 3 · Day 2")).toEqual({ title: "Day 2", week: 3 });
    expect(splitSessionLabel("Week 6 · extra 1")).toEqual({ title: "Extra", week: 6 });
  });
  it("leaves a named session alone", () => {
    expect(splitSessionLabel("Full Body A")).toEqual({ title: "Full Body A" });
  });
});

describe("notes", () => {
  it("turns an Excel time fraction back into what was typed", () => {
    expect(restoreExcelTime("1.0208333333333333 seat 4")).toBe("24:30 seat 4");
    expect(restoreExcelTime("0.7083333333333334")).toBe("17:00");
    expect(restoreExcelTime("1.25")).toBe("30:00");
    expect(restoreExcelTime("0.21875 neck work")).toBe("5:15 neck work");
    expect(restoreExcelTime("1.2345 plates")).toBe("1.2345 plates");
    expect(restoreExcelTime("Neutral grip")).toBe("Neutral grip");
  });
  it("splits the importers' prefixed parts", () => {
    expect(parseRowNotes("instead of: Skull crushers | session: short day | written: 12,6,4 | goal: 3 MYO | felt fine")).toEqual({
      replaced: "Skull crushers", session: ["short day"], written: "12,6,4", goal: "3 MYO", notes: ["felt fine"],
    });
  });
});

describe("buildSessions", () => {
  const rows = [
    row({}),
    row({ exercise: "Overhead press", lift: "ohp", family: "press", label: "Overhead press", sets: JSON.stringify([{ reps: 6 }, { reps: 6 }]),
      sourceCells: "Sheet1!W646 exercise · Sheet1!AD638 date", notes: "session: short on sleep" }),
    row({ exercise: "Front squat", lift: "front-squat", family: "squat", label: "Front squat", sets: JSON.stringify([{ kg: 100, reps: 5 }, { kg: 100, reps: 5, assumed: true }]),
      sourceCells: "Sheet1!W641 exercise · Sheet1!AD638 date", notes: "session: short on sleep" }),
    row({ date: "2026-11-21" }),
    row({ date: "2025-08-12", session: "Full Body A" }),
  ];
  const sessions = buildSessions(rows);

  it("groups rows by date, program and session, newest first", () => {
    expect(sessions.map((s) => s.id)).toEqual(["2026-11-28", "2026-11-21", "2025-08-12"]);
    expect(sessions[0]!.title).toBe("Session C");
  });

  it("orders exercises as they sat in the sheet", () => {
    expect(sessions[0]!.exercises.map((e) => e.lift.slug)).toEqual(["front-squat", "sg-rdl", "ohp"]);
  });

  it("counts written sets only, and volume from numeric loads", () => {
    const s = sessions[0]!;
    expect(s.totals).toEqual({ exercises: 3, sets: 5, reps: 25, volumeKg: 100 * 5 + 120 * 8 });
    expect(s.exercises[0]!.top).toMatchObject({ kg: 100, reps: 5, estimator: "wendler" });
    expect(s.exercises[2]!.top).toBeUndefined();
  });

  it("keeps a session note once", () => {
    expect(sessions[0]!.notes).toEqual(["short on sleep"]);
  });

  it("counts weeks from the program's first session when the sheet names none", () => {
    expect(sessions[2]!.week).toBe(1);
    expect(sessions[0]!).toMatchObject({ weekDerived: true });
    expect(sessions[0]!.week).toBeGreaterThan(sessions[1]!.week!);
  });

  it("disambiguates two sessions on one day", () => {
    const two = buildSessions([row({}), row({ session: "Upper extra" })]);
    expect(two.map((s) => s.id).sort()).toEqual(["2026-11-28~session-c", "2026-11-28~upper-extra"]);
  });

  it("filters by range, program, title and lift", () => {
    expect(filterSessions(sessions, { from: "2026-01-01" })).toHaveLength(2);
    expect(filterSessions(sessions, { title: "Full Body A" }).map((s) => s.date)).toEqual(["2025-08-12"]);
    expect(filterSessions(sessions, { lift: "ohp" }).map((s) => s.date)).toEqual(["2026-11-28"]);
    expect(filterSessions(sessions, { program: "Other" })).toHaveLength(0);
  });

  it("indexes sessions for linking", () => {
    expect(sessionIndex(sessions)[0]).toEqual({ id: "2026-11-28", date: "2026-11-28", program: "Program X", title: "Session C" });
  });

  it("drops malformed query filters rather than failing", () => {
    expect(parseSessionFilter(new URLSearchParams("from=yesterday&to=2026-12-01&title=%20Day%201%20"))).toEqual({ to: "2026-12-01", title: "Day 1" });
  });
});

describe("recordings", () => {
  it("joins strength workouts by local day", () => {
    // 23:30 UTC on the 27th is the 28th in Amsterdam.
    expect(localDay("2026-11-27T23:30:00Z", "Europe/Amsterdam")).toBe("2026-11-28");
    const map = recordingsByDay([
      { id: "a", startedAt: "2026-11-27T23:30:00Z", activityType: "strength", durationSeconds: 3000 },
      { id: "b", startedAt: "2026-11-28T10:00:00Z", activityType: "running", durationSeconds: 1800 },
      { id: "c", startedAt: "2026-11-28T12:00:00Z", activityType: "functionalstrength", durationSeconds: 3600 },
    ], "Europe/Amsterdam");
    expect(map.get("2026-11-28")!.map((w) => w.id)).toEqual(["c", "a"]);
  });
});

describe("top set", () => {
  it("is the set with the highest estimated 1RM, not the heaviest", () => {
    // A heavier single before the working sets: 60 × 5 implies more than 63 × 1.
    const top = bestSet([{ kg: 63, reps: 1 }, { kg: 60, reps: 5 }, { kg: 60, reps: 5 }, { kg: 60, reps: 5 }], undefined)!;
    expect(top).toMatchObject({ kg: 60, reps: 5 });
    expect(top.e1rm!).toBeGreaterThan(63);
  });
  it("counts reps in reserve, and skips prescribed, rest-pause and myo sets", () => {
    expect(bestSet([{ kg: 50, reps: 5 }, { kg: 70, reps: 5, assumed: true }, { kg: 50, reps: 9, restPause: true }], 2)).toMatchObject({ kg: 50, reps: 5 });
  });
  it("falls back to the most reps for bodyweight sets", () => {
    expect(bestSet([{ kg: "bw", reps: 8 }, { kg: "bw", reps: 10 }], undefined)).toEqual({ kg: "bw", reps: 10 });
  });
  it("takes the Strength page's estimate where it charts the lift", () => {
    const [s] = buildSessions([row({ sets: JSON.stringify([{ kg: 125, reps: 1 }, { kg: 120, reps: 5 }]) })]);
    applyStrengthPoints([s!], [{ lift: { slug: "sg-rdl" }, points: [{ date: "2026-11-28", kg: 120, reps: 5, e1rm: 129.4, estimator: "personal", source: "block-log" }] }]);
    expect(s!.exercises[0]!.top).toEqual({ kg: 120, reps: 5, e1rm: 129.4, estimator: "personal" });
  });
});
