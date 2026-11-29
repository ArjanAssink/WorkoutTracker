import { describe, expect, it } from "vitest";
import { parseSetback, relevantTo, setbackKey } from "../src/domain/setbacks.js";
import { setbackRowKey } from "../src/storage/setbackRepository.js";

const episode = (extra: Record<string, unknown> = {}) => ({
  track: "shoulder", start: "2030-05-23", end: "2030-06-22", affectedFrom: "2030-05-20", clearOn: "2030-06-25",
  ongoing: false, side: "R", attributedTo: ["BJJ"], skipped: 1, stopped: 1, reduced: 2,
  sources: [
    { file: "Log.xlsx", cell: "'4x wk1-5'!H12", date: "2030-05-23", note: "tweaked rolling yesterday" },
    { file: "Log.xlsx", cell: "Sheet1!H19", date: "2030-06-22", note: "easing back in" },
  ],
  ...extra,
});

describe("parseSetback", () => {
  it("keeps every source with its cell and works out the days affected", () => {
    const s = parseSetback(episode());
    expect(typeof s).toBe("object");
    if (typeof s === "string") return;
    expect(s.affectedDays).toBe(36);
    expect(s.sources[0]).toEqual({ file: "Log.xlsx", cell: "'4x wk1-5'!H12", date: "2030-05-23", note: "tweaked rolling yesterday" });
    expect(setbackKey(s)).toBe("2030-05-23|shoulder");
  });
  it("leaves the duration out when the episode is still going or the log has a gap", () => {
    const s = parseSetback(episode({ clearOn: undefined, ongoing: true }));
    if (typeof s === "string") throw new Error(s);
    expect(s.affectedDays).toBeUndefined();
    expect(s.ongoing).toBe(true);
    const gap = parseSetback(episode({ clearOn: undefined, recoveryNote: "unknown: no session logged for 90 days after" }));
    if (typeof gap === "string") throw new Error(gap);
    expect(gap.recoveryNote).toMatch(/90 days/);
  });
  it("rejects what cannot be traced or dated", () => {
    expect(parseSetback(episode({ track: "toenail" }))).toMatch(/unknown track/);
    expect(parseSetback(episode({ start: "23/05/2030" }))).toMatch(/start/);
    expect(parseSetback(episode({ end: "2030-05-01" }))).toMatch(/before start/);
    expect(parseSetback(episode({ affectedFrom: "2030-05-30" }))).toMatch(/after start/);
    expect(parseSetback(episode({ clearOn: "2030-06-01" }))).toMatch(/clearOn/);
    expect(parseSetback(episode({ sources: [] }))).toMatch(/no sources/);
    expect(parseSetback(episode({ sources: [{ file: "Log.xlsx", note: "no cell" }] }))).toMatch(/source/);
  });
  it("drops unknown causes and sides rather than the episode", () => {
    const s = parseSetback(episode({ attributedTo: ["BJJ", "gremlins"], side: "both" }));
    if (typeof s === "string") throw new Error(s);
    expect(s.attributedTo).toEqual(["BJJ"]);
    expect(s.side).toBeUndefined();
  });
});

describe("relevantTo", () => {
  it("puts a shoulder on the pressing and pulling charts, not on squats", () => {
    expect(relevantTo("shoulder", "bench")).toBe(true);
    expect(relevantTo("shoulder", "pull")).toBe(true);
    expect(relevantTo("shoulder", "squat")).toBe(false);
  });
  it("puts knees on squats and deadlifts", () => {
    expect(relevantTo("knee", "squat")).toBe(true);
    expect(relevantTo("knee", "bench")).toBe(false);
  });
  it("puts an illness or a neck on every chart", () => {
    for (const f of ["squat", "bench", "deadlift", "press", "pull", "row"] as const) {
      expect(relevantTo("illness", f)).toBe(true);
      expect(relevantTo("neck", f)).toBe(true);
    }
  });
});

describe("setbackRowKey", () => {
  it("keeps characters Table Storage forbids in keys out of the RowKey", () => {
    expect(setbackRowKey({ start: "2030-01-19", track: "wrist/hand" })).toBe("2030-01-19|wrist+hand");
    expect(setbackRowKey({ start: "2030-01-19", track: "lower back" })).toBe("2030-01-19|lower back");
  });
});
