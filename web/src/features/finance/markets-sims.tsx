"use client";
// Module 2 widgets: linear against inverse payoffs, mark price and funding on a perp, cost basis by average cost and
// FIFO, and a delta-neutral hedge split across two venues. The maths is in markets.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import { BASIS, PERP, RALLY, basisAct, basisStart, basisView, costBasis, dayPath, firstLiquidation, fundingPayments, longLiq, payoff, type BasisAction, type Kind, type Method, type Trade } from "./markets";
import { LineChart, Select, Stats, Toggle, money, num, signed, type Sim } from "./ui";

// ---------- Linear and inverse ----------
export const Payoff: Sim = ({ api }) => {
  const [kind, setKind] = useState<Kind>("inverse");
  const [side, setSide] = useState<1 | -1>(1);
  const [collateral, setCollateral] = useState(false);
  const [exit, setExit] = useState(60000);
  const seen = useRef({ up: false, down: false, hedge: 0 });
  const p = { kind, side, entry: 60000, usd: 60000, collateralBtc: collateral ? 1 : 0 };
  const r = payoff({ ...p, exit });
  const curve = useMemo(() => Array.from({ length: 61 }, (_, i) => 30000 + i * 1000).map((x): [number, number] => {
    const q = payoff({ ...p, exit: x });
    return [x, kind === "inverse" ? q.pnlBtc : q.pnlUsd / 1000];
  }), [kind, side, collateral]);   // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo(() => Array.from({ length: 61 }, (_, i) => 30000 + i * 1000).map((x): [number, number] => [x, payoff({ ...p, exit: x }).equityUsd / 1000]),
    [kind, side, collateral]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (kind === "inverse") { if (exit > 66000) seen.current.up = true; if (exit < 54000) seen.current.down = true; }
    if (kind === "inverse" && side === -1 && collateral && Math.abs(exit - 60000) >= 6000) seen.current.hedge = 1;
    api.metrics({ inverseBothWays: seen.current.up && seen.current.down ? 1 : 0, hedgeFlat: seen.current.hedge, kind: kind === "inverse" ? 1 : 0 });
  }, [kind, side, collateral, exit, api]);
  const touch = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  const asset = kind === "inverse" ? "BTC" : "USDT";
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Contract" value={kind} options={[["linear", "Linear BTCUSDT perp (1 BTC)"], ["inverse", "Inverse BTCUSD perp (600 × $100)"]]} onChange={touch(setKind)} />
        <Select label="Side" value={side} options={[[1, "Long"], [-1, "Short"]]} onChange={touch(setSide)} />
        <Toggle label="Hold 1 BTC as collateral" value={collateral} onChange={touch(setCollateral)} />
        <label className="sim-ctl"><span>BTC price at exit <b>{num(exit)}</b></span>
          <input type="range" min={30000} max={90000} step={1000} value={exit} onChange={(e) => touch(setExit)(Number(e.target.value))} /></label>
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: `P&L, paid in ${asset}`, value: kind === "inverse" ? signed(r.pnlBtc, 4) + " BTC" : signed(r.pnlUsd) + " USDT", tone: r.pnlUsd >= 0 ? "ok" : "bad" },
          { label: "P&L in dollars at the exit price", value: money(r.pnlUsd) },
          { label: collateral ? "Account value: collateral plus P&L" : "Account value (no collateral)", value: "$" + num(r.equityUsd) },
        ]} />
        <LineChart x={[30000, 90000]} y={kind === "inverse" ? [-1.2, 1.2] : [-35, 35]} markX={exit} refY={0}
          series={[{ label: kind === "inverse" ? "P&L in BTC" : "P&L in thousands of USDT", points: curve }]}
          xLabel="BTC price" yLabel={kind === "inverse" ? "BTC" : "thousand USDT"} fmtX={(v) => num(v / 1000) + "k"} fmtY={(v) => num(v, kind === "inverse" ? 1 : 0)} />
        {collateral && <LineChart x={[30000, 90000]} y={[0, 180]} markX={exit} series={[{ label: "Account value in thousands of dollars", points: value, tone: "b" }]}
          xLabel="BTC price" yLabel="thousand $" fmtX={(v) => num(v / 1000) + "k"} fmtY={(v) => num(v)} />}
        <p className="sim-note">{kind === "linear"
          ? "Linear: the P&L is quantity times the price change, in USDT, a straight line."
          : side === 1
            ? "Inverse: each contract is worth $100, and the P&L is paid in BTC. Rising prices pay fewer BTC per dollar, falling prices cost more, so the BTC line curves."
            : collateral ? "A 1x short inverse against 1 BTC of collateral: the BTC you gain or lose exactly offsets the collateral's price change, so the account holds about $60,000 at any price."
              : "Short inverse: the mirror of the long. Turn on the collateral to see why miners and funds use it as a dollar hedge."}</p>
      </div>
    </div>
  );
};

// ---------- Mark price and funding ----------
export const Funding: Sim = ({ api }) => {
  const path = useMemo(dayPath, []);
  const [hour, setHour] = useState(0);
  const [by, setBy] = useState<"mark" | "last">("mark");
  const [rate, setRate] = useState(0.01);
  const [side, setSide] = useState<1 | -1>(1);
  const seen = useRef({ wick: 0, survived: 0, received: 0 });
  const liq = side === 1 ? longLiq(PERP.qty, PERP.entry, PERP.margin, PERP.mmr) : (PERP.margin + PERP.qty * PERP.entry) / (PERP.qty * (1 + PERP.mmr));
  const hit = side === 1 ? firstLiquidation(path, liq, by, hour) : null;
  const pays = fundingPayments(path, side * PERP.qty, rate, hit ? hit.hour - 1 : hour);
  const t = path[hour];
  useEffect(() => {
    if (hit && by === "last") seen.current.wick = 1;
    if (!hit && by === "mark" && side === 1 && hour >= 6) seen.current.survived = 1;
    if (pays.some((x) => x.amount > 0)) seen.current.received = 1;
    api.metrics({ wickLiquidated: seen.current.wick, survivedOnMark: seen.current.survived, payments: pays.length, received: seen.current.received });
  }, [hit, by, side, hour, pays, api]);
  const touch = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  const total = pays.reduce((s, x) => s + x.amount, 0);
  const upto = path.slice(0, hour + 1);
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <label className="sim-ctl"><span>Hour <b>{hour}</b> of 24</span>
          <input type="range" min={0} max={24} step={1} value={hour} onChange={(e) => touch(setHour)(Number(e.target.value))} /></label>
        <Select label="Position" value={side} options={[[1, "Long 10 BTC at 60,000, 10x"], [-1, "Short 10 BTC at 60,000, 10x"]]} onChange={touch(setSide)} />
        <Select label="The venue liquidates on" value={by} options={[["mark", "Mark price"], ["last", "Last traded price"]]} onChange={touch(setBy)} />
        <Select label="Funding rate per 8 hours" value={rate} options={[[0.01, "+0.01% (longs pay)"], [0.05, "+0.05% (longs pay, crowded)"], [-0.02, "−0.02% (shorts pay)"]]} onChange={touch(setRate)} />
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "Index (spot average)", value: num(t.index) },
          { label: "Last traded", value: num(t.last), tone: t.last < t.index * 0.95 ? "bad" : "" },
          { label: "Mark", value: num(t.mark) },
          { label: "Liquidation price", value: num(liq), tone: hit ? "bad" : "" },
          { label: hit ? `Liquidated at hour ${hit.hour}` : "Position", value: hit ? `on ${by}` : "open", tone: hit ? "bad" : "ok" },
          { label: "Funding so far", value: signed(total, 2) + " USDT", tone: total >= 0 ? "ok" : "warn" },
        ]} />
        <LineChart x={[0, 24]} y={[52000, 63000]} markX={hour} refY={side === 1 ? liq : undefined}
          series={[{ label: "Last", points: upto.map((p) => [p.hour, p.last]), tone: "c" }, { label: "Mark", points: upto.map((p) => [p.hour, p.mark]), tone: "a" }, { label: "Index", points: upto.map((p) => [p.hour, p.index]), tone: "b" }]}
          xLabel="hour" yLabel="price" fmtY={(v) => num(v / 1000, 1) + "k"} />
        {pays.length > 0 && (
          <table className="fs-table fin-entry">
            <caption>Funding entries (no trades needed)</caption>
            <thead><tr><th>Hour</th><th>Mark</th><th>Debit</th><th>Credit</th><th className="fin-num">USDT</th></tr></thead>
            <tbody>{pays.map((x) => (
              <tr key={x.hour}><td>{x.hour}</td><td>{num(x.mark)}</td>
                <td>{x.amount < 0 ? "Funding expense" : "Venue A:USDT:available"}</td><td>{x.amount < 0 ? "Venue A:USDT:available" : "Funding income"}</td>
                <td className="fin-num">{num(Math.abs(x.amount), 2)}</td></tr>
            ))}</tbody>
          </table>
        )}
        <p className="sim-note">{hour >= 5 && side === 1
          ? hit ? `At hour 5 one large sell order knocked the last price to 52,800 for a moment. Liquidating on last price closed a position whose fair value never got near ${num(liq)}.`
            : "At hour 5 the last price wicked to 52,800, but the mark price, built from the index across several venues, barely moved, so the position survived."
          : "Drag through the day. Funding is paid every 8 hours on the position's value at the mark price, whether or not you traded."}</p>
      </div>
    </div>
  );
};

// ---------- Cost basis ----------
const LESSON_TRADES: Trade[] = [{ side: "buy", qty: 1, price: 60000 }, { side: "buy", qty: 1, price: 64000 }, { side: "sell", qty: 1, price: 66000 }];
export const CostBasis: Sim = ({ api }) => {
  const [trades, setTrades] = useState<Trade[]>(LESSON_TRADES);
  const [price, setPrice] = useState(61000);
  const [mark, setMark] = useState(63000);
  const seen = useRef({ differs: 0, flat: 0 });
  const r: Record<Method, ReturnType<typeof costBasis>> = { wac: costBasis(trades, "wac", mark), fifo: costBasis(trades, "fifo", mark) };
  useEffect(() => {
    if (Math.abs(r.wac.realised - r.fifo.realised) > 0.5) seen.current.differs = 1;
    if (trades.length >= 3 && r.wac.qty < 1e-9 && trades.some((t) => t.side === "sell")) seen.current.flat = 1;
    api.metrics({ differs: seen.current.differs, flat: seen.current.flat, trades: trades.length });
  }, [r, trades, api]);
  const add = (side: "buy" | "sell") => { api.touched(); setTrades([...trades, { side, qty: 1, price }]); };
  const held = r.wac.qty;
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <label className="sim-ctl"><span>Trade price <b>{num(price)}</b></span>
          <input type="range" min={50000} max={70000} step={500} value={price} onChange={(e) => { api.touched(); setPrice(Number(e.target.value)); }} /></label>
        <button type="button" className="button sim-btn" onClick={() => add("buy")}>Buy 1 BTC</button>
        <button type="button" className="button sim-btn" disabled={held < 1 - 1e-9} onClick={() => add("sell")}>Sell 1 BTC</button>
        <button type="button" className="button sim-btn" onClick={() => { api.touched(); setTrades(LESSON_TRADES); }}>Back to the lesson's trades</button>
        <label className="sim-ctl"><span>Mark price now <b>{num(mark)}</b></span>
          <input type="range" min={50000} max={70000} step={500} value={mark} onChange={(e) => { api.touched(); setMark(Number(e.target.value)); }} /></label>
      </div>
      <div className="sim-view">
        <p className="fin-brief">Trades: {trades.map((t, i) => <span key={i}>{i ? ", " : ""}{t.side} 1 at {num(t.price)}</span>)}. Holding {num(held)} BTC.</p>
        <table className="fs-table">
          <thead><tr><th></th><th className="fin-num">Average cost</th><th className="fin-num">FIFO</th></tr></thead>
          <tbody>
            <tr><td>Cost of what's still held</td><td className="fin-num">{held ? num(r.wac.avg) : "–"}</td><td className="fin-num">{held ? r.fifo.lots.map((l) => num(l.price)).join(" + ") : "–"}</td></tr>
            <tr><td>Realised P&L</td><td className="fin-num">{signed(r.wac.realised)}</td><td className="fin-num">{signed(r.fifo.realised)}</td></tr>
            <tr><td>Unrealised P&L at mark</td><td className="fin-num">{signed(r.wac.unrealised)}</td><td className="fin-num">{signed(r.fifo.unrealised)}</td></tr>
            <tr><td><b>Total</b></td><td className="fin-num"><b>{signed(r.wac.realised + r.wac.unrealised)}</b></td><td className="fin-num"><b>{signed(r.fifo.realised + r.fifo.unrealised)}</b></td></tr>
          </tbody>
        </table>
        <p className="sim-note">{held < 1e-9 && trades.length > 1 ? "The position is flat, so both methods agree: every lot has been sold, and the realised total is just sales minus purchases."
          : "The totals always match. The method only decides how much of it counts as realised now and how much waits in the price of what you still hold."}</p>
      </div>
    </div>
  );
};

// ---------- A hedge on two venues ----------
export const Basis: Sim = ({ api }) => {
  const [s, setS] = useState(basisStart);
  const [log, setLog] = useState<string[]>([]);
  const v = basisView(s);
  useEffect(() => {
    api.metrics({ liquidatedFlat: s.liquidated && Math.abs(s.netAtLiq ?? 1) < 1 ? 1 : 0, survived: !s.liquidated && s.step === RALLY.length - 1 ? 1 : 0, step: s.step });
  }, [s, api]);
  const go = (a: BasisAction) => {
    api.touched();
    const n = basisAct(s, a);
    const p = RALLY[n.step];
    const line = a === "topUp" ? `Sent ${num(BASIS.topUp)} USDT from A to B. It's in transit for ${BASIS.transferSteps * 10} minutes.`
      : a === "reduce" ? `Closed half of both legs at ${num(p)}: sold 5 BTC spot on A, bought back 5 BTC perp on B.`
        : n.liquidated && !s.liquidated ? `${num(p)}: Venue B liquidated the short. The 10 BTC on A are now an unhedged long.`
          : `${num(p)}${n.deposited > s.deposited ? `: ${num(n.deposited - s.deposited)} USDT arrived on B` : ""}.`;
    setS(n); setLog([line, ...log].slice(0, 6));
  };
  const transit = s.inTransit.reduce((x, t) => x + t.amount, 0);
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <button type="button" className="button is-primary sim-btn" disabled={s.step >= RALLY.length - 1} onClick={() => go("next")}>Next 10 minutes</button>
        <button type="button" className="button sim-btn" disabled={s.liquidated} onClick={() => go("topUp")}>Send {num(BASIS.topUp)} USDT from A to B</button>
        <button type="button" className="button sim-btn" disabled={s.liquidated || s.qty < BASIS.qty} onClick={() => go("reduce")}>Close half of both legs</button>
        <button type="button" className="button sim-btn" onClick={() => { api.touched(); setS(basisStart()); setLog([]); }}>Start again</button>
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: `BTC price, ${s.step * 10} minutes in`, value: num(v.price) },
          { label: "Venue A: long spot P&L", value: signed(v.spotPnl) },
          { label: "Venue B: short perp P&L", value: signed(v.perpPnl), tone: s.liquidated ? "bad" : "" },
          { label: "Desk P&L, both venues", value: signed(v.net), tone: Math.abs(v.net) < 1 ? "ok" : v.net < 0 ? "bad" : "warn" },
          { label: "Venue B margin used", value: s.liquidated ? "liquidated" : num(v.ratio * 100, 0) + "%", tone: s.liquidated || v.ratio > 0.7 ? "bad" : v.ratio > 0.4 ? "warn" : "" },
          { label: "Venue B liquidation price", value: s.liquidated ? "–" : num(v.liqPrice) },
          { label: "In transit to B", value: num(transit) + " USDT" },
          { label: "Net delta", value: signed(v.delta) + " BTC", tone: v.delta ? "bad" : "ok" },
        ]} />
        {log.length > 0 && <ul className="fin-log">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        <p className="sim-note">{s.liquidated
          ? "The desk made no loss on the rally, but Venue B only sees its own account. It closed the short, kept the margin, and left the desk long 10 BTC on A with no hedge."
          : "Venue A holds 10 BTC and Venue B a 10 BTC short against 60,000 USDT. The rally makes A's gain and B's loss equal, but B's loss is real cash on B, and B's margin runs out."}</p>
      </div>
    </div>
  );
};
