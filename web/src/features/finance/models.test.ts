import { describe, expect, it } from "vitest";
import { SCENARIOS, accepts, act, balanced, dec, diff, dust, fmt, invariants, priceFill, startBook, totals, type BalAction, type Leg } from "./models";

const L = (account: string, side: "Dr" | "Cr", amount: string): Leg => ({ account, side, amount: dec(amount)! });
const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;

describe("exact decimals", () => {
  it("parses and prints without binary rounding", () => {
    expect(fmt(dec("0.1")! + dec("0.2")!)).toBe("0.3");
    expect(fmt(dec("100,001")!)).toBe("100,001");
    expect(dec("1.2.3")).toBeNull(); expect(dec("")).toBeNull();
  });
});

describe("journal entries", () => {
  it("balances each asset on its own", () => {
    const buy = scenario("buy");
    expect(balanced([L("Venue A:BTC:available", "Dr", "1"), L("Venue A:USDT:locked", "Cr", "60000")], buy.accounts)).toBe(false);
    expect(totals(buy.answers[0], buy.accounts).VT.ok).toBe(true);
  });
  it("accepts every scenario's answers, in any order, and only those", () => {
    for (const s of SCENARIOS) for (const a of s.answers) expect(accepts(s, [...a].reverse())).toBe(true);
    const send = scenario("send");
    expect(accepts(send, [L("In transit:USDT", "Dr", "100001"), L("Venue A:USDT:available", "Cr", "100001")])).toBe(false);   // fee hidden in the transfer
    expect(diff([L("In transit:USDT", "Dr", "100000"), L("Venue A:USDT:available", "Cr", "100000")], send.answers)).toEqual({ missing: 2, extra: 1 });
  });
  it("takes a reversal plus the right entry, or an adjustment, for the mistyped fee", () => {
    const fix = scenario("fix");
    expect(fix.answers.every((a) => accepts(fix, a))).toBe(true);
    expect(accepts(fix, [L("Venue A:USDT:available", "Dr", "10"), L("Trading fees:USDT", "Cr", "10")])).toBe(false);   // reversed but never reposted
  });
});

describe("the balance state machine", () => {
  const run = (...as: BalAction[]) => as.reduce(act, startBook());
  it("locks on an order, consumes on a fill and releases on a cancel", () => {
    const s = run("place", "fillHalf", "cancel");
    expect(fmt(s.ledger.usdt.available)).toBe("70,000");
    expect(s.ledger.usdt.locked).toBe(0n);
    expect(fmt(s.ledger.btc.available)).toBe("0.5");
    expect(invariants(s).every((i) => i.ok)).toBe(true);
  });
  it("keeps a transfer in transit between its two entries, with the fee as an expense", () => {
    const s = run("withdraw");
    expect(fmt(s.ledger.inTransit)).toBe("50,000"); expect(fmt(s.ledger.usdt.available)).toBe("49,999"); expect(s.ledger.venueB).toBe(0n);
    const t = act(s, "arrive");
    expect(t.ledger.inTransit).toBe(0n); expect(fmt(t.ledger.venueB)).toBe("50,000");
  });
  it("rejects what the balance can't cover", () => {
    const s = run("withdraw", "place");
    expect(s.log.at(-1)!.error).toMatch(/Rejected/);
  });
  it("shows the stale lock only through the invariant checks", () => {
    const s = act({ ...run("place"), staleBug: true }, "cancel");
    expect(fmt(s.venue.free)).toBe("100,000");
    expect(invariants(s).filter((i) => !i.ok).length).toBeGreaterThan(0);
  });
  it("leaves equity flat when borrowing", () => {
    const s = run("borrow");
    expect(s.ledger.usdt.available - s.ledger.usdt.borrowed).toBe(dec("100000"));
    expect(act(s, "repay").ledger.usdt.borrowed).toBe(0n);
  });
});

describe("pricing a fill", () => {
  const base = { side: "buy" as const, liquidity: "taker" as const, tier: 0, qty: "1", price: "60000", tokenPrice: "600" };
  it("charges the lesson's 0.075 VT for a taker buy paid in the venue token", () => {
    const r = priceFill({ ...base, feeIn: "token" });
    expect(r.feeAsset).toBe("VT"); expect(fmt(r.feeAmt)).toBe("0.075");
    expect(r.legs).toHaveLength(6); expect(balanced(r.legs, r.accounts)).toBe(true);
  });
  it("takes a base fee out of what you receive, and a quote fee on top of what you pay", () => {
    expect(fmt(priceFill({ ...base, feeIn: "received" }).received)).toBe("0.999");
    expect(fmt(priceFill({ ...base, feeIn: "paid" }).paid)).toBe("60,060");
  });
  it("pays a maker rebate at the top tier", () => {
    const r = priceFill({ ...base, liquidity: "maker", tier: 4, feeIn: "token" });
    expect(r.rebate).toBe(true); expect(fmt(r.feeAmt)).toBe("−3");
    expect(balanced(r.legs, r.accounts)).toBe(true);
  });
});

describe("rounding dust", () => {
  const day = { fills: 100000, rate: "0.075", price: 60000, floats: false };
  it("matches the venue to the satoshi when the ledger posts what the venue reported", () => {
    expect(dust({ ...day, mode: "reported" }).driftSat).toBe(0);
  });
  it("drifts by about half a satoshi a fill when the ledger keeps full precision", () => {
    const r = dust({ ...day, mode: "exact" });
    expect(r.driftSat / day.fills).toBeGreaterThan(0.3); expect(r.driftSat / day.fills).toBeLessThan(0.7);
    expect(dust({ ...day, mode: "halfup" }).driftSat).toBeGreaterThan(0);
  });
  it("has no dust when the fee has no more places than the asset", () => {
    expect(dust({ ...day, rate: "0.1", mode: "exact" }).driftSat).toBe(0);
  });
  it("adds float error when amounts are stored as doubles", () => {
    const r = dust({ ...day, fills: 1000000, mode: "reported", floats: true });
    expect(r.floatErr).toBeGreaterThan(0);
  });
});
