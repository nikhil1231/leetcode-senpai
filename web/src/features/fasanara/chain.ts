// The take-home's reconstruction rules in miniature, for the Algorithms lab: a TypeScript copy of MillisecondChain,
// PositionBeforeChainDetector, the opening rule in ReconstructingFillIngest, RunningSumPositionCalculator and
// WatermarkDriftClassifier. Pure functions over plain data.

export interface LabFill { id: string; tid: number; ms: number; size: number; before: number | null }
export interface Gap { after: number; before: number; expected: number; reported: number }
export interface Opening { anchoredAt: number; size: number }
export interface Point { ms: number; size: number }
export type Status = "RECONSTRUCTED" | "FLAT" | "INCOMPLETE" | "UNKNOWN";
export type UnknownReason = "NO_FILLS_IN_WINDOW" | "BEFORE_FILL_WINDOW" | "NO_START_POSITION";
export interface PositionAt { status: Status; size: number | null; reason: UnknownReason | null; gapsBefore: Gap[] }
export type DriftStatus = "MATCH" | "PENDING" | "BREAK" | "UNKNOWN";

// Sizes have at most 5 decimals (the connector rounds startPosition to 5 dp), so positions compare on a fixed grid.
const key = (n: number) => Math.round(n * 1e6);
const round = (n: number) => key(n) / 1e6 + 0;
export const same = (a: number, b: number) => key(a) === key(b);
const after = (f: LabFill) => round((f.before as number) + f.size);

export function byMillisecond(fills: LabFill[]): LabFill[][] {
  const groups = new Map<number, LabFill[]>();
  for (const f of fills) groups.set(f.ms, [...(groups.get(f.ms) ?? []), f]);
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, g]) => g);
}

export const isUncheckable = (group: LabFill[]) => group.some((f) => f.before === null);
export const totalSize = (fills: LabFill[]) => round(fills.reduce((s, f) => s + f.size, 0));

function isOneChain(group: LabFill[]): boolean {
  const links = new Map<number, number>();
  const root = (p: number): number => { const next = links.get(p) ?? p; return next === p ? p : root(next); };
  for (const f of group) links.set(root(key(f.before as number)), root(key(after(f))));
  return new Set(group.map((f) => root(key(f.before as number)))).size === 1;
}

/** Where one millisecond's fills begin: the one start no other fill ends on, provided they join into one chain. */
export function startOf(group: LabFill[]): number | null {
  if (isUncheckable(group)) return null;
  if (group.length === 1) return group[0].before;
  const ends = new Map<number, number>();
  for (const f of group) ends.set(key(after(f)), (ends.get(key(after(f))) ?? 0) + 1);
  const unmatched: number[] = [];
  for (const f of group) {
    const k = key(f.before as number);
    if ((ends.get(k) ?? 0) > 0) ends.set(k, (ends.get(k) as number) - 1);
    else unmatched.push(f.before as number);
  }
  return unmatched.length === 1 && isOneChain(group) ? unmatched[0] : null;
}

/** Breaks in the positionBefore chain. A millisecond with no single start carries the previous end forward. */
export function gaps(fills: LabFill[]): Gap[] {
  type Link = { through: number; before: number; after: number };
  const out: Gap[] = [];
  let prev: Link | null = null;
  for (const group of byMillisecond(fills)) {
    let next: Link | null = null;
    if (!isUncheckable(group)) {
      const start = startOf(group);
      const ms = group[0].ms;
      if (start !== null) next = { through: ms, before: start, after: round(start + totalSize(group)) };
      else if (prev) next = { through: prev.through, before: prev.after, after: round(prev.after + totalSize(group)) };
    }
    const p = prev as Link | null, n = next as Link | null;
    if (p && n && !same(p.after, n.before)) out.push({ after: p.through, before: n.through, expected: p.after, reported: n.before });
    prev = next;
  }
  return out;
}

/** The first millisecond whose fills form one chain, from its own startPosition. Never inferred backwards. */
export function opening(fills: LabFill[]): Opening | null {
  for (const group of byMillisecond(fills)) {
    const start = startOf(group);
    if (start !== null) return { anchoredAt: group[0].ms, size: start };
  }
  return null;
}

/** One point per millisecond: the size at its end, summed from the opening. */
export function replay(fills: LabFill[], open: Opening | null): Point[] {
  if (!open) return [];
  let running = open.size;
  return byMillisecond(fills.filter((f) => f.ms >= open.anchoredAt)).map((g) => ({ ms: g[0].ms, size: (running = round(running + totalSize(g))) }));
}

export function positionAt(fills: LabFill[], t: number): PositionAt {
  const open = opening(fills);
  const points = replay(fills, open);
  const allGaps = gaps(fills);
  const point = [...points].reverse().find((p) => p.ms <= t);
  const gapsBefore = allGaps.filter((g) => g.after < t);
  if (!point || !open) {
    const first = fills.length ? Math.min(...fills.map((f) => f.ms)) : null;
    const reason: UnknownReason = first === null ? "NO_FILLS_IN_WINDOW" : open && t < first ? "BEFORE_FILL_WINDOW" : "NO_START_POSITION";
    return { status: "UNKNOWN", size: null, reason, gapsBefore };
  }
  const status: Status = gapsBefore.length ? "INCOMPLETE" : same(point.size, 0) ? "FLAT" : "RECONSTRUCTED";
  return { status, size: point.size, reason: null, gapsBefore };
}

/** Drift is reported less reconstructed at the snapshot's own time; zero matches, otherwise the watermark decides. */
export function classify(drift: number | null, snapshotMs: number, watermark: number | null): DriftStatus {
  if (drift === null) return "UNKNOWN";
  if (same(drift, 0)) return "MATCH";
  return watermark !== null && snapshotMs <= watermark ? "BREAK" : "PENDING";
}

/** The tempting mistake: order each millisecond by tid and check fill against fill. Counts the false breaks. */
export function breaksSortedByTid(fills: LabFill[]): number {
  const sorted = [...fills].sort((a, b) => a.ms - b.ms || a.tid - b.tid);
  let breaks = 0;
  for (let i = 1; i < sorted.length; i++) if (!same(after(sorted[i - 1]), sorted[i].before as number)) breaks++;
  return breaks;
}
