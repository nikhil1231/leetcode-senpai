// Pure models behind the Module 3 widgets (collateral, margin and risk): the same hedge under isolated, cross and
// portfolio margin, haircut collateral with auto-borrow interest, an account's margin ratio as ETH collateral falls,
// and the pre-trade checks an order passes before it leaves the desk.

// ---------- Margin modes ----------
export type Mode = "isolated" | "cross" | "portfolio";
export const HEDGE = { spotBtc: 10, usdt: 60000, short: 10, entry: 60000, mmr: 0.005, isolatedMargin: 30000, btcRatio: 0.95 };
/** Long 10 BTC spot and short 10 BTC perp, after BTC moves by `movePct`. */
export function marginMode(mode: Mode, movePct: number) {
  const h = HEDGE, p = h.entry * (1 + movePct / 100);
  const perpPnl = -h.short * (p - h.entry);
  const mm = h.mmr * h.short * p;
  const backing = mode === "isolated" ? h.isolatedMargin : mode === "cross" ? h.usdt : h.usdt + h.spotBtc * p * h.btcRatio;
  const equity = backing + perpPnl;
  const liqPrice = mode === "portfolio"
    ? (h.usdt + h.short * h.entry) / (h.short * (1 + h.mmr) - h.spotBtc * h.btcRatio)
    : (backing + h.short * h.entry) / (h.short * (1 + h.mmr));
  const spotUsd = h.spotBtc * p;
  return { price: p, equity, mm, ratio: equity > 0 ? mm / equity : Infinity, liquidated: equity <= mm, liqPrice, spotUsd,
    lost: equity <= mm ? backing : 0, idle: mode === "isolated" ? h.usdt - h.isolatedMargin : 0 };
}

// ---------- Collateral haircuts and auto-borrow ----------
export interface Tier { upTo: number; ratio: number }
export interface Collateral { id: string; label: string; price: number; tiers: Tier[] }
const T = (...pairs: [number, number][]): Tier[] => pairs.map(([upTo, ratio]) => ({ upTo, ratio }));
export const COLLATERAL: Collateral[] = [
  { id: "USDT", label: "USDT", price: 1, tiers: T([Infinity, 1]) },
  { id: "BTC", label: "BTC", price: 60000, tiers: T([1e6, 0.95], [5e6, 0.9], [Infinity, 0.8]) },
  { id: "ETH", label: "ETH", price: 3000, tiers: T([1e6, 0.95], [5e6, 0.9], [Infinity, 0.8]) },
  { id: "stETH", label: "stETH (staked ETH)", price: 2990, tiers: T([5e5, 0.85], [2e6, 0.75], [Infinity, 0.5]) },
  { id: "TBILL", label: "Tokenised T-bill fund", price: 1, tiers: T([5e6, 0.9], [Infinity, 0.8]) },
  { id: "SOL", label: "SOL", price: 150, tiers: T([5e5, 0.85], [2e6, 0.7], [Infinity, 0.5]) },
];
/** Collateral value of `usd` of one asset: each slice of value counts at its own tier's ratio. */
export function collateralValue(c: Collateral, usd: number) {
  let left = usd, from = 0, value = 0;
  const slices: { usd: number; ratio: number }[] = [];
  for (const t of c.tiers) {
    const take = Math.max(0, Math.min(left, t.upTo - from));
    if (take > 0) { value += take * t.ratio; slices.push({ usd: take, ratio: t.ratio }); }
    left -= take; from = t.upTo;
    if (left <= 0) break;
  }
  return { value, slices };
}
export const BORROW_APR = 0.1;
/** Hourly interest on a negative balance, compounding onto the loan. */
export function accrue(borrowed: number, hours: number, apr = BORROW_APR) {
  const rate = apr / 8760;
  let owed = borrowed;
  const entries: number[] = [];
  for (let h = 0; h < hours; h++) { const i = owed * rate; entries.push(i); owed += i; }
  return { owed, interest: owed - borrowed, entries };
}

// ---------- Margin ratio and liquidation ----------
export const ACCOUNT = { eth: 100, ethPrice: 3000, ethRatio: 0.9, btcQty: 20, btcEntry: 60000, mmr: 0.025, liqFee: 0.005, insuranceFund: 50000 };
export function account(ethDropPct: number, btcDropPct: number, qty = ACCOUNT.btcQty) {
  const a = ACCOUNT;
  const ethPrice = a.ethPrice * (1 - ethDropPct / 100), btc = a.btcEntry * (1 - btcDropPct / 100);
  const collateral = a.eth * ethPrice * a.ethRatio;
  const pnl = qty * (btc - a.btcEntry);
  const equity = collateral + pnl;
  const mm = a.mmr * qty * btc;
  const liqBtc = (qty * a.btcEntry - collateral) / (qty * (1 - a.mmr));
  return { ethPrice, btc, collateral, pnl, equity, mm, ratio: equity > 0 ? mm / equity : Infinity, liqBtc, notional: qty * btc };
}
export type Stage = "healthy" | "warning" | "partial" | "full" | "insurance" | "adl";
/** What the venue does at these prices. Partial: close just enough, in 10% steps, to bring the ratio under 100%. */
export function liquidation(ethDropPct: number, btcDropPct: number, fundEmpty: boolean) {
  const a = account(ethDropPct, btcDropPct);
  if (a.ratio < 0.7) return { ...a, stage: "healthy" as Stage, closed: 0, fee: 0, deficit: 0 };
  if (a.ratio < 1) return { ...a, stage: "warning" as Stage, closed: 0, fee: 0, deficit: 0 };
  if (a.equity > 0) {
    for (let f = 0.1; f < 1 - 1e-9; f += 0.1) {
      const fee = ACCOUNT.liqFee * f * a.notional;
      if ((a.mm * (1 - f)) / (a.equity - fee) < 1 && a.equity - fee > 0) return { ...a, stage: "partial" as Stage, closed: f, fee, deficit: 0 };
    }
    return { ...a, stage: "full" as Stage, closed: 1, fee: Math.min(a.equity, ACCOUNT.liqFee * a.notional), deficit: 0 };
  }
  const deficit = -a.equity;
  const stage: Stage = fundEmpty || deficit > ACCOUNT.insuranceFund ? "adl" : "insurance";
  return { ...a, stage, closed: 1, fee: 0, deficit };
}

// ---------- Pre-trade checks ----------
export interface Order { side: "buy" | "sell"; qty: number; price: number }
export const LIMITS = { mark: 60000, maxQty: 5, band: 0.05, maxNotional: 250000, headroom: 20000, imr: 0.1, position: 8, maxPosition: 12, venueExposure: 0.32, maxVenue: 0.4, capital: 5e6 };
export interface Check { id: string; label: string; ok: boolean; detail: string }
export function preTrade(o: Order, killed: boolean): Check[] {
  const L = LIMITS, notional = o.qty * o.price;
  const away = Math.abs(o.price / L.mark - 1);
  const after = L.position + (o.side === "buy" ? o.qty : -o.qty);
  const venueAfter = L.venueExposure + (Math.abs(after) - Math.abs(L.position)) * L.mark / L.capital;
  const im = notional * L.imr;
  return [
    { id: "kill", label: "Kill switch off", ok: !killed, detail: killed ? "The desk is halted: every order is rejected and open orders were cancelled." : "Trading is allowed." },
    { id: "qty", label: `Order size ≤ ${L.maxQty} BTC`, ok: o.qty > 0 && o.qty <= L.maxQty, detail: `${o.qty} BTC` },
    { id: "band", label: `Price within ${L.band * 100}% of mark`, ok: away <= L.band, detail: `${(away * 100).toFixed(1)}% from ${L.mark.toLocaleString("en-GB")}` },
    { id: "notional", label: `Order value ≤ ${L.maxNotional.toLocaleString("en-GB")} USDT`, ok: notional <= L.maxNotional, detail: `${Math.round(notional).toLocaleString("en-GB")} USDT` },
    { id: "margin", label: "Initial margin within headroom", ok: im <= L.headroom, detail: `needs ${Math.round(im).toLocaleString("en-GB")} of ${L.headroom.toLocaleString("en-GB")} USDT free` },
    { id: "position", label: `Position stays within ±${L.maxPosition} BTC`, ok: Math.abs(after) <= L.maxPosition, detail: `${L.position} → ${after} BTC` },
    { id: "venue", label: `Venue exposure ≤ ${L.maxVenue * 100}% of capital`, ok: venueAfter <= L.maxVenue, detail: `${(L.venueExposure * 100).toFixed(0)}% → ${(venueAfter * 100).toFixed(1)}%` },
  ];
}
