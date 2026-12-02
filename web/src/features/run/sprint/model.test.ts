import { describe, expect, it } from "vitest";
import { aiReady, indexForKey, keyFor, poolSize, summarise, weakest, type Answer, type SetupCategory } from "./model";

const cat = (name: string, answered = 0, correct = 0, pool = { Easy: 2, Medium: 3, Hard: 1 }): SetupCategory => ({ name, answered, correct, pool });
const ans = (key: string, category: string, verdict: Answer["verdict"], time = 10): Answer =>
  ({ key, title: key, source: "library", category, accepted: [category], verdict, time });

describe("sprint model", () => {
  it("maps 18 categories to 1-9 then a-i", () => {
    expect([keyFor(0), keyFor(8), keyFor(9), keyFor(17)]).toEqual(["1", "9", "a", "i"]);
    expect([indexForKey("1"), indexForKey("A"), indexForKey("i"), indexForKey("z"), indexForKey("Enter")]).toEqual([0, 9, 17, -1, -1]);
  });

  it("counts the pool for the chosen categories and difficulties", () => {
    const cats = [cat("Trees"), cat("Graphs")];
    expect(poolSize(cats, { difficulties: ["Easy", "Hard"], categories: [], size: 10, seconds: 60, ai: false })).toBe(6);
    expect(poolSize(cats, { difficulties: ["Medium"], categories: ["Trees"], size: 10, seconds: 60, ai: false })).toBe(3);
  });

  it("picks the most-missed categories first, unseen ones in the middle, empty pools never", () => {
    const cats = [cat("Strong", 10, 10), cat("Weak", 6, 1), cat("New"), cat("Empty", 5, 0, { Easy: 0, Medium: 0, Hard: 0 })];
    expect(weakest(cats, 3)).toEqual(["Weak", "New", "Strong"]);
  });

  it("summarises a round: score with half credit, median time, weakest category first, misses", () => {
    const s = summarise([ans("a", "Trees", "correct", 8), ans("b", "Trees", "partial", 20), ans("c", "Graphs", "wrong", 30), ans("d", "Graphs", "skipped", 2)]);
    expect(s.counts).toEqual({ correct: 1, partial: 1, wrong: 1, skipped: 1 });
    expect(s.score).toBeCloseTo(0.375);
    expect(s.medianTime).toBe(20);
    expect(s.categories.map((c) => c.category)).toEqual(["Graphs", "Trees"]);
    expect(s.misses.map((m) => m.key)).toEqual(["b", "c", "d"]);
  });

  it("reports AI readiness for the chosen categories", () => {
    const ai = { available: true, categories: { Trees: { ready: 3, total: 5, generating: false }, Graphs: { ready: 0, total: 0, generating: true, error: "x" } } };
    expect(aiReady(ai, ["Trees", "Graphs"])).toEqual({ ready: 3, categoriesReady: 1, writing: ["Graphs"], errors: ["Graphs"] });
  });
});
