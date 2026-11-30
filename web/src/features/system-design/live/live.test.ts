import { describe, expect, it } from "vitest";
import { bounds, cropFor, fitScale, hits, inkHash, simplify, type Stroke } from "./ink";
import { DRAWING_MS, MIN_GAP_MS, QUIET_MS, shouldCheckIn, type TurnClock } from "./turns";

const line = (x0: number, y0: number, x1: number, y1: number, n = 10): number[] =>
  Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, 50]).flat();

describe("ink", () => {
  it("simplifies a straight line to its ends and keeps a corner", () => {
    expect(simplify(line(0, 0, 100, 0))).toEqual([0, 0, 50, 100, 0, 50]);
    const corner = [...line(0, 0, 50, 0, 5), ...line(50, 0, 50, 50, 5).slice(3)];
    expect(simplify(corner)).toEqual([0, 0, 50, 50, 0, 50, 50, 50, 50]);
  });

  it("the eraser hits a stroke near any segment, not only its points", () => {
    const s: Stroke = { c: "ink", w: 2, p: [0, 0, 50, 100, 0, 50] };
    expect(hits(s, 50, 4, 4)).toBe(true);
    expect(hits(s, 50, 20, 4)).toBe(false);
    expect(hits({ c: "ink", w: 2, p: [10, 10, 50] }, 12, 10, 3)).toBe(true);
  });

  it("the hash changes with the ink and is empty without it", () => {
    const a: Stroke[] = [{ c: "ink", w: 3, p: [1, 2, 50, 3, 4, 50] }];
    expect(inkHash([])).toBe("");
    expect(inkHash(a)).toBe(inkHash(structuredClone(a)));
    expect(inkHash(a)).not.toBe(inkHash([{ ...a[0], p: [1, 2, 50, 3, 5, 50] }]));
  });

  it("crops to the ink plus the components it touches", () => {
    const ink: Stroke[] = [{ c: "ink", w: 3, p: [100, 100, 50, 200, 150, 50] }];
    expect(bounds(ink)).toEqual({ x: 100, y: 100, w: 100, h: 50 });
    const crop = cropFor(ink, [{ x: 180, y: 140, w: 136, h: 62, label: "Cache" }, { x: 900, y: 600, w: 136, h: 62, label: "DB" }], 10)!;
    expect(crop).toEqual({ x: 90, y: 90, w: 236, h: 122 });
    expect(cropFor([], [])).toBeNull();
    expect(fitScale({ x: 0, y: 0, w: 2048, h: 100 })).toBe(0.5);
    expect(fitScale({ x: 0, y: 0, w: 100, h: 50 })).toBe(1.5);
  });
});

describe("turn-taking", () => {
  const base: TurnClock = { now: 100_000, speaking: false, busy: false, lastSpeech: 0, lastWords: 0, lastBoard: 0, lastCheck: 50_000 };

  it("checks in after your words land and you pause", () => {
    const c = { ...base, lastWords: 99_000, lastSpeech: 100_000 - QUIET_MS };
    expect(shouldCheckIn(c)).toBe(true);
    expect(shouldCheckIn({ ...c, lastSpeech: 99_500 })).toBe(false);           // not a pause yet
    expect(shouldCheckIn({ ...c, speaking: true })).toBe(false);
    expect(shouldCheckIn({ ...c, busy: true })).toBe(false);
    expect(shouldCheckIn({ ...c, lastCheck: 100_000 - MIN_GAP_MS + 1, lastWords: 99_999 })).toBe(false);
  });

  it("looks at a board drawn in silence only after a long while", () => {
    const c = { ...base, lastBoard: 90_000, lastCheck: 0, now: DRAWING_MS };
    expect(shouldCheckIn(c)).toBe(true);
    expect(shouldCheckIn({ ...c, now: DRAWING_MS - 1 })).toBe(false);
    expect(shouldCheckIn({ ...c, lastSpeech: DRAWING_MS - 5_000 })).toBe(false);   // you are talking it through
    expect(shouldCheckIn({ ...base })).toBe(false);                                // nothing new
  });
});
