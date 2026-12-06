// Pattern sprint: the shapes the API returns and the pure helpers the modal uses (keyboard keys, pattern labels, the
// round summary, the weakest patterns). No React here, so it is tested on its own.

export type Prefs = { difficulties: string[]; patterns: string[]; size: number; seconds: number; ai: boolean };
export type Verdict = "correct" | "partial" | "wrong" | "skipped";
export type Source = "library" | "catalog" | "ai";
export type Pattern = { id: string; label: string; group: string; about?: string };

export type Rep = {
  key: string; slug: string; title: string; display_title?: string | null; difficulty: string; pattern: string;
  category?: string; accepted?: string[]; source: Source; url?: string; reason?: string; returning?: boolean;
  content_html?: string; signal?: string; tags?: string[];
};

// pattern, accepted and predicted are pattern ids.
export type Answer = {
  key: string; title: string; source: Source; pattern: string; accepted: string[]; predicted?: string; why?: string;
  verdict: Verdict; time?: number | null; url?: string; signal?: string | null; signal_pending?: boolean; approach?: string | null;
  key_ideas?: string[]; tags?: string[]; reason?: string; attempt_id?: string; note?: string | null;
  why_verdict?: string | null;
};

export type SetupPattern = Pattern & { home?: string; pool: Record<string, number>; answered: number; correct: number };
export type AiPattern = { ready: number; total: number; generating: boolean; error?: string };
export type Setup = {
  prefs: Prefs; sizes: number[]; seconds: number[]; difficulties: string[]; groups: string[]; patterns: SetupPattern[];
  catalog: { synced_at?: number | null; total: number; syncing: boolean; error?: string | null };
  ai: { available: boolean; block_size?: number; patterns: Record<string, AiPattern> };
  llm_enabled: boolean;
};

// The server's pattern set (sprint_patterns.py), for a round resumed before the settings have loaded.
export const PATTERNS: Pattern[] = [
  ["hash", "Hash map / counting", "Arrays and strings"], ["prefix", "Prefix sums", "Arrays and strings"],
  ["two_pointers", "Two pointers", "Arrays and strings"], ["sliding_window", "Sliding window", "Arrays and strings"],
  ["binary_search", "Binary search", "Search"], ["bs_answer", "Binary search on the answer", "Search"],
  ["stack", "Stack", "Stacks and heaps"], ["mono_stack", "Monotonic stack", "Stacks and heaps"], ["heap", "Heap / top-k", "Stacks and heaps"],
  ["intervals", "Intervals", "Ordering"], ["greedy", "Greedy", "Ordering"],
  ["tree", "Tree recursion", "Trees and graphs"], ["bfs", "BFS", "Trees and graphs"], ["graph", "Graph traversal", "Trees and graphs"],
  ["union_find", "Union-find", "Trees and graphs"], ["topo", "Topological sort", "Trees and graphs"],
  ["shortest_path", "Shortest path (weighted)", "Trees and graphs"],
  ["backtracking", "Backtracking", "Search spaces"], ["dp1", "1-D DP", "Search spaces"], ["dp2", "2-D / grid / string DP", "Search spaces"],
  ["trie", "Trie", "Specialised"], ["linked_list", "Linked-list pointers", "Specialised"], ["bits", "Bit manipulation", "Specialised"],
  ["math", "Math", "Specialised"],
].map(([id, label, group]) => ({ id, label, group }));

const LABELS: Record<string, string> = Object.fromEntries(PATTERNS.map((p) => [p.id, p.label]));
export const labelOf = (id?: string | null, patterns: Pattern[] = PATTERNS) =>
  (id && (patterns.find((p) => p.id === id)?.label || LABELS[id])) || id || "";

// Patterns in their groups, in order.
export function grouped<T extends Pattern>(patterns: T[]) {
  const out: { group: string; items: { pattern: T; index: number }[] }[] = [];
  patterns.forEach((pattern, index) => {
    let g = out.find((x) => x.group === pattern.group);
    if (!g) out.push((g = { group: pattern.group, items: [] }));
    g.items.push({ pattern, index });
  });
  return out;
}

// 1-9 then a-o: one key per pattern, shown on its button.
export const KEYS = "123456789abcdefghijklmno";
export const keyFor = (i: number) => KEYS[i] ?? "";
export const indexForKey = (k: string) => (k.length === 1 ? KEYS.indexOf(k.toLowerCase()) : -1);

export const VERDICT_WORD: Record<Verdict, string> = { correct: "Correct", partial: "Partly right", wrong: "Not quite", skipped: "Skipped" };
export const isMiss = (v: Verdict) => v !== "correct";

export function chosen(prefs: Prefs, all: string[]) {
  return prefs.patterns.length ? prefs.patterns : all;
}

// Problems that would be drawn from with these settings.
export function poolSize(patterns: SetupPattern[], prefs: Prefs) {
  const ids = new Set(chosen(prefs, patterns.map((p) => p.id)));
  return patterns.filter((p) => ids.has(p.id)).reduce((n, p) => n + prefs.difficulties.reduce((m, d) => m + (p.pool[d] || 0), 0), 0);
}

// Smoothed miss rate, as the server weights patterns: unseen sits at a half.
const missRate = (p: SetupPattern) => (p.answered - p.correct + 1) / (p.answered + 2);

export function weakest(patterns: SetupPattern[], n = 5) {
  return [...patterns].filter((p) => Object.values(p.pool).some(Boolean))
    .sort((a, b) => missRate(b) - missRate(a) || b.answered - a.answered).slice(0, n).map((p) => p.id);
}

export function aiReady(ai: Setup["ai"], ids: string[]) {
  const rows = ids.map((c) => ai.patterns[c]).filter(Boolean);
  return {
    ready: rows.reduce((n, r) => n + r.ready, 0),
    patternsReady: rows.filter((r) => r.ready > 0).length,
    writing: ids.filter((c) => ai.patterns[c]?.generating),
    errors: ids.filter((c) => ai.patterns[c]?.error),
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
  const byPattern: Record<string, { pattern: string; total: number; correct: number }> = {};
  for (const a of answers) {
    counts[a.verdict]++;
    const row = (byPattern[a.pattern] ||= { pattern: a.pattern, total: 0, correct: 0 });
    row.total++;
    if (a.verdict === "correct") row.correct++;
  }
  const n = answers.length;
  const score = n ? (counts.correct + counts.partial / 2) / n : 0;
  const times = answers.filter((a) => a.verdict !== "skipped" && a.time != null).map((a) => a.time as number);
  const patterns = Object.values(byPattern).sort((a, b) => (a.correct / a.total) - (b.correct / b.total) || b.total - a.total || a.pattern.localeCompare(b.pattern));
  return { counts, n, score, medianTime: median(times), patterns, misses: answers.filter((a) => isMiss(a.verdict)) };
}
