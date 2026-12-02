// Pattern sprint: the shapes the API returns and the pure helpers the modal uses (keyboard keys, the round summary,
// the weakest categories). No React here, so it is tested on its own.

export type Prefs = { difficulties: string[]; categories: string[]; size: number; seconds: number; ai: boolean };
export type Verdict = "correct" | "partial" | "wrong" | "skipped";
export type Source = "library" | "catalog" | "ai";

export type Rep = {
  key: string; slug: string; title: string; display_title?: string | null; difficulty: string; category: string;
  accepted?: string[]; source: Source; url?: string; reason?: string; returning?: boolean; content_html?: string;
  signal?: string; tags?: string[];
};

export type Answer = {
  key: string; title: string; source: Source; category: string; accepted: string[]; predicted?: string; why?: string;
  verdict: Verdict; time?: number | null; url?: string; signal?: string | null; approach?: string | null;
  key_ideas?: string[]; tags?: string[]; reason?: string; attempt_id?: string; note?: string | null;
  why_verdict?: string | null;
};

export type SetupCategory = { name: string; pool: Record<string, number>; answered: number; correct: number };
export type AiCategory = { ready: number; total: number; generating: boolean; error?: string };
export type Setup = {
  prefs: Prefs; sizes: number[]; seconds: number[]; difficulties: string[]; categories: SetupCategory[];
  catalog: { synced_at?: number | null; total: number; syncing: boolean; error?: string | null };
  ai: { available: boolean; block_size?: number; categories: Record<string, AiCategory> };
  llm_enabled: boolean;
};

// 1-9 then a-i: one key per category, shown on its button.
export const KEYS = "123456789abcdefghi";
export const keyFor = (i: number) => KEYS[i] ?? "";
export const indexForKey = (k: string) => (k.length === 1 ? KEYS.indexOf(k.toLowerCase()) : -1);

export const VERDICT_WORD: Record<Verdict, string> = { correct: "Correct", partial: "Partly right", wrong: "Not quite", skipped: "Skipped" };
export const isMiss = (v: Verdict) => v !== "correct";

export function chosen(prefs: Prefs, all: string[]) {
  return prefs.categories.length ? prefs.categories : all;
}

// Problems that would be drawn from with these settings.
export function poolSize(categories: SetupCategory[], prefs: Prefs) {
  const cats = new Set(chosen(prefs, categories.map((c) => c.name)));
  return categories.filter((c) => cats.has(c.name)).reduce((n, c) => n + prefs.difficulties.reduce((m, d) => m + (c.pool[d] || 0), 0), 0);
}

// Smoothed miss rate, as the server weights categories: unseen sits at a half.
const missRate = (c: SetupCategory) => (c.answered - c.correct + 1) / (c.answered + 2);

export function weakest(categories: SetupCategory[], n = 5) {
  return [...categories].filter((c) => Object.values(c.pool).some(Boolean))
    .sort((a, b) => missRate(b) - missRate(a) || b.answered - a.answered).slice(0, n).map((c) => c.name);
}

export function aiReady(ai: Setup["ai"], cats: string[]) {
  const rows = cats.map((c) => ai.categories[c]).filter(Boolean);
  return {
    ready: rows.reduce((n, r) => n + r.ready, 0),
    categoriesReady: rows.filter((r) => r.ready > 0).length,
    writing: cats.filter((c) => ai.categories[c]?.generating),
    errors: cats.filter((c) => ai.categories[c]?.error),
  };
}

export function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export function summarise(answers: Answer[]) {
  const counts: Record<Verdict, number> = { correct: 0, partial: 0, wrong: 0, skipped: 0 };
  const byCat: Record<string, { category: string; total: number; correct: number }> = {};
  for (const a of answers) {
    counts[a.verdict]++;
    const row = (byCat[a.category] ||= { category: a.category, total: 0, correct: 0 });
    row.total++;
    if (a.verdict === "correct") row.correct++;
  }
  const n = answers.length;
  const score = n ? (counts.correct + counts.partial / 2) / n : 0;
  const times = answers.filter((a) => a.verdict !== "skipped" && a.time != null).map((a) => a.time as number);
  const categories = Object.values(byCat).sort((a, b) => (a.correct / a.total) - (b.correct / b.total) || b.total - a.total || a.category.localeCompare(b.category));
  return { counts, n, score, medianTime: median(times), categories, misses: answers.filter((a) => isMiss(a.verdict)) };
}
