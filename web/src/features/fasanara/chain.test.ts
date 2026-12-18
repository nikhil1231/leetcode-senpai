import { describe, expect, it } from "vitest";
import { breaksSortedByTid, classify, gaps, opening, positionAt, replay, startOf, type LabFill } from "./chain";
import { LAB_FILLS } from "./data/lab";

const without = (...ids: string[]) => LAB_FILLS.filter((f) => !ids.includes(f.id));
const fill = (id: string, ms: number, before: number | null, size: number, tid = 0): LabFill => ({ id, tid, ms, before, size });

describe("startOf", () => {
  it("finds the start whatever order a millisecond's fills come in", () => {
    expect(startOf([fill("b", 1, 2.5, 0.3), fill("c", 1, 2.8, 0.2), fill("a", 1, 2, 0.5)])).toBe(2);
  });
  it("has no start when a fill is missing from the middle", () => {
    expect(startOf([fill("a", 1, 2, 0.5), fill("c", 1, 2.8, 0.2)])).toBeNull();
  });
  it("has no start for a cycle that is not joined to the chain", () => {
    expect(startOf([fill("a", 1, 0, 1), fill("x", 1, 5, 1), fill("y", 1, 6, -1)])).toBeNull();
  });
  it("has no start when a fill lacks positionBefore", () => {
    expect(startOf([fill("a", 1, null, 1)])).toBeNull();
  });
});

describe("the lab's history", () => {
  it("chains cleanly with every fill present", () => {
    expect(gaps(LAB_FILLS)).toEqual([]);
    expect(opening(LAB_FILLS)).toEqual({ anchoredAt: 100, size: 2 });
    expect(replay(LAB_FILLS, opening(LAB_FILLS)).map((p) => +p.size.toFixed(4))).toEqual([3, 1.8, 0, -0.5, -0.3]);
  });
  it("records a lost fill between milliseconds as one gap of its size, and later positions are incomplete", () => {
    const fills = without("d");
    expect(gaps(fills)).toEqual([{ after: 100, before: 310, expected: 3, reported: 1.8 }]);
    expect(positionAt(fills, 450).status).toBe("INCOMPLETE");
    expect(positionAt(fills, 150).status).toBe("INCOMPLETE");   // the lost fill could be anywhere after 100
    expect(positionAt(fills, 100).status).toBe("RECONSTRUCTED");
  });
  it("catches a fill lost from inside a shared millisecond at the next boundary", () => {
    const g = gaps(without("f"));
    expect(g).toHaveLength(1);
    expect(g[0].after).toBe(205);
    expect(g[0].before).toBe(420);
    expect(+(g[0].expected - g[0].reported).toFixed(4)).toBe(0.6);
  });
  it("cannot see a fill lost from the first millisecond, the window's blind spot", () => {
    expect(gaps(without("a"))).toEqual([]);
  });
  it("moves the opening past an ambiguous first millisecond and leaves the time before it unknown", () => {
    const fills = without("b");
    expect(opening(fills)).toEqual({ anchoredAt: 205, size: 3 });
    expect(positionAt(fills, 150)).toMatchObject({ status: "UNKNOWN", reason: "NO_START_POSITION" });
  });
  it("calls a time before any fill held unknown, before the fill window", () => {
    expect(positionAt(LAB_FILLS, 50)).toMatchObject({ status: "UNKNOWN", reason: "BEFORE_FILL_WINDOW" });
    expect(positionAt(LAB_FILLS, 320)).toMatchObject({ status: "FLAT", size: 0 });
  });
  it("shows why sorting by tid was wrong: false breaks in perfectly good data", () => {
    expect(breaksSortedByTid(LAB_FILLS)).toBeGreaterThan(0);
  });
});

describe("classify", () => {
  it("is a match at zero, a break at or before the watermark and pending after it", () => {
    expect(classify(0, 10, null)).toBe("MATCH");
    expect(classify(0.5, 10, 10)).toBe("BREAK");
    expect(classify(0.5, 11, 10)).toBe("PENDING");
    expect(classify(0.5, 11, null)).toBe("PENDING");
    expect(classify(null, 11, 20)).toBe("UNKNOWN");
  });
});
