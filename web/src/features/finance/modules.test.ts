import { describe, expect, it } from "vitest";
import { BASIS, PERP, RALLY, basisAct, basisStart, basisView, costBasis, dayPath, firstLiquidation, fundingPayments, longLiq, payoff, type BasisAction, type Trade } from "./markets";
import { ACCOUNT, COLLATERAL, accrue, account, collateralValue, liquidation, marginMode, preTrade } from "./risk";
import { CHAINS, FINDINGS, deposit, oesExposure, softRecon, triage } from "./custody";

describe("linear and inverse payoffs", () => {
  const base = { side: 1 as const, entry: 60000, usd: 60000, collateralBtc: 0 };
  it("pays the same dollars on a linear and an inverse position, but the inverse pays in BTC", () => {
    expect(payoff({ ...base, kind: "linear", exit: 75000 }).pnlUsd).toBeCloseTo(15000);
    const inv = payoff({ ...base, kind: "inverse", exit: 75000 });
    expect(inv.pnlBtc).toBeCloseTo(0.2); expect(inv.pnlUsd).toBeCloseTo(15000);
    expect(payoff({ ...base, kind: "inverse", exit: 45000 }).pnlBtc).toBeCloseTo(-1 / 3);
  });
  it("holds dollar value flat with a 1x short inverse against BTC collateral", () => {
    for (const exit of [30000, 60000, 90000]) expect(payoff({ ...base, kind: "inverse", side: -1, exit, collateralBtc: 1 }).equityUsd).toBeCloseTo(60000);
  });
});

describe("mark price and funding", () => {
  const path = dayPath();
  const liq = longLiq(PERP.qty, PERP.entry, PERP.margin, PERP.mmr);
  it("puts the 10x long's liquidation near 54,300", () => expect(liq).toBeCloseTo(54271, 0));
  it("liquidates on the last-price wick but not on mark", () => {
    expect(firstLiquidation(path, liq, "last", 24)?.hour).toBe(5);
    expect(firstLiquidation(path, liq, "mark", 24)).toBeNull();
  });
  it("charges a long three times a day when funding is positive", () => {
    const f = fundingPayments(path, PERP.qty, 0.01, 24);
    expect(f.map((x) => x.hour)).toEqual([8, 16, 24]);
    expect(f.every((x) => x.amount < 0)).toBe(true);
    expect(fundingPayments(path, -PERP.qty, 0.01, 24)[0].amount).toBeGreaterThan(0);
  });
});

describe("cost basis", () => {
  const trades: Trade[] = [{ side: "buy", qty: 1, price: 60000 }, { side: "buy", qty: 1, price: 64000 }, { side: "sell", qty: 1, price: 66000 }];
  it("splits the same total differently under average cost and FIFO", () => {
    const w = costBasis(trades, "wac", 63000), f = costBasis(trades, "fifo", 63000);
    expect([w.realised, w.unrealised]).toEqual([4000, 1000]);
    expect([f.realised, f.unrealised]).toEqual([6000, -1000]);
  });
  it("agrees once the position is flat", () => {
    const flat = [...trades, { side: "sell" as const, qty: 1, price: 61000 }];
    expect(costBasis(flat, "wac", 1).realised).toBe(costBasis(flat, "fifo", 1).realised);
  });
});

describe("a hedge on two venues", () => {
  const run = (...as: BasisAction[]) => as.reduce(basisAct, basisStart());
  it("liquidates the short on B at about 65,672 while the desk is flat overall", () => {
    expect(basisView(basisStart()).liqPrice).toBeCloseTo(65671.6, 0);
    const s = run(..."next ".repeat(RALLY.length - 1).trim().split(" ") as BasisAction[]);
    expect(s.liqStep).toBe(6); expect(Math.abs(s.netAtLiq!)).toBeLessThan(1);
    expect(basisView(s).delta).toBe(BASIS.qty);
  });
  it("survives with a top-up sent early enough, and not one sent late", () => {
    expect(run("next", "next", "topUp", "next", "next", "next", "next", "next").liquidated).toBe(false);
    expect(run("next", "next", "next", "next", "next", "topUp", "next", "next").liquidated).toBe(true);
  });
  it("survives by halving both legs", () => {
    expect(run("next", "next", "next", "next", "reduce", "next", "next", "next").liquidated).toBe(false);
  });
});

describe("margin modes", () => {
  it("liquidates isolated first, then cross, and portfolio not at all on a 15% rally", () => {
    expect(marginMode("isolated", 5).liquidated).toBe(true);
    expect(marginMode("cross", 5).liquidated).toBe(false);
    expect(marginMode("cross", 10).liquidated).toBe(true);
    expect(marginMode("portfolio", 30).liquidated).toBe(false);
    expect(marginMode("cross", 0).liqPrice).toBeCloseTo(65671.6, 0);
  });
});

describe("collateral", () => {
  const eth = COLLATERAL.find((c) => c.id === "ETH")!;
  it("counts $100k of ETH as $95k, and tiers a larger holding", () => {
    expect(collateralValue(eth, 100000).value).toBe(95000);
    expect(collateralValue(eth, 2e6).value).toBe(1.85e6);
  });
  it("accrues about $55 a day on 200,000 USDT borrowed at 10% a year", () => {
    const r = accrue(200000, 24);
    expect(r.entries).toHaveLength(24); expect(r.interest).toBeGreaterThan(54); expect(r.interest).toBeLessThan(56);
  });
});

describe("margin ratio and liquidation", () => {
  it("moves the liquidation price up when ETH collateral falls 15%", () => {
    expect(account(0, 0).liqBtc).toBeCloseTo(47692, 0);
    expect(account(15, 0).liqBtc).toBeCloseTo(49769, 0);
    expect(account(15, 15).ratio).toBeCloseTo(0.515, 2);
  });
  it("goes from partial liquidation to the insurance fund to ADL as prices fall", () => {
    expect(liquidation(17, 17, false)).toMatchObject({ stage: "partial", closed: expect.closeTo(0.3, 5) });
    expect(liquidation(20, 20, false).stage).toBe("insurance");
    expect(liquidation(20, 20, true).stage).toBe("adl");
    expect(liquidation(25, 25, false).deficit).toBeGreaterThan(ACCOUNT.insuranceFund);
  });
});

describe("pre-trade checks", () => {
  const failed = (...a: Parameters<typeof preTrade>) => preTrade(...a).filter((c) => !c.ok).map((c) => c.id);
  it("passes a normal order and catches a fat finger, a margin shortfall and the kill switch", () => {
    expect(failed({ side: "buy", qty: 1, price: 60050 }, false)).toEqual([]);
    expect(failed({ side: "buy", qty: 1, price: 6005 }, false)).toEqual(["band"]);
    expect(failed({ side: "buy", qty: 4, price: 60000 }, false)).toEqual(["margin"]);
    expect(failed({ side: "buy", qty: 1, price: 60050 }, true)).toEqual(["kill"]);
  });
});

describe("custody and reconciliation", () => {
  it("leaves only unsettled profit at risk when everything goes through OES", () => {
    expect(oesExposure(1, 24).worst).toBe(300000);
    expect(oesExposure(0, 24).worst).toBe(50.3e6);
  });
  it("undoes a deposit credited at fewer confirmations than the reorg, never one past finality", () => {
    const [btc, eth] = CHAINS;
    expect(deposit(btc, 1, 2).undone).toBe(true); expect(deposit(btc, 3, 2).undone).toBe(false);
    expect(deposit(eth, 64, 70).undone).toBe(false);
  });
  it("raises timing false alarms with no persistence, and catches the funding break with two snapshots", () => {
    expect(softRecon(0, 1).falseAlarms).toBeGreaterThan(0);
    expect(softRecon(0, 2)).toMatchObject({ falseAlarms: 0, caught: true });
    expect(softRecon(1000, 2).caught).toBe(false);
  });
  it("explains the whole 50,000 only when every finding is classified correctly", () => {
    expect(FINDINGS.reduce((s, f) => s + f.amount, 0)).toBe(50000);
    expect(triage(Object.fromEntries(FINDINGS.map((f) => [f.id, f.kind]))).residual).toBe(0);
    expect(triage({ wd: "missing" }).wrong).toBe(1);
  });
});
