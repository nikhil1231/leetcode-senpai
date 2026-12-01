// Models behind the Finance lesson widgets (sims.tsx draws them). Pure: no DOM, no I/O. Amounts are exact: decimals
// as scaled bigints (Dec), the way the lessons tell a ledger to store them.

// ---------- Exact decimals ----------
export type Dec = bigint;
const SCALE = 18;
const ONE = 10n ** BigInt(SCALE);

export function dec(s: string | number): Dec | null {
  const m = /^\s*(-)?(\d*)(?:\.(\d*))?\s*$/.exec(String(s).replaceAll(",", ""));
  if (!m || (!m[2] && !m[3]) || (m[3] && m[3].length > SCALE)) return null;
  const v = BigInt(m[2] || "0") * ONE + BigInt((m[3] || "").padEnd(SCALE, "0") || "0");
  return m[1] ? -v : v;
}
const D = (s: string | number) => dec(s) as Dec;
export const mul = (a: Dec, b: Dec) => (a * b) / ONE;   // truncates towards zero
export const div = (a: Dec, b: Dec) => (a * ONE) / b;
const abs = (a: Dec) => (a < 0n ? -a : a);

/** Exact text, trailing zeros trimmed, with thousands separators. */
export function fmt(a: Dec, maxPlaces = SCALE): string {
  const neg = a < 0n, v = abs(a), unit = 10n ** BigInt(SCALE - maxPlaces);
  const r = (v / unit) * unit;
  const int = (r / ONE).toLocaleString("en-GB");
  const frac = (r % ONE).toString().padStart(SCALE, "0").slice(0, maxPlaces).replace(/0+$/, "");
  return (neg ? "−" : "") + int + (frac ? "." + frac : "");
}

// ---------- Journal entries ----------
export type Side = "Dr" | "Cr";
export interface Account { name: string; asset: string }
export interface Leg { account: string; side: Side; amount: Dec }

export function assetOf(accounts: Account[], name: string) { return accounts.find((a) => a.name === name)?.asset ?? "?"; }

/** Debits and credits per asset, and whether each asset balances. */
export function totals(legs: Leg[], accounts: Account[]) {
  const out: Record<string, { dr: Dec; cr: Dec; ok: boolean }> = {};
  for (const l of legs) {
    const t = (out[assetOf(accounts, l.account)] ||= { dr: 0n, cr: 0n, ok: false });
    if (l.side === "Dr") t.dr += l.amount; else t.cr += l.amount;
  }
  for (const t of Object.values(out)) t.ok = t.dr === t.cr;
  return out;
}

export function balanced(legs: Leg[], accounts: Account[]) {
  return legs.length >= 2 && legs.every((l) => l.amount > 0n) && Object.values(totals(legs, accounts)).every((t) => t.ok);
}

const key = (l: Leg) => `${l.account}|${l.side}|${l.amount}`;
/** Same legs, in any order. Legs on the same account and side are summed first, so a split leg still matches. */
export function sameEntry(a: Leg[], b: Leg[]) {
  const norm = (ls: Leg[]) => {
    const m = new Map<string, Dec>();
    for (const l of ls) m.set(`${l.account}|${l.side}`, (m.get(`${l.account}|${l.side}`) ?? 0n) + l.amount);
    return [...m].map(([k, v]) => `${k}|${v}`).sort().join(";");
  };
  return norm(a) === norm(b);
}

/** What's missing from or extra in an attempt, compared with the closest accepted answer. */
export function diff(attempt: Leg[], answers: Leg[][]) {
  const score = (ans: Leg[]) => ans.filter((x) => attempt.some((y) => key(x) === key(y))).length - attempt.filter((y) => !ans.some((x) => key(x) === key(y))).length;
  const best = [...answers].sort((p, q) => score(q) - score(p))[0];
  return { missing: best.filter((x) => !attempt.some((y) => key(x) === key(y))).length, extra: attempt.filter((y) => !best.some((x) => key(x) === key(y))).length };
}

const leg = (account: string, side: Side, amount: string): Leg => ({ account, side, amount: D(amount) });
const acct = (name: string, asset: string): Account => ({ name, asset });

export interface Scenario { id: string; title: string; brief: string; accounts: Account[]; answers: Leg[][]; given?: Leg[]; hint: string }
const COMMON = [acct("Venue A:USDT:available", "USDT"), acct("Venue A:USDT:locked", "USDT"), acct("Venue B:USDT:available", "USDT"),
  acct("In transit:USDT", "USDT"), acct("Network fees:USDT", "USDT"), acct("Trading fees:USDT", "USDT"), acct("Conversion:USDT", "USDT")];
export const SCENARIOS: Scenario[] = [
  { id: "send", title: "Transfer, step 1: sent", hint: "Money that has left Venue A but not reached Venue B goes to In transit. The fee is an expense.",
    brief: "Kestrel withdraws 100,000 USDT from Venue A to Venue B. Venue A charges a 1 USDT network fee on top, and confirms the withdrawal with a transaction hash.",
    accounts: COMMON, answers: [[leg("In transit:USDT", "Dr", "100000"), leg("Network fees:USDT", "Dr", "1"), leg("Venue A:USDT:available", "Cr", "100001")]] },
  { id: "arrive", title: "Transfer, step 2: arrived", hint: "Close the in-transit item into Venue B's available balance.",
    brief: "64 confirmations later, Venue B credits the 100,000 USDT deposit.",
    accounts: COMMON, answers: [[leg("Venue B:USDT:available", "Dr", "100000"), leg("In transit:USDT", "Cr", "100000")]] },
  { id: "buy", title: "Buy with a third-asset fee", hint: "Each asset balances on its own: BTC and USDT through Conversion accounts, and the fee in VT. 0.1% of 60,000 is 60 USDT; less 25% is 45; 45 / 600 is 0.075 VT.",
    brief: "Kestrel's buy order for 1 BTC at 60,000 USDT fills as taker on Venue A. The order had locked 60,000 USDT. The fee is 0.1%, paid in the venue token VT at a 25% discount, with VT at 600 USDT.",
    accounts: [acct("Venue A:BTC:available", "BTC"), acct("Conversion:BTC", "BTC"), acct("Venue A:USDT:available", "USDT"), acct("Venue A:USDT:locked", "USDT"),
      acct("Conversion:USDT", "USDT"), acct("Trading fees:USDT", "USDT"), acct("Venue A:VT:available", "VT"), acct("Trading fees:VT", "VT")],
    answers: [[leg("Venue A:BTC:available", "Dr", "1"), leg("Conversion:BTC", "Cr", "1"), leg("Conversion:USDT", "Dr", "60000"), leg("Venue A:USDT:locked", "Cr", "60000"),
      leg("Trading fees:VT", "Dr", "0.075"), leg("Venue A:VT:available", "Cr", "0.075")]] },
  { id: "fix", title: "Correct a mistyped fee", hint: "Leave the original alone. Either reverse it and post the right fee, or post one adjusting entry for the 9 USDT difference.",
    brief: "Yesterday's entry (below) recorded a 10 USDT taker fee. The venue's fill report says 1 USDT. Post a correction.",
    given: [leg("Trading fees:USDT", "Dr", "10"), leg("Venue A:USDT:available", "Cr", "10")],
    accounts: COMMON, answers: [
      [leg("Venue A:USDT:available", "Dr", "9"), leg("Trading fees:USDT", "Cr", "9")],
      [leg("Venue A:USDT:available", "Dr", "10"), leg("Trading fees:USDT", "Cr", "10"), leg("Trading fees:USDT", "Dr", "1"), leg("Venue A:USDT:available", "Cr", "1")],
    ] },
];

export const accepts = (s: Scenario, attempt: Leg[]) => balanced(attempt, s.accounts) && s.answers.some((ans) => sameEntry(ans, attempt));

// ---------- The balance state machine ----------
export interface Book { usdt: { available: Dec; locked: Dec; borrowed: Dec }; btc: { available: Dec }; inTransit: Dec; venueB: Dec; fees: Dec; order: null | { qty: Dec; filled: Dec; price: Dec } }
export interface Venue { free: Dec; locked: Dec }
export interface BalState { ledger: Book; venue: Venue; staleBug: boolean; log: { action: string; legs: Leg[]; note?: string; error?: string }[] }
export type BalAction = "place" | "fillHalf" | "cancel" | "withdraw" | "arrive" | "borrow" | "repay";

const PRICE = D("60000"), QTY = D("1"), HALF = D("0.5"), SEND = D("50000"), FEE = D("1"), LOAN = D("20000");
export const BAL_LABEL: Record<BalAction, string> = {
  place: "Place: buy 1 BTC at 60,000", fillHalf: "Fill half the order", cancel: "Cancel the order",
  withdraw: "Withdraw 50,000 USDT to Venue B", arrive: "Deposit credited at Venue B", borrow: "Borrow 20,000 USDT", repay: "Repay the loan",
};

export function startBook(): BalState {
  return { ledger: { usdt: { available: D("100000"), locked: 0n, borrowed: 0n }, btc: { available: 0n }, inTransit: 0n, venueB: 0n, fees: 0n, order: null },
    venue: { free: D("100000"), locked: 0n }, staleBug: false, log: [] };
}

/** One action applied to the ledger and to Venue A's own view of the USDT account. With the stale-lock bug on, the
 * ledger misses the cancel's release, as a handler that drops a cancel event would. */
export function act(s: BalState, a: BalAction): BalState {
  const L = structuredClone(s.ledger), V = { ...s.venue }, u = L.usdt;
  const reject = (error: string) => ({ ...s, log: [...s.log, { action: BAL_LABEL[a], legs: [], error }] });
  let legs: Leg[] = [], note = "";
  if (a === "place") {
    if (L.order) return reject("An order is already open. Fill or cancel it first.");
    const need = mul(QTY, PRICE);
    if (u.available < need) return reject(`Rejected: the order needs ${fmt(need)} USDT and only ${fmt(u.available)} is available.`);
    u.available -= need; u.locked += need; V.free -= need; V.locked += need;
    L.order = { qty: QTY, filled: 0n, price: PRICE };
    legs = [leg("Venue A:USDT:locked", "Dr", "60000"), leg("Venue A:USDT:available", "Cr", "60000")];
    note = "Nothing left the venue: the total is unchanged, but 60,000 USDT can no longer be spent.";
  } else if (a === "fillHalf") {
    const o = L.order;
    if (!o || o.qty - o.filled < HALF) return reject("There's no open order with half left to fill.");
    const quote = mul(HALF, o.price);
    u.locked -= quote; V.locked -= quote; L.btc.available += HALF; o.filled += HALF;
    if (o.filled === o.qty) L.order = null;
    legs = [leg("Venue A:BTC:available", "Dr", "0.5"), leg("Conversion:BTC", "Cr", "0.5"), leg("Conversion:USDT", "Dr", "30000"), leg("Venue A:USDT:locked", "Cr", "30000")];
    note = L.order ? "The fill consumed half the lock. The rest stays locked behind the open half." : "The order is complete and its lock is used up.";
  } else if (a === "cancel") {
    const o = L.order;
    if (!o) return reject("There's no open order to cancel.");
    const rest = mul(o.qty - o.filled, o.price);
    V.free += rest; V.locked -= rest; L.order = null;
    if (s.staleBug) { note = "The cancel event was dropped: the venue released the funds, the ledger didn't."; }
    else {
      u.available += rest; u.locked -= rest;
      legs = [{ account: "Venue A:USDT:available", side: "Dr", amount: rest }, { account: "Venue A:USDT:locked", side: "Cr", amount: rest }];
      note = "The unfilled remainder's lock is released back to available.";
    }
  } else if (a === "withdraw") {
    if (u.available < SEND + FEE) return reject(`Rejected: a withdrawal of 50,000 plus the 1 USDT fee needs 50,001 available; there's ${fmt(u.available)}.`);
    u.available -= SEND + FEE; V.free -= SEND + FEE; L.inTransit += SEND; L.fees += FEE;
    legs = [leg("In transit:USDT", "Dr", "50000"), leg("Network fees:USDT", "Dr", "1"), leg("Venue A:USDT:available", "Cr", "50001")];
    note = "The money has left Venue A and isn't at Venue B yet. Trading can't spend it anywhere.";
  } else if (a === "arrive") {
    if (L.inTransit === 0n) return reject("Nothing is in transit.");
    const amt = L.inTransit; L.venueB += amt; L.inTransit = 0n;
    legs = [{ account: "Venue B:USDT:available", side: "Dr", amount: amt }, { account: "In transit:USDT", side: "Cr", amount: amt }];
    note = "The in-transit item closes into Venue B's available balance.";
  } else if (a === "borrow") {
    u.available += LOAN; u.borrowed += LOAN; V.free += LOAN;
    legs = [leg("Venue A:USDT:available", "Dr", "20000"), leg("Borrowed:Venue A:USDT", "Cr", "20000")];
    note = "Available went up, and so did what you owe: equity is unchanged.";
  } else if (a === "repay") {
    if (u.borrowed === 0n) return reject("Nothing is borrowed.");
    if (u.available < u.borrowed) return reject("Not enough available USDT to repay the loan.");
    const amt = u.borrowed; u.available -= amt; V.free -= amt; u.borrowed = 0n;
    legs = [{ account: "Borrowed:Venue A:USDT", side: "Dr", amount: amt }, { account: "Venue A:USDT:available", side: "Cr", amount: amt }];
    note = "The liability and the cash it brought in both go.";
  }
  return { ...s, ledger: L, venue: V, log: [...s.log, { action: BAL_LABEL[a], legs, note }] };
}

/** The invariant checks: ledger against the venue's free and locked, and locked against open orders. */
export function invariants(s: BalState) {
  const u = s.ledger.usdt, o = s.ledger.order;
  const reserved = o ? mul(o.qty - o.filled, o.price) : 0n;
  return [
    { label: "Ledger available = venue free", ok: u.available === s.venue.free, detail: `${fmt(u.available)} vs ${fmt(s.venue.free)}` },
    { label: "Ledger locked = venue locked", ok: u.locked === s.venue.locked, detail: `${fmt(u.locked)} vs ${fmt(s.venue.locked)}` },
    { label: "Locked = what open orders reserve", ok: u.locked === reserved, detail: `${fmt(u.locked)} vs ${fmt(reserved)}` },
  ];
}

// ---------- Pricing a fill ----------
export const TIERS = [
  { label: "Regular (under $1M a month)", maker: "0.10", taker: "0.10" },
  { label: "VIP 1 ($1M+)", maker: "0.08", taker: "0.10" },
  { label: "VIP 4 ($50M+)", maker: "0.04", taker: "0.07" },
  { label: "VIP 8 ($500M+)", maker: "0.00", taker: "0.05" },
  { label: "Market-maker programme", maker: "-0.005", taker: "0.03" },
];
export interface FillInput { side: "buy" | "sell"; liquidity: "maker" | "taker"; tier: number; feeIn: "received" | "paid" | "token"; qty: string; price: string; tokenPrice: string }
export const DISCOUNT = "0.25";

export function priceFill(f: FillInput) {
  const qty = D(f.qty), price = D(f.price), tok = D(f.tokenPrice);
  const pct = D(TIERS[f.tier][f.liquidity]), rate = div(pct, D("100"));
  const notional = mul(qty, price);
  const rebate = rate < 0n;
  const feeIn = rebate ? "paid" : f.feeIn;                       // rebates are paid in the quote asset
  const [recvAsset, paidAsset] = f.side === "buy" ? ["BTC", "USDT"] : ["USDT", "BTC"];
  const recvAmt = f.side === "buy" ? qty : notional, paidAmt = f.side === "buy" ? notional : qty;
  let feeQuote = mul(notional, rate);                            // in USDT; negative is a rebate
  if (feeIn === "token" && !rebate) feeQuote = mul(feeQuote, ONE - D(DISCOUNT));
  let feeAsset = "USDT", feeAmt = feeQuote;
  if (rebate) { feeAsset = "USDT"; }
  else if (feeIn === "token") { feeAsset = "VT"; feeAmt = div(feeQuote, tok); }
  else if (feeIn === "received") { feeAsset = recvAsset; feeAmt = recvAsset === "BTC" ? div(feeQuote, price) : feeQuote; }
  else { feeAsset = paidAsset; feeAmt = paidAsset === "BTC" ? div(feeQuote, price) : feeQuote; }
  const lockAcct = f.side === "buy" ? "Venue A:USDT:locked" : "Venue A:BTC:locked";
  const legs: Leg[] = [
    { account: `Venue A:${recvAsset}:available`, side: "Dr", amount: recvAmt }, { account: `Conversion:${recvAsset}`, side: "Cr", amount: recvAmt },
    { account: `Conversion:${paidAsset}`, side: "Dr", amount: paidAmt }, { account: lockAcct, side: "Cr", amount: paidAmt },
  ];
  if (rebate) legs.push({ account: "Venue A:USDT:available", side: "Dr", amount: -feeAmt }, { account: "Maker rebates:USDT", side: "Cr", amount: -feeAmt });
  else if (feeAmt > 0n) legs.push({ account: `Trading fees:${feeAsset}`, side: "Dr", amount: feeAmt }, { account: `Venue A:${feeAsset}:available`, side: "Cr", amount: feeAmt });
  const received = feeAsset === recvAsset && !rebate ? recvAmt - feeAmt : recvAmt;
  const paid = feeAsset === paidAsset && !rebate ? paidAmt + feeAmt : paidAmt;
  const effective = f.side === "buy" ? div(notional + feeQuote, qty) : div(notional - feeQuote, qty);
  const accounts: Account[] = legs.map((l) => ({ name: l.account, asset: l.account.split(":").find((p) => ["BTC", "USDT", "VT"].includes(p)) ?? "?" }));
  return { pct, rebate, feeAsset, feeAmt, feeQuote, notional, received, recvAsset, paid, paidAsset, effective, legs, accounts };
}

// ---------- Rounding dust ----------
export const FEE_RATES = [{ id: "0.1", label: "0.1%", num: 100 }, { id: "0.075", label: "0.075% (0.1% less 25%)", num: 75 }, { id: "0.02", label: "0.02%", num: 20 }];
export type DustMode = "reported" | "exact" | "halfup";
export interface DustInput { fills: number; rate: string; mode: DustMode; floats: boolean; price: number }
const DEN = 100000, LOT_SAT = 1000;   // fee = qty_sat × num / DEN; quantities are whole lots of 0.00001 BTC

/** A day of fills of 1 to 400 lots. The venue truncates each fee to the satoshi; the ledger posts per `mode`. Integer
 * maths throughout (numerators stay far below 2^53), so the comparison itself has no rounding error. */
export function dust(d: DustInput) {
  const n = FEE_RATES.find((r) => r.id === d.rate)?.num ?? 100;
  let seed = 7, venue = 0, numer = 0, halfup = 0, float = 0;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < d.fills; i++) {
    const qtySat = (1 + Math.floor(rnd() * 400)) * LOT_SAT, x = qtySat * n;
    const t = Math.floor(x / DEN);
    venue += t; numer += x;
    halfup += Math.floor((2 * x + DEN) / (2 * DEN));
    if (d.floats) float += (d.mode === "halfup" ? Math.floor((2 * x + DEN) / (2 * DEN)) : d.mode === "exact" ? x / DEN : t) / 1e8;
  }
  const exact = numer / DEN;                                       // satoshis, fractional
  const ledgerSat = d.mode === "exact" ? exact : d.mode === "halfup" ? halfup : venue;
  const ledger = d.floats ? float * 1e8 : ledgerSat;
  const driftSat = Math.round((ledger - venue) * 1e6) / 1e6;
  const floatErr = d.floats ? Math.abs(float - ledgerSat / 1e8) : 0;
  return { venueSat: venue, ledgerSat: ledger, driftSat, driftUsd: (driftSat / 1e8) * d.price, floatErr, exactFee: n % 100 === 0 };
}
export const toBtc = (sat: number) => (sat / 1e8).toFixed(8);
