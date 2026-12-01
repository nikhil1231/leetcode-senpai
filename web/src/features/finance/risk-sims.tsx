"use client";
// Module 3 widgets: one hedge under three margin modes, haircut collateral with auto-borrow interest, an account's
// margin ratio as its ETH collateral and BTC position fall, and an order ticket's pre-trade checks. Maths in risk.ts.
import { useEffect, useRef, useState } from "react";
import { BORROW_APR, COLLATERAL, HEDGE, LIMITS, accrue, collateralValue, liquidation, marginMode, preTrade, type Mode, type Order, type Stage } from "./risk";
import { Select, Stats, Toggle, money, num, signed, type Sim } from "./ui";

const MODES: [Mode, string][] = [["isolated", "Isolated"], ["cross", "Cross"], ["portfolio", "Portfolio"]];

// ---------- Margin modes ----------
export const MarginModes: Sim = ({ api }) => {
  const [move, setMove] = useState(0);
  const seen = useRef({ isoOnly: 0, portfolio: 0 });
  const rows = MODES.map(([m, label]) => ({ m, label, r: marginMode(m, move) }));
  useEffect(() => {
    const [iso, cross, port] = rows.map((x) => x.r);
    if (iso.liquidated && !cross.liquidated) seen.current.isoOnly = 1;
    if (cross.liquidated && !port.liquidated) seen.current.portfolio = 1;
    api.metrics({ isolatedOnly: seen.current.isoOnly, portfolioSurvives: seen.current.portfolio, move });
  }, [move]);   // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <label className="sim-ctl"><span>BTC moves <b>{signed(move)}%</b> to {num(HEDGE.entry * (1 + move / 100))}</span>
          <input type="range" min={-30} max={30} step={1} value={move} onChange={(e) => { api.touched(); setMove(Number(e.target.value)); }} /></label>
      </div>
      <div className="sim-view">
        <p className="fin-brief">The account holds 10 BTC spot and 60,000 USDT, and is short 10 BTC on the perp at 60,000. Overall it has no BTC exposure. Maintenance margin is 0.5% of the perp's value.</p>
        <table className="fs-table">
          <thead><tr><th>Mode</th><th>Backs the short</th><th className="fin-num">Margin equity</th><th className="fin-num">Maintenance</th><th className="fin-num">Liquidation price</th><th>State</th></tr></thead>
          <tbody>{rows.map(({ m, label, r }) => (
            <tr key={m} className={r.liquidated ? "fin-bad" : ""}>
              <td>{label}</td>
              <td>{m === "isolated" ? "30,000 USDT set aside for it" : m === "cross" ? "All 60,000 USDT" : "60,000 USDT and the 10 BTC at 95%"}</td>
              <td className="fin-num">{r.liquidated ? "–" : num(r.equity)}</td>
              <td className="fin-num">{num(r.mm)}</td>
              <td className="fin-num">{r.liqPrice > 1e6 ? "none in range" : num(r.liqPrice)}</td>
              <td>{r.liquidated ? `Liquidated, ${num(r.lost)} USDT lost` : "Open"}</td>
            </tr>
          ))}</tbody>
        </table>
        <p className="sim-note">{move > 0
          ? "The short loses as BTC rises and the spot gains the same, but only portfolio margin counts the spot. Isolated puts a fence round 30,000 USDT, which runs out first; cross lets the short use every USDT, but still not the BTC."
          : move < 0 ? "On a fall the short gains, so every mode is safe, and the spot loses as much as the short makes."
            : "Move the price. Isolated, cross and portfolio differ in what they let a losing position draw on."}</p>
      </div>
    </div>
  );
};

// ---------- Haircuts and auto-borrow ----------
export const Haircuts: Sim = ({ api }) => {
  const [holdings, setHoldings] = useState<Record<string, number>>({ USDT: 0, BTC: 0, ETH: 100000, stETH: 0, TBILL: 0, SOL: 0 });
  const [borrowed, setBorrowed] = useState(200000);
  const [hours, setHours] = useState(0);
  const rows = COLLATERAL.map((c) => ({ c, usd: holdings[c.id] ?? 0, ...collateralValue(c, holdings[c.id] ?? 0) }));
  const total = rows.reduce((s, r) => s + r.value, 0), gross = rows.reduce((s, r) => s + r.usd, 0);
  const loan = accrue(borrowed, hours);
  useEffect(() => {
    api.metrics({ tiered: rows.some((r) => r.slices.length > 1) ? 1 : 0, ethExample: holdings.ETH === 100000 ? 1 : 0, hours, assets: rows.filter((r) => r.usd > 0).length });
  }, [holdings, hours]);   // eslint-disable-line react-hooks/exhaustive-deps
  const set = (id: string, v: number) => { api.touched(); setHoldings({ ...holdings, [id]: v }); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        {COLLATERAL.map((c) => (
          <label key={c.id} className="sim-ctl"><span>{c.label} <b>${num(holdings[c.id] ?? 0)}</b></span>
            <input type="range" min={0} max={8e6} step={50000} value={holdings[c.id] ?? 0} onChange={(e) => set(c.id, Number(e.target.value))} /></label>
        ))}
        <label className="sim-ctl"><span>USDT borrowed <b>{num(borrowed)}</b></span>
          <input type="range" min={0} max={2e6} step={50000} value={borrowed} onChange={(e) => { api.touched(); setBorrowed(Number(e.target.value)); }} /></label>
        <label className="sim-ctl"><span>Hours later <b>{hours}</b></span>
          <input type="range" min={0} max={168} step={1} value={hours} onChange={(e) => { api.touched(); setHours(Number(e.target.value)); }} /></label>
      </div>
      <div className="sim-view">
        <table className="fs-table">
          <thead><tr><th>Asset</th><th className="fin-num">Market value</th><th>Counted at</th><th className="fin-num">Collateral value</th></tr></thead>
          <tbody>{rows.filter((r) => r.usd > 0).map((r) => (
            <tr key={r.c.id}><td>{r.c.label}</td><td className="fin-num">${num(r.usd)}</td>
              <td>{r.slices.map((s) => `${num(s.ratio * 100)}% of $${num(s.usd)}`).join(", ")}</td>
              <td className="fin-num">${num(r.value)}</td></tr>
          ))}</tbody>
        </table>
        <Stats items={[
          { label: "Market value", value: "$" + num(gross) },
          { label: "Collateral value", value: "$" + num(total) },
          { label: `Owed after ${hours} h at ${BORROW_APR * 100}% a year`, value: num(loan.owed, 2) + " USDT", tone: hours ? "warn" : "" },
          { label: "Margin equity", value: "$" + num(total - loan.owed), tone: total - loan.owed < 0 ? "bad" : "ok" },
        ]} />
        {hours > 0 && <p className="fin-brief">The ledger posted {hours} interest entries, one an hour, each debiting Borrow interest and crediting Borrowed:USDT. The first was {num(loan.entries[0], 4)} USDT; together they come to {num(loan.interest, 2)} USDT.</p>}
        <p className="sim-note">Each slice of a large holding counts at a lower ratio, because the venue would have to sell it in a hurry. Staked and smaller assets get bigger haircuts than BTC and ETH.</p>
      </div>
    </div>
  );
};

// ---------- Margin ratio and liquidation ----------
const STAGE: Record<Stage, [string, string]> = {
  healthy: ["Healthy", "ok"], warning: ["Margin call: close to liquidation", "warn"], partial: ["Partial liquidation", "bad"],
  full: ["Full liquidation", "bad"], insurance: ["Bankrupt: the insurance fund covers the deficit", "bad"], adl: ["Auto-deleveraging", "bad"],
};
export const Liquidation: Sim = ({ api }) => {
  const [eth, setEth] = useState(0);
  const [btc, setBtc] = useState(0);
  const [together, setTogether] = useState(false);
  const [fundEmpty, setFundEmpty] = useState(false);
  const seen = useRef({ bench: 0, partial: 0, adl: 0 });
  const r = liquidation(eth, together ? eth : btc, fundEmpty);
  useEffect(() => {
    if (eth === 15) seen.current.bench = 1;
    if (r.stage === "partial") seen.current.partial = 1;
    if (r.stage === "adl") seen.current.adl = 1;
    api.metrics({ benchmark: seen.current.bench, partial: seen.current.partial, adl: seen.current.adl, ratio: Math.min(r.ratio, 9) });
  }, [eth, r]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [label, tone] = STAGE[r.stage];
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <label className="sim-ctl"><span>ETH falls <b>{eth}%</b> to {num(r.ethPrice)}</span>
          <input type="range" min={0} max={30} step={1} value={eth} onChange={(e) => { api.touched(); setEth(Number(e.target.value)); }} /></label>
        <label className="sim-ctl"><span>BTC falls <b>{together ? eth : btc}%</b> to {num(r.btc)}</span>
          <input type="range" min={0} max={30} step={1} value={together ? eth : btc} disabled={together} onChange={(e) => { api.touched(); setBtc(Number(e.target.value)); }} /></label>
        <Toggle label="BTC falls with ETH" value={together} onChange={(v) => { api.touched(); setTogether(v); }} />
        <Toggle label="The insurance fund is empty" value={fundEmpty} onChange={(v) => { api.touched(); setFundEmpty(v); }} />
      </div>
      <div className="sim-view">
        <p className="fin-brief">Collateral: 100 ETH at 3,000, counted at 90%. Position: long 20 BTC perp at 60,000 ($1.2m). Maintenance margin is 2.5% of the position's value; the margin ratio is maintenance divided by margin equity, and the venue liquidates at 100%.</p>
        <Stats items={[
          { label: "Collateral value", value: "$" + num(r.collateral) },
          { label: "Unrealised P&L", value: money(r.pnl), tone: r.pnl < 0 ? "bad" : "" },
          { label: "Margin equity", value: money(r.equity, false), tone: r.equity <= 0 ? "bad" : "" },
          { label: "Maintenance margin", value: "$" + num(r.mm) },
          { label: "Margin ratio", value: Number.isFinite(r.ratio) ? num(r.ratio * 100, 1) + "%" : "bankrupt", tone },
          { label: "BTC liquidation price", value: r.liqBtc > 0 ? num(r.liqBtc) : "–" },
        ]} />
        <div className={"fin-verdict is-" + tone}><b>{label}.</b>{" "}
          {r.stage === "healthy" && "The account can absorb more. Watch how the liquidation price climbs as the collateral loses value."}
          {r.stage === "warning" && "Above 70% the desk is warned and should add collateral or reduce the position."}
          {r.stage === "partial" && `The venue closes ${num(r.closed * 100)}% of the position and charges ${num(r.fee)} USDT in liquidation fees, enough to bring the ratio back under 100%.`}
          {r.stage === "full" && "Closing part of the position isn't enough; the venue closes all of it."}
          {r.stage === "insurance" && `Equity is ${num(r.deficit)} USDT below zero. The venue closes everything and its insurance fund pays the deficit to the traders on the other side.`}
          {r.stage === "adl" && `The ${num(r.deficit)} USDT deficit is more than the insurance fund can pay, so the venue closes profitable short positions on the other side, starting with the most profitable and most leveraged, to cover it.`}
        </div>
      </div>
    </div>
  );
};

// ---------- Pre-trade checks ----------
const PRESETS: [string, Order][] = [
  ["A normal order", { side: "buy", qty: 1, price: 60050 }],
  ["A price typed without a zero", { side: "buy", qty: 1, price: 6005 }],
  ["Ten times the size intended", { side: "buy", qty: 10, price: 60000 }],
  ["Four BTC with little margin left", { side: "buy", qty: 4, price: 60000 }],
];
export const PreTrade: Sim = ({ api }) => {
  const [o, setO] = useState<Order>(PRESETS[0][1]);
  const [killed, setKilled] = useState(false);
  const [sent, setSent] = useState<{ order: Order; ok: boolean; failed: string[] }[]>([]);
  const seen = useRef({ band: 0, margin: 0, kill: 0 });
  const checks = preTrade(o, killed);
  const ok = checks.every((c) => c.ok);
  useEffect(() => { api.metrics({ fatFinger: seen.current.band, headroom: seen.current.margin, killSwitch: seen.current.kill, sent: sent.length }); }, [sent, api]);
  const send = () => {
    api.touched();
    const failed = checks.filter((c) => !c.ok).map((c) => c.id);
    if (failed.includes("band")) seen.current.band = 1;
    if (failed.includes("margin")) seen.current.margin = 1;
    if (failed.includes("kill")) seen.current.kill = 1;
    setSent([{ order: o, ok, failed }, ...sent].slice(0, 5));
  };
  const set = <K extends keyof Order>(k: K, v: Order[K]) => { api.touched(); setO({ ...o, [k]: v }); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Start from" value={PRESETS.findIndex(([, p]) => p === o)} options={[[-1, "Your own order"], ...PRESETS.map(([l], i): [number, string] => [i, l])]} onChange={(i) => { api.touched(); if (i >= 0) setO(PRESETS[i][1]); }} />
        <Select label="Side" value={o.side} options={[["buy", "Buy"], ["sell", "Sell"]]} onChange={(v) => set("side", v)} />
        <label className="sim-ctl"><span>Quantity (BTC)</span><input type="number" min={0} step={0.1} value={o.qty} onChange={(e) => set("qty", Number(e.target.value))} /></label>
        <label className="sim-ctl"><span>Limit price (USDT)</span><input type="number" min={0} step={10} value={o.price} onChange={(e) => set("price", Number(e.target.value))} /></label>
        <Toggle label="Kill switch" value={killed} onChange={(v) => { api.touched(); setKilled(v); }} />
        <button type="button" className="button is-primary sim-btn" onClick={send}>Send the order</button>
      </div>
      <div className="sim-view">
        <p className="fin-brief">Mark price {num(LIMITS.mark)}. Kestrel is long {LIMITS.position} BTC on this venue, which holds {num(LIMITS.venueExposure * 100)}% of its capital, and has {num(LIMITS.headroom)} USDT of margin free. Initial margin is {LIMITS.imr * 100}% of an order's value.</p>
        <div className="fin-checks">{checks.map((c) => <p key={c.id} className={c.ok ? "is-ok" : "is-bad"}>{c.ok ? "✓" : "✗"} {c.label}<span>{c.detail}</span></p>)}</div>
        {sent.length > 0 && <ul className="fin-log">{sent.map((x, i) => <li key={i}>{x.order.side} {x.order.qty} BTC at {num(x.order.price)}: {x.ok ? "sent to the venue" : `rejected (${x.failed.join(", ")})`}</li>)}</ul>}
        <p className="sim-note">These run inside the desk before anything reaches the venue, in microseconds, on every order. The venue has its own checks, but they protect the venue, not Kestrel.</p>
      </div>
    </div>
  );
};

