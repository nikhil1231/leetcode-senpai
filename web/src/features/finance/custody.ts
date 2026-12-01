// Pure models behind the Module 4 widgets (custody and reconciliation): what an exchange failure costs with and
// without off-exchange settlement, deposits credited before a reorg, soft reconciliation checks over an hour of
// events, and triage of a 50,000 USDT difference between the ledger and a venue.

// ---------- Off-exchange settlement ----------
export const OES = { capital: 50e6, dailyPnl: 300000 };
export const CYCLES: [number, string][] = [[1, "Every hour"], [8, "Every 8 hours"], [24, "Daily"], [168, "Weekly"]];
/** Worst case if the venue stops paying just before a settlement: everything held there directly, plus the profit
 *  it owes and hasn't settled to custody yet. */
export function oesExposure(oesShare: number, cycleHours: number) {
  const viaOes = OES.capital * oesShare;
  const direct = OES.capital - viaOes;
  const unsettled = OES.dailyPnl * cycleHours / 24;
  return { direct, viaOes, unsettled, worst: direct + unsettled, typical: direct + unsettled / 2 };
}

// ---------- Confirmations and reorgs ----------
export interface Chain { id: string; label: string; blockSec: number; finalAt: number | null; usual: number }
export const CHAINS: Chain[] = [
  { id: "btc", label: "Bitcoin", blockSec: 600, finalAt: null, usual: 2 },
  { id: "eth", label: "Ethereum", blockSec: 12, finalAt: 64, usual: 64 },
  { id: "tron", label: "Tron", blockSec: 3, finalAt: 19, usual: 19 },
];
/** A deposit credited after `threshold` confirmations, then a reorg that replaces the last `depth` blocks. */
export function deposit(chain: Chain, threshold: number, depth: number) {
  const minutes = (threshold * chain.blockSec) / 60;
  const reorgPossible = chain.finalAt === null || depth < chain.finalAt;
  const undone = depth > 0 && reorgPossible && depth >= threshold;
  return { minutes, undone, reorgPossible, credited: true };
}

// ---------- Soft reconciliation ----------
export interface ReconEvent { id: string; label: string; amount: number; venueAt: number; ledgerAt: number | null }
export const RECON_EVENTS: ReconEvent[] = [
  { id: "f1", label: "Buy fill", amount: -12000, venueAt: 9.7, ledgerAt: 10.3 },
  { id: "w1", label: "Withdrawal to Venue B", amount: -100000, venueAt: 19.5, ledgerAt: 20.4 },
  { id: "d1", label: "Deposit from custody", amount: 50000, venueAt: 34.8, ledgerAt: 36 },
  { id: "fd", label: "Funding payment", amount: -480, venueAt: 40, ledgerAt: null },
  { id: "f2", label: "Sell fill", amount: 8500, venueAt: 49.8, ledgerAt: 50.2 },
];
export interface Snapshot { t: number; diff: number; real: boolean; streak: number; alert: boolean; timingOnly: boolean }
/** A balance snapshot every 5 minutes. An alert needs the difference above `tolerance` for `persist` snapshots in a row. */
export function softRecon(tolerance: number, persist: number): { rows: Snapshot[]; falseAlarms: number; caught: boolean } {
  const rows: Snapshot[] = [];
  let streak = 0;
  for (let t = 5; t <= 60; t += 5) {
    const seenVenue = RECON_EVENTS.filter((e) => e.venueAt <= t);
    const diff = seenVenue.filter((e) => e.ledgerAt === null || e.ledgerAt > t).reduce((s, e) => s + e.amount, 0);
    const real = seenVenue.some((e) => e.ledgerAt === null);
    streak = Math.abs(diff) > tolerance ? streak + 1 : 0;
    const alert = streak >= persist;
    rows.push({ t, diff, real, streak, alert, timingOnly: diff !== 0 && !real });
  }
  return { rows, falseAlarms: rows.filter((r) => r.alert && !r.real).length, caught: rows.some((r) => r.alert && r.real) };
}

// ---------- Triage of a break ----------
export type BreakKind = "timing" | "missing" | "precision" | "external";
export const BREAK_KINDS: [BreakKind, string][] = [["timing", "Timing"], ["missing", "Missing non-trade event"], ["precision", "Precision"], ["external", "External change"]];
export interface Finding { id: string; text: string; amount: number; kind: BreakKind; fix: string }
export const BREAK_TOTAL = 50000;
export const FINDINGS: Finding[] = [
  { id: "wd", text: "A 30,000 USDT withdrawal is in the venue's midnight snapshot; the ledger posted it at 00:00:03, when the venue confirmed it.", amount: 30000, kind: "timing",
    fix: "Nothing to post. Compare both sides at the same event-time cut-off and it clears." },
  { id: "fund", text: "Funding on the ETH perp stopped posting on Tuesday, when the venue renamed the symbol: 21 payments.", amount: 12600, kind: "missing",
    fix: "Post the 21 funding entries with their original times, and map the new symbol in reference data." },
  { id: "int", text: "Hourly interest on a negative USDT balance for three days: 72 accruals the ledger never received.", amount: 4320, kind: "missing",
    fix: "Post the accruals from the venue's interest history, and subscribe the handler to that feed." },
  { id: "tier", text: "Taker fees charged at 0.05% since the 1st, when the ledger was still computing 0.04%.", amount: 3040, kind: "external",
    fix: "Post the fees the venue reported, and alert when a fill's implied rate differs from the expected tier." },
  { id: "dust", text: "Fees on 80,000 fills computed at full precision instead of the venue's truncated amounts.", amount: 40, kind: "precision",
    fix: "Post the reported fee per fill; move the remainder to the rounding account." },
];
export function triage(answers: Record<string, BreakKind | undefined>) {
  const right = FINDINGS.filter((f) => answers[f.id] === f.kind);
  const explained = right.reduce((s, f) => s + f.amount, 0);
  return { explained, residual: BREAK_TOTAL - explained, right: right.length, wrong: FINDINGS.filter((f) => answers[f.id] && answers[f.id] !== f.kind).length };
}
