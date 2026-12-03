import { describe, expect, it } from "vitest";
import { aiReady, grouped, indexForKey, keyFor, labelOf, PATTERNS, poolSize, summarise, weakest, type Answer, type SetupPattern } from "./model";

const pat = (id: string, answered = 0, correct = 0, pool = { Easy: 2, Medium: 3, Hard: 1 }): SetupPattern =>
  ({ id, label: id, group: "g", answered, correct, pool });
const ans = (key: string, pattern: string, verdict: Answer["verdict"], time = 10): Answer =>
  ({ key, title: key, source: "library", pattern, accepted: [pattern], verdict, time });
const prefs = { difficulties: ["Easy", "Hard"], patterns: [] as string[], size: 10, seconds: 60, ai: false };

describe("sprint model", () => {
  it("maps 24 patterns to 1-9 then a-o", () => {
    expect(PATTERNS).toHaveLength(24);
    expect([keyFor(0), keyFor(8), keyFor(9), keyFor(23), keyFor(24)]).toEqual(["1", "9", "a", "o", ""]);
    expect([indexForKey("1"), indexForKey("A"), indexForKey("o"), indexForKey("z"), indexForKey("Enter")]).toEqual([0, 9, 23, -1, -1]);
  });

  it("groups patterns in order, keeping each one's key index", () => {
    const g = grouped(PATTERNS);
    expect(g.map((x) => x.group)).toEqual(["Arrays and strings", "Search", "Stacks and heaps", "Ordering", "Trees and graphs", "Search spaces", "Specialised"]);
    expect(g.flatMap((x) => x.items.map((i) => i.index))).toEqual(PATTERNS.map((_, i) => i));
  });

  it("labels pattern ids, preferring the server's list", () => {
    expect(labelOf("mono_stack")).toBe("Monotonic stack");
    expect(labelOf("tree", [{ id: "tree", label: "Trees!", group: "g" }])).toBe("Trees!");
    expect(labelOf("unknown")).toBe("unknown");
    expect(labelOf(undefined)).toBe("");
  });

  it("counts the pool for the chosen patterns and difficulties", () => {
    const ps = [pat("tree"), pat("graph")];
    expect(poolSize(ps, prefs)).toBe(6);
    expect(poolSize(ps, { ...prefs, difficulties: ["Medium"], patterns: ["tree"] })).toBe(3);
  });

  it("picks the most-missed patterns first, unseen ones in the middle, empty pools never", () => {
    const ps = [pat("strong", 10, 10), pat("weak", 6, 1), pat("new"), pat("empty", 5, 0, { Easy: 0, Medium: 0, Hard: 0 })];
    expect(weakest(ps, 3)).toEqual(["weak", "new", "strong"]);
  });

  it("summarises a round: score with half credit, median time, weakest pattern first, misses", () => {
    const s = summarise([ans("a", "tree", "correct", 8), ans("b", "tree", "partial", 20), ans("c", "graph", "wrong", 30), ans("d", "graph", "skipped", 2)]);
    expect(s.counts).toEqual({ correct: 1, partial: 1, wrong: 1, skipped: 1 });
    expect(s.score).toBeCloseTo(0.375);
    expect(s.medianTime).toBe(20);
    expect(s.patterns.map((c) => c.pattern)).toEqual(["graph", "tree"]);
    expect(s.misses.map((m) => m.key)).toEqual(["b", "c", "d"]);
  });

  it("reports AI readiness for the chosen patterns", () => {
    const ai = { available: true, patterns: { tree: { ready: 3, total: 5, generating: false }, graph: { ready: 0, total: 0, generating: true, error: "x" } } };
    expect(aiReady(ai, ["tree", "graph"])).toEqual({ ready: 3, patternsReady: 1, writing: ["graph"], errors: ["graph"] });
  });
});
