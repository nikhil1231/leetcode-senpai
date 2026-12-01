"use client";
// Module 4 widgets: exposure to a failing venue with and without off-exchange settlement, a deposit credited before a
// reorg, soft reconciliation checks over an hour, and triage of a 50,000 USDT break. Maths in custody.ts.
import { useEffect, useRef, useState } from "react";
import { BREAK_KINDS, BREAK_TOTAL, CHAINS, CYCLES, FINDINGS, OES, deposit, oesExposure, softRecon, triage, type BreakKind } from "./custody";
import { Select, Stats, Toggle, num, signed, type Sim } from "./ui";

const m = (n: number) => "$" + (n >= 1e6 ? num(n / 1e6, 1) + "m" : num(n));

// ---------- Off-exchange settlement ----------
export const Oes: Sim = ({ api }) => {
  const [share, setShare] = useState(0);
  const [cycle, setCycle] = useState(24);
  const [failed, setFailed] = useState(false);
  const seen = useRef({ low: 0 });
  const r = oesExposure(share / 100, cycle);
  useEffect(() => {
    if (failed && share >= 90 && cycle <= 8) seen.current.low = 1;
    api.metrics({ failedWithOes: seen.current.low, share, cycle, failed: failed ? 1 : 0 });
  }, [share, cycle, failed]);   // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <label className="sim-ctl"><span>Held through OES <b>{share}%</b> of {m(OES.capital)}</span>
          <input type="range" min={0} max={100} step={5} value={share} onChange={(e) => { api.touched(); setShare(Number(e.target.value)); }} /></label>
        <Select label="Settlement with the custodian" value={cycle} options={CYCLES} onChange={(v) => { api.touched(); setCycle(v); }} />
        <Toggle label="The venue stops withdrawals" value={failed} onChange={(v) => { api.touched(); setFailed(v); }} />
      </div>
      <div className="sim-view">
        <table className="fs-table">
          <thead><tr><th>Where Kestrel's money is</th><th>Ledger account</th><th className="fin-num">Amount</th><th>If the venue fails</th></tr></thead>
          <tbody>
            <tr><td>Deposited at the venue</td><td>Venue A:USDT</td><td className="fin-num">{m(r.direct)}</td><td>{failed ? "Frozen, a claim in insolvency" : "At risk"}</td></tr>
            <tr><td>At the custodian, pledged to the venue</td><td>Custodian:USDT (pledged)</td><td className="fin-num">{m(r.viaOes)}</td><td>{failed ? "Released back by the custodian" : "Safe"}</td></tr>
            <tr><td>Profit made on the venue, not yet settled</td><td>Unsettled P&L:Venue A</td><td className="fin-num">up to {m(r.unsettled)}</td><td>{failed ? "Lost or a claim" : "At risk until settled"}</td></tr>
          </tbody>
        </table>
        <Stats items={[
          { label: "Worst case lost if the venue fails", value: m(r.worst), tone: failed ? (r.worst > 5e6 ? "bad" : "warn") : "" },
          { label: "Share of capital", value: num((r.worst / OES.capital) * 100, 1) + "%" },
          { label: "Trading credit on the venue", value: m(OES.capital) },
        ]} />
        <p className="sim-note">{share === 0 ? "Everything sits in the venue's wallets. If it freezes withdrawals, Kestrel becomes one of its creditors."
          : `The venue mirrors ${m(r.viaOes)} as trading credit while the assets stay in a segregated account at the custodian. What remains at risk is the deposit left on the venue and the profit made since the last settlement: ${m(OES.dailyPnl)} a day here.`}</p>
      </div>
    </div>
  );
};

// ---------- Confirmations and reorgs ----------
export const Finality: Sim = ({ api }) => {
  const [cid, setCid] = useState("btc");
  const chain = CHAINS.find((c) => c.id === cid)!;
  const [threshold, setThreshold] = useState(1);
  const [depth, setDepth] = useState(0);
  const seen = useRef({ undone: 0, safe: 0 });
  const r = deposit(chain, threshold, depth);
  useEffect(() => {
    if (r.undone) seen.current.undone = 1;
    if (depth > 0 && !r.undone && r.reorgPossible) seen.current.safe = 1;
    api.metrics({ undone: seen.current.undone, safeThrough: seen.current.safe, minutes: r.minutes });
  }, [r, depth]);   // eslint-disable-line react-hooks/exhaustive-deps
  const max = chain.finalAt ? chain.finalAt + 6 : 8;
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Chain" value={cid} options={CHAINS.map((c) => [c.id, c.label])} onChange={(v) => { api.touched(); setCid(v); setThreshold(1); setDepth(0); }} />
        <label className="sim-ctl"><span>Credit after <b>{threshold}</b> confirmation{threshold === 1 ? "" : "s"}</span>
          <input type="range" min={1} max={max} step={1} value={threshold} onChange={(e) => { api.touched(); setThreshold(Number(e.target.value)); }} /></label>
        <label className="sim-ctl"><span>Then a reorg replaces the last <b>{depth}</b> block{depth === 1 ? "" : "s"}</span>
          <input type="range" min={0} max={max} step={1} value={depth} onChange={(e) => { api.touched(); setDepth(Number(e.target.value)); }} /></label>
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "Time to credit", value: r.minutes < 1 ? num(r.minutes * 60) + " s" : num(r.minutes, 1) + " min" },
          { label: chain.finalAt ? `Final after ${chain.finalAt} blocks` : "Finality", value: chain.finalAt ? num((chain.finalAt * chain.blockSec) / 60, 1) + " min" : "probabilistic" },
          { label: "Usual venue threshold", value: String(chain.usual) },
          { label: "Deposit", value: depth === 0 ? "credited" : r.undone ? "undone by the reorg" : "still in the chain", tone: depth === 0 ? "" : r.undone ? "bad" : "ok" },
        ]} />
        {r.undone ? (
          <table className="fs-table fin-entry">
            <caption>The reversal the ledger has to post</caption>
            <thead><tr><th>Account</th><th className="fin-num">Debit</th><th className="fin-num">Credit</th></tr></thead>
            <tbody>
              <tr><td>Deposits reversed (receivable from the sender)</td><td className="fin-num">250,000</td><td></td></tr>
              <tr><td>Venue A:USDT:available</td><td></td><td className="fin-num">250,000</td></tr>
            </tbody>
          </table>
        ) : null}
        <p className="sim-note">{!r.reorgPossible ? `Past ${chain.finalAt} blocks the chain has finalised: undoing it would need validators to lose a large stake, so a reorg that deep is not expected.`
          : r.undone ? "The block holding the deposit was replaced, so the 250,000 USDT the desk already spent never arrived. The ledger must reverse the credit and the venue may leave the account negative."
            : depth > 0 ? "The reorg replaced blocks after the deposit's, so the deposit is still in the chain."
              : "A deposit becomes safer with each block on top of it. Pick a deeper reorg to see what crediting too early costs."}</p>
      </div>
    </div>
  );
};

// ---------- Soft reconciliation ----------
export const Recon: Sim = ({ api }) => {
  const [tolerance, setTolerance] = useState(0);
  const [persist, setPersist] = useState(1);
  const r = softRecon(tolerance, persist);
  useEffect(() => { api.metrics({ falseAlarms: r.falseAlarms, caught: r.caught ? 1 : 0, quiet: !r.falseAlarms && r.caught ? 1 : 0 }); }, [r, api]);
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Ignore differences up to" value={tolerance} options={[[0, "0 USDT"], [100, "100 USDT"], [1000, "1,000 USDT"]]} onChange={(v) => { api.touched(); setTolerance(v); }} />
        <Select label="Alert when it persists for" value={persist} options={[[1, "1 snapshot"], [2, "2 snapshots in a row"], [3, "3 snapshots in a row"]]} onChange={(v) => { api.touched(); setPersist(v); }} />
      </div>
      <div className="sim-view">
        <p className="fin-brief">Every 5 minutes the checker compares Venue A's USDT balance with the ledger's.</p>
        <table className="fs-table">
          <thead><tr><th>Minute</th><th className="fin-num">Venue minus ledger</th><th>Cause</th><th>Alert</th></tr></thead>
          <tbody>{r.rows.map((x) => (
            <tr key={x.t} className={x.alert ? (x.real ? "fin-ok" : "fin-bad") : ""}>
              <td>{x.t}</td><td className="fin-num">{x.diff ? signed(x.diff) : "0"}</td>
              <td>{x.diff === 0 ? "" : !x.real ? "Event in flight" : x.diff === -480 ? "Missing funding" : "Missing funding, plus an event in flight"}</td>
              <td>{x.alert ? (x.real ? "Alert: real break" : "Alert: false alarm") : ""}</td>
            </tr>
          ))}</tbody>
        </table>
        <Stats items={[
          { label: "False alarms", value: String(r.falseAlarms), tone: r.falseAlarms ? "bad" : "ok" },
          { label: "Missing funding caught", value: r.caught ? "yes" : "no", tone: r.caught ? "ok" : "bad" },
        ]} />
        <p className="sim-note">Events reach the venue's balance and the ledger a moment apart, so a snapshot taken in between shows a difference that clears by itself. A missing event never clears. Waiting for persistence filters timing; a tolerance hides small real breaks.</p>
      </div>
    </div>
  );
};

// ---------- Triage of a break ----------
export const Breaks: Sim = ({ api }) => {
  const [answers, setAnswers] = useState<Record<string, BreakKind | undefined>>({});
  const r = triage(answers);
  useEffect(() => { api.metrics({ residual: r.residual, right: r.right, wrong: r.wrong }); }, [r, api]);
  return (
    <div className="sim-body fin-wide">
      <div className="sim-view">
        <Stats items={[
          { label: "Difference", value: num(BREAK_TOTAL) + " USDT" },
          { label: "Explained", value: num(r.explained) + " USDT", tone: r.explained ? "ok" : "" },
          { label: "Still unexplained", value: num(r.residual) + " USDT", tone: r.residual ? "warn" : "ok" },
        ]} />
        <div className="fin-findings">{FINDINGS.map((f) => {
          const a = answers[f.id], ok = a === f.kind;
          return (
            <div key={f.id} className={"fin-finding" + (a ? (ok ? " is-ok" : " is-bad") : "")}>
              <p><b>{num(f.amount)} USDT</b> {f.text}</p>
              <Select label="Kind of break" value={a ?? ""} options={[["", "Choose"], ...BREAK_KINDS] as [string, string][]} onChange={(v) => { api.touched(); setAnswers({ ...answers, [f.id]: (v || undefined) as BreakKind | undefined }); }} />
              {a && <p className="fin-fix">{ok ? f.fix : "Not quite. Think about whether the event is missing, late, mis-sized or changed by the venue."}</p>}
            </div>
          );
        })}</div>
      </div>
    </div>
  );
};
