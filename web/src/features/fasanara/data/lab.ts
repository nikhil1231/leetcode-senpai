import type { LabFill } from "../chain";

// One BTC history for the Algorithms lab. Times are milliseconds into a window; the position before it is 2.0 long.
// Fills are listed in the order a table would give them back, not the order they happened in: tids inside a
// millisecond are deliberately out of order, as Hyperliquid's are.
export const LAB_FILLS: LabFill[] = [
  { id: "c", tid: 9101, ms: 100, size: 0.2, before: 2.8 },
  { id: "a", tid: 9103, ms: 100, size: 0.5, before: 2.0 },
  { id: "b", tid: 9102, ms: 100, size: 0.3, before: 2.5 },
  { id: "d", tid: 9140, ms: 205, size: -1.2, before: 3.0 },
  { id: "g", tid: 9171, ms: 310, size: -0.8, before: 0.8 },
  { id: "e", tid: 9173, ms: 310, size: -0.4, before: 1.8 },
  { id: "f", tid: 9172, ms: 310, size: -0.6, before: 1.4 },
  { id: "h", tid: 9190, ms: 420, size: -0.5, before: 0.0 },
  { id: "i", tid: 9205, ms: 530, size: 0.2, before: -0.5 },
];

// The exchange's view: an allDexsClearinghouseState push about every five seconds, here every hundred-odd ms.
export const LAB_SNAPSHOTS = [
  { ms: 150, size: 3.0 },
  { ms: 260, size: 1.8 },
  { ms: 380, size: 0.0 },
  { ms: 470, size: -0.5 },
  { ms: 580, size: -0.3 },
];

export const LAB_END = 620;

export const LAB_PRESETS: { label: string; lose: string[]; note: string }[] = [
  { label: "Every fill arrives", lose: [], note: "The chain holds at every millisecond boundary, the opening is the first millisecond's start (2.0) and every snapshot matches." },
  { label: "Lose a lone fill", lose: ["d"], note: "Millisecond 310 reports a start of 1.8 where 3.0 was expected: one gap of exactly the missing size. Every position after millisecond 100 is INCOMPLETE, because the lost fill could sit anywhere between 100 and 310, and every later snapshot drifts by 1.2." },
  { label: "Lose one inside a shared millisecond", lose: ["f"], note: "Millisecond 310 now has two unmatched starts (1.8 and 0.8), so it has no single start. The detector carries the previous end through it, and millisecond 420 reports the 0.6 that is missing. This class was 22% of single-fill losses on the live window." },
  { label: "Lose one from the first millisecond", lose: ["a"], note: "No gap at all: the first millisecond has nothing before it to compare with. The opening just becomes 2.5. All 47 losses the live simulation missed were in a market's first or last millisecond." },
  { label: "Ambiguous opening", lose: ["b"], note: "Millisecond 100 has no single start, so nothing anchors there. The opening moves to 205 and the position before it is UNKNOWN (NO_START_POSITION), not inferred backwards. The early snapshot has no drift because there is nothing to compare." },
];
