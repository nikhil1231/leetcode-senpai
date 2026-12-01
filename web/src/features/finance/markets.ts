// Pure models behind the Module 2 widgets (instruments, positions and P&L): linear and inverse payoffs, mark price and
// funding on a perp, cost basis by average cost and FIFO, and a delta-neutral trade split across two venues.
// Plain numbers are fine here; the exact-decimal lesson is Module 1's.

// ---------- Linear and inverse payoffs ----------
export type Kind = "linear" | "inverse";
export interface PayoffInput { kind: Kind; side: 1 | -1; entry: number; exit: number; usd: number; collateralBtc: number }
/** A position worth `usd` at entry. Linear: BTC quantity, P&L in USDT. Inverse: $100 contracts, P&L in BTC. */
export function payoff(p: PayoffInput) {
  if (p.kind === "linear") {
    const qty = p.usd / p.entry;
    const pnlUsd = p.side * qty * (p.exit - p.entry);
    return { pnlUsd, pnlBtc: pnlUsd / p.exit, contracts: 0, equityUsd: p.collateralBtc * p.exit + pnlUsd, pnlAsset: "USDT" as const };
  }
  const contracts = p.usd / 100;
  const pnlBtc = p.side * contracts * 100 * (1 / p.entry - 1 / p.exit);
  return { pnlUsd: pnlBtc * p.exit, pnlBtc, contracts, equityUsd: (p.collateralBtc + pnlBtc) * p.exit, pnlAsset: "BTC" as const };
}

// ---------- Mark price and funding ----------
export const PERP = { qty: 10, entry: 60000, margin: 60000, mmr: 0.005 };
/** Liquidation price of an isolated linear long: margin + qty·(P − entry) = mmr·qty·P. */
export const longLiq = (qty: number, entry: number, margin: number, mmr: number) => (qty * entry - margin) / (qty * (1 - mmr));
export interface Tick { hour: number; index: number; last: number; mark: number }
/** A day of hourly prices with a one-tick wick on the last-traded price at hour 5. Mark is index plus a damped basis. */
export function dayPath(): Tick[] {
  const index = [60000, 60120, 59980, 60250, 60100, 59500, 59650, 59900, 60300, 60500, 60400, 60650, 60800, 60700, 60950, 61100, 61000, 61200, 61400, 61300, 61500, 61700, 61600, 61800, 62000];
  let basis = 0;
  return index.map((ix, hour) => {
    const last = hour === 5 ? 52800 : ix * (1 + 0.0004 * Math.sin(hour));
    basis = 0.8 * basis + 0.2 * Math.max(-0.005 * ix, Math.min(0.005 * ix, last - ix));   // clamped and smoothed
    return { hour, index: ix, last: Math.round(last), mark: Math.round(ix + basis) };
  });
}
export interface Funding { hour: number; mark: number; rate: number; amount: number }
/** Funding every 8 hours on `qty` (positive long). Positive rate: longs pay shorts. Amount is what this position receives. */
export function fundingPayments(path: Tick[], qty: number, ratePct: number, upTo: number): Funding[] {
  return path.filter((t) => t.hour > 0 && t.hour % 8 === 0 && t.hour <= upTo)
    .map((t) => ({ hour: t.hour, mark: t.mark, rate: ratePct, amount: -qty * t.mark * ratePct / 100 }));
}
export function firstLiquidation(path: Tick[], liq: number, by: "mark" | "last", upTo: number) {
  return path.find((t) => t.hour <= upTo && t[by] <= liq) ?? null;
}

// ---------- Cost basis ----------
export interface Trade { side: "buy" | "sell"; qty: number; price: number }
export type Method = "wac" | "fifo";
export function costBasis(trades: Trade[], method: Method, mark: number) {
  let lots: { qty: number; price: number }[] = [];
  let realised = 0;
  for (const t of trades) {
    if (t.side === "buy") {
      if (method === "wac" && lots.length) {
        const q = lots[0].qty + t.qty;
        lots = [{ qty: q, price: (lots[0].qty * lots[0].price + t.qty * t.price) / q }];
      } else lots.push({ qty: t.qty, price: t.price });
      continue;
    }
    let left = Math.min(t.qty, lots.reduce((s, l) => s + l.qty, 0));
    while (left > 1e-12) {
      const l = lots[0], take = Math.min(left, l.qty);
      realised += take * (t.price - l.price);
      l.qty -= take; left -= take;
      if (l.qty <= 1e-12) lots.shift();
    }
  }
  const qty = lots.reduce((s, l) => s + l.qty, 0);
  const cost = lots.reduce((s, l) => s + l.qty * l.price, 0);
  return { realised, unrealised: qty * mark - cost, qty, avg: qty ? cost / qty : 0, lots };
}

// ---------- A delta-neutral trade on two venues ----------
export const BASIS = { qty: 10, entry: 60000, collateralB: 60000, mmr: 0.005, transferSteps: 2, topUp: 20000 };
export const RALLY = [60000, 60900, 61800, 62700, 63700, 64800, 66000, 67200];
export interface BasisState { step: number; deposited: number; realisedA: number; realisedB: number; inTransit: { amount: number; arrives: number }[]; qty: number; liquidated: boolean; liqStep: number | null; netAtLiq: number | null }
export const basisStart = (): BasisState => ({ step: 0, deposited: BASIS.collateralB, realisedA: 0, realisedB: 0, inTransit: [], qty: BASIS.qty, liquidated: false, liqStep: null, netAtLiq: null });
export function basisView(s: BasisState) {
  const p = RALLY[s.step], move = p - BASIS.entry;
  const spotPnl = s.realisedA + s.qty * move;                             // venue A: long spot; after a liquidation it stays open
  const openShort = s.liquidated ? 0 : s.qty;
  const perpPnl = s.liquidated ? -s.deposited : s.realisedB - openShort * move;
  const equityB = s.liquidated ? 0 : s.deposited + perpPnl;
  const mm = BASIS.mmr * openShort * p;
  const liqPrice = openShort ? (s.deposited + s.realisedB + openShort * BASIS.entry) / (openShort * (1 + BASIS.mmr)) : Infinity;
  return { price: p, spotPnl, perpPnl, equityB, mm, ratio: equityB > 0 ? mm / equityB : 1, liqPrice, net: spotPnl + perpPnl, delta: s.qty - openShort };
}
export type BasisAction = "next" | "topUp" | "reduce";
export function basisAct(s: BasisState, a: BasisAction): BasisState {
  if (s.liquidated && a !== "next") return s;
  const move = RALLY[s.step] - BASIS.entry;
  if (a === "topUp") return { ...s, inTransit: [...s.inTransit, { amount: BASIS.topUp, arrives: s.step + BASIS.transferSteps }] };
  if (a === "reduce") {   // close half of both legs: the short's loss is realised on B, the spot's gain on A
    const half = s.qty / 2;
    return { ...s, qty: s.qty - half, realisedA: s.realisedA + half * move, realisedB: s.realisedB - half * move };
  }
  if (s.step >= RALLY.length - 1) return s;
  const step = s.step + 1;
  const arrived = s.inTransit.filter((t) => t.arrives <= step).reduce((x, t) => x + t.amount, 0);
  const n: BasisState = { ...s, step, deposited: s.deposited + arrived, inTransit: s.inTransit.filter((t) => t.arrives > step) };
  const v = basisView(n);
  // Liquidated: B closes the short and keeps the remaining margin; the spot on A is left open and unhedged.
  return v.equityB <= v.mm && !n.liquidated ? { ...n, liquidated: true, liqStep: step, netAtLiq: v.net } : n;
}
