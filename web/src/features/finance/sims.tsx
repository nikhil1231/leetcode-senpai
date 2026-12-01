"use client";
// The Finance lesson widgets: a journal you post to, a venue balance moving between states, a fill's fee and entry,
// and rounding dust over a day of fills. Lessons embed them with a ```sim block; they register with the lesson
// simulator registry (window.SDSims, from legacy/sd-sims.js) like every other course simulator, so lessons, the tutor
// and the simulator hub mount them the same way. The maths lives in models.ts.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  BAL_LABEL, DISCOUNT, FEE_RATES, SCENARIOS, TIERS, accepts, act, assetOf, dec, diff, dust, fmt, invariants, priceFill, startBook, toBtc, totals,
  type Account, type BalAction, type DustMode, type FillInput, type Leg, type Side,
} from "./models";

interface Api { touched(): void; metrics(m: Record<string, number>): void }
interface Cfg { initial?: Record<string, unknown> }
type Sim = (p: { api: Api; cfg: Cfg }) => ReactNode;

const usd = (n: number) => (Math.abs(n) >= 100 ? "$" + Math.round(n).toLocaleString("en-GB") : "$" + n.toFixed(2));

function Stats({ items }: { items: { label: string; value: string; tone?: string }[] }) {
  return <div className="sim-stats">{items.map((s) => <div key={s.label} className={s.tone ? "is-" + s.tone : ""}><b>{s.value}</b><span>{s.label}</span></div>)}</div>;
}
function Select<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <label className="sim-ctl"><span>{label}</span>
      <select value={String(value)} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
    </label>
  );
}
function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <label className="sim-ctl sim-toggle"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>;
}
function Entry({ legs, accounts, caption }: { legs: Leg[]; accounts?: Account[]; caption?: string }) {
  const asset = (l: Leg) => (accounts ? assetOf(accounts, l.account) : l.account.split(":").find((p) => /^[A-Z]{2,5}$/.test(p)) ?? "");
  return (
    <table className="fs-table fin-entry">
      {caption && <caption>{caption}</caption>}
      <thead><tr><th>Account</th><th>Asset</th><th className="fin-num">Debit</th><th className="fin-num">Credit</th></tr></thead>
      <tbody>{legs.map((l, i) => (
        <tr key={i}><td>{l.account}</td><td>{asset(l)}</td><td className="fin-num">{l.side === "Dr" ? fmt(l.amount) : ""}</td><td className="fin-num">{l.side === "Cr" ? fmt(l.amount) : ""}</td></tr>
      ))}</tbody>
    </table>
  );
}

// ---------- Post the entries yourself ----------
interface Draft { account: string; side: Side; amount: string }
const Journal: Sim = ({ api }) => {
  const [sid, setSid] = useState(SCENARIOS[0].id);
  const [drafts, setDrafts] = useState<Record<string, Draft[]>>({});
  const [posted, setPosted] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<{ tone: string; text: string } | null>(null);
  const s = SCENARIOS.find((x) => x.id === sid)!;
  const rows = drafts[sid] ?? [{ account: s.accounts[0].name, side: "Dr", amount: "" }, { account: s.accounts[1].name, side: "Cr", amount: "" }];
  const set = (next: Draft[]) => { api.touched(); setMessage(null); setDrafts({ ...drafts, [sid]: next }); };
  const legs = rows.map((r) => ({ account: r.account, side: r.side, amount: dec(r.amount) ?? -1n }));
  const sums = totals(legs.filter((l) => l.amount > 0n), s.accounts);

  useEffect(() => {
    api.metrics({ sendOk: posted.send ? 1 : 0, arriveOk: posted.arrive ? 1 : 0, buyOk: posted.buy ? 1 : 0, fixOk: posted.fix ? 1 : 0, posted: Object.values(posted).filter(Boolean).length });
  }, [posted, api]);

  const post = () => {
    api.touched();
    if (legs.some((l) => l.amount <= 0n)) return setMessage({ tone: "bad", text: "Every leg needs a positive amount. Debit or credit says the direction." });
    const off = Object.entries(sums).filter(([, t]) => !t.ok);
    if (off.length) return setMessage({ tone: "bad", text: `Rejected by the ledger: ${off.map(([a, t]) => `${a} debits ${fmt(t.dr)}, credits ${fmt(t.cr)}`).join("; ")}. Each asset must balance on its own.` });
    if (accepts(s, legs)) { setPosted({ ...posted, [sid]: true }); return setMessage({ tone: "ok", text: "Posted. It balances in every asset and matches the books." }); }
    const d = diff(legs, s.answers);
    setMessage({ tone: "warn", text: `It balances, so the ledger accepts it, but it doesn't say what happened: ${d.missing} leg${d.missing === 1 ? "" : "s"} missing or wrong, ${d.extra} that shouldn't be there. ${s.hint}` });
  };
  const reveal = () => { api.touched(); set(s.answers[0].map((l) => ({ account: l.account, side: l.side, amount: fmt(l.amount).replaceAll(",", "") }))); setMessage({ tone: "", text: "One accepted answer is filled in. Post it to see it accepted." }); };

  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="What happened" value={sid} options={SCENARIOS.map((x) => [x.id, `${posted[x.id] ? "✓ " : ""}${x.title}`])} onChange={(v) => { setSid(v); setMessage(null); }} />
        <button type="button" className="button sim-btn" onClick={() => set([...rows, { account: s.accounts[0].name, side: "Dr", amount: "" }])}>Add a leg</button>
        <button type="button" className="button is-primary sim-btn" onClick={post}>Post the entry</button>
        <button type="button" className="button sim-btn" onClick={reveal}>Show an answer</button>
      </div>
      <div className="sim-view">
        <p className="fin-brief">{s.brief}</p>
        {s.given && <Entry legs={s.given} accounts={s.accounts} caption="Already in the journal (it can't be edited)" />}
        <table className="fs-table fin-legs">
          <thead><tr><th>Account</th><th>Side</th><th className="fin-num">Amount</th><th><span className="sr-only">Remove</span></th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i}>
              <td><select aria-label={`Leg ${i + 1} account`} value={r.account} onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, account: e.target.value } : x)))}>
                {s.accounts.map((a) => <option key={a.name} value={a.name}>{a.name}</option>)}</select></td>
              <td><select aria-label={`Leg ${i + 1} side`} value={r.side} onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, side: e.target.value as Side } : x)))}>
                <option value="Dr">Debit</option><option value="Cr">Credit</option></select></td>
              <td><input aria-label={`Leg ${i + 1} amount (${assetOf(s.accounts, r.account)})`} inputMode="decimal" value={r.amount} placeholder={assetOf(s.accounts, r.account)}
                onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} /></td>
              <td><button type="button" className="fin-x" aria-label={`Remove leg ${i + 1}`} disabled={rows.length <= 2} onClick={() => set(rows.filter((_, j) => j !== i))}>×</button></td>
            </tr>
          ))}</tbody>
        </table>
        <Stats items={Object.entries(sums).map(([a, t]) => ({ label: `${a}: debits − credits`, value: fmt(t.dr - t.cr), tone: t.ok ? "ok" : "bad" }))} />
        {message && <p className={`fin-verdict ${message.tone ? "is-" + message.tone : ""}`} role="status">{message.text}</p>}
      </div>
    </div>
  );
};

// ---------- Move money between states ----------
const ACTIONS: BalAction[] = ["place", "fillHalf", "cancel", "withdraw", "arrive", "borrow", "repay"];
const Balances: Sim = ({ api }) => {
  const [s, setS] = useState(startBook);
  const [checked, setChecked] = useState(false);
  const [seen, setSeen] = useState({ cancelled: 0, inTransit: 0, caught: 0, rejected: 0 });
  const checks = invariants(s);
  useEffect(() => { api.metrics({ cancelled: seen.cancelled, inTransitSeen: seen.inTransit, caughtStale: seen.caught, rejected: seen.rejected }); }, [seen, api]);
  const run = (a: BalAction) => {
    api.touched(); setChecked(false);
    const next = act(s, a), last = next.log.at(-1)!;
    setS(next);
    setSeen((x) => ({ ...x, cancelled: x.cancelled + (a === "cancel" && !last.error && !s.staleBug ? 1 : 0), inTransit: x.inTransit || (next.ledger.inTransit > 0n ? 1 : 0), rejected: x.rejected + (last.error ? 1 : 0) }));
  };
  const check = () => { api.touched(); setChecked(true); if (s.staleBug && checks.some((c) => !c.ok)) setSeen((x) => ({ ...x, caught: 1 })); };
  const L = s.ledger, last = s.log.at(-1);
  const v = (d: bigint) => fmt(d);
  return (
    <div className="sim-body">
      <div className="sim-controls">
        {ACTIONS.map((a) => <button key={a} type="button" className="button sim-btn" onClick={() => run(a)}>{BAL_LABEL[a]}</button>)}
        <Toggle label="Bug: the ledger drops cancel events" value={s.staleBug} onChange={(b) => { api.touched(); setS({ ...s, staleBug: b }); }} />
        <button type="button" className="button is-primary sim-btn" onClick={check}>Check against the venue</button>
        <button type="button" className="button sim-btn" onClick={() => { api.touched(); setS(startBook()); setChecked(false); }}>Start again</button>
      </div>
      <div className="sim-view">
        <table className="fs-table fin-states">
          <thead><tr><th>Ledger</th><th className="fin-num">Available</th><th className="fin-num">Locked</th><th className="fin-num">Borrowed</th><th className="fin-num">Equity</th></tr></thead>
          <tbody>
            <tr><td>Venue A · USDT</td><td className="fin-num">{v(L.usdt.available)}</td><td className="fin-num">{v(L.usdt.locked)}</td><td className="fin-num">{v(L.usdt.borrowed)}</td><td className="fin-num">{v(L.usdt.available + L.usdt.locked - L.usdt.borrowed)}</td></tr>
            <tr><td>Venue A · BTC</td><td className="fin-num">{v(L.btc.available)}</td><td className="fin-num">0</td><td className="fin-num">0</td><td className="fin-num">{v(L.btc.available)}</td></tr>
            <tr className={L.inTransit > 0n ? "fin-hot" : ""}><td>In transit · USDT</td><td className="fin-num" colSpan={4}>{v(L.inTransit)}{L.inTransit > 0n ? " (at no venue)" : ""}</td></tr>
            <tr><td>Venue B · USDT</td><td className="fin-num">{v(L.venueB)}</td><td className="fin-num">0</td><td className="fin-num">0</td><td className="fin-num">{v(L.venueB)}</td></tr>
          </tbody>
        </table>
        <p className="sim-note">Open order: {L.order ? `buy ${fmt(L.order.qty)} BTC at ${fmt(L.order.price)}, ${fmt(L.order.filled)} filled` : "none"}. Network fees paid: {v(L.fees)} USDT.</p>
        {last && (last.error ? <p className="fin-verdict is-bad" role="status">{last.error}</p>
          : <>{last.legs.length > 0 && <Entry legs={last.legs} caption={`Posted: ${last.action}`} />}{last.note && <p className="fin-verdict" role="status">{last.note}</p>}</>)}
        {checked && (
          <div className="fin-checks" role="status">
            {checks.map((c) => <p key={c.label} className={c.ok ? "is-ok" : "is-bad"}>{c.ok ? "✓" : "✗"} {c.label} <span>{c.detail}</span></p>)}
            {checks.some((c) => !c.ok) && <p className="sim-note">The venue released the lock and the ledger didn't hear about it. Available is understated, so strategies are told they can't afford trades they can.</p>}
          </div>
        )}
      </div>
    </div>
  );
};

// ---------- Price a fill ----------
const Fees: Sim = ({ api }) => {
  const [f, setF] = useState<FillInput>({ side: "buy", liquidity: "taker", tier: 0, feeIn: "received", qty: "1", price: "60000", tokenPrice: "600" });
  const set = <K extends keyof FillInput>(k: K) => (v: FillInput[K]) => { api.touched(); setF({ ...f, [k]: v }); };
  const r = useMemo(() => priceFill(f), [f]);
  useEffect(() => {
    api.metrics({ rebate: r.rebate ? 1 : 0, thirdAsset: f.feeIn === "token" && f.liquidity === "taker" && f.side === "buy" ? 1 : 0,
      baseFee: f.side === "buy" && f.feeIn === "received" && !r.rebate ? 1 : 0, tier: f.tier });
  }, [r, f, api]);
  const pct = fmt(r.pct, 4) + "%";
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <Select label="Side" value={f.side} options={[["buy", "Buy 1 BTC"], ["sell", "Sell 1 BTC"]]} onChange={set("side")} />
        <Select label="Liquidity" value={f.liquidity} options={[["maker", "Maker (order was resting)"], ["taker", "Taker (order crossed the book)"]]} onChange={set("liquidity")} />
        <Select label="Fee tier" value={f.tier} options={TIERS.map((t, i) => [i, t.label])} onChange={set("tier")} />
        <Select label="Fee charged in" value={f.feeIn} options={[["received", "The asset you receive"], ["paid", "The asset you pay with"], ["token", `The venue token VT (${Number(DISCOUNT) * 100}% off)`]]} onChange={set("feeIn")} />
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: `${f.liquidity === "maker" ? "Maker" : "Taker"} rate at this tier`, value: pct, tone: r.rebate ? "ok" : "" },
          { label: r.rebate ? "Rebate you're paid" : "Fee", value: `${fmt(r.rebate ? -r.feeAmt : r.feeAmt, 8)} ${r.feeAsset}`, tone: r.rebate ? "ok" : "" },
          { label: "You receive", value: `${fmt(r.received, 8)} ${r.recvAsset}` },
          { label: "You pay", value: `${fmt(r.paid, 8)} ${r.paidAsset}` },
          { label: "Effective price", value: fmt(r.effective, 2) + " USDT" },
        ]} />
        <Entry legs={r.legs} accounts={r.accounts} caption="The fill's journal entry" />
        <p className="sim-note">{r.rebate ? "At this tier the venue pays makers. The rebate is revenue, credited in USDT, and the token discount doesn't apply."
          : f.feeIn === "token" ? `The fee is ${fmt(r.feeQuote, 2)} USDT after the discount, charged as ${fmt(r.feeAmt, 8)} VT at 600 USDT each, so the entry moves three assets, and each balances on its own.`
            : f.feeIn === "received" ? `The fee comes out of what you receive, so you get ${fmt(r.received, 8)} ${r.recvAsset}, not ${fmt(f.side === "buy" ? dec(f.qty)! : r.notional, 8)}.`
              : "The fee is added to what you pay, so the venue takes slightly more than the trade's value."}</p>
      </div>
    </div>
  );
};

// ---------- Where the dust comes from ----------
const Dust: Sim = ({ api }) => {
  const [fills, setFills] = useState(1_000_000);
  const [rate, setRate] = useState("0.075");
  const [mode, setMode] = useState<DustMode>("exact");
  const [floats, setFloats] = useState(false);
  const r = useMemo(() => dust({ fills, rate, mode, floats, price: 60000 }), [fills, rate, mode, floats]);
  useEffect(() => { api.metrics({ driftUsd: r.driftUsd, driftSat: r.driftSat, fills, floatErr: r.floatErr > 0 ? 1 : 0 }); }, [r, fills, api]);
  const touch = <T,>(f: (v: T) => void) => (v: T) => { api.touched(); f(v); };
  return (
    <div className="sim-body">
      <div className="sim-controls">
        <label className="sim-ctl"><span>Fills a day <b>{fills.toLocaleString("en-GB")}</b></span>
          <input type="range" min={3} max={6.3} step={0.01} value={Math.log10(fills)} onChange={(e) => touch(setFills)(Math.round(10 ** Number(e.target.value)))} /></label>
        <Select label="Fee rate" value={rate} options={FEE_RATES.map((x) => [x.id, x.label])} onChange={touch(setRate)} />
        <Select label="The ledger's fee for each fill" value={mode} options={[["reported", "The fee the venue reported"], ["exact", "Computed at full precision"], ["halfup", "Computed, rounded half up to 8 places"]]} onChange={touch(setMode)} />
        <Toggle label="Store amounts as binary floats" value={floats} onChange={touch(setFloats)} />
      </div>
      <div className="sim-view">
        <Stats items={[
          { label: "Fees the venue charged", value: toBtc(r.venueSat) + " BTC" },
          { label: "Fees in the ledger", value: (r.ledgerSat / 1e8).toFixed(floats ? 12 : 8) + " BTC" },
          { label: "Difference", value: `${r.driftSat === 0 ? "0" : r.driftSat.toLocaleString("en-GB", { maximumFractionDigits: 4 })} sat`, tone: r.driftSat === 0 ? "ok" : Math.abs(r.driftUsd) > 100 ? "bad" : "warn" },
          { label: "Difference a day at 60,000 USDT", value: usd(r.driftUsd), tone: r.driftSat === 0 ? "ok" : Math.abs(r.driftUsd) > 100 ? "bad" : "warn" },
          { label: "Over a year", value: usd(r.driftUsd * 365) },
        ]} />
        <p className="sim-note">
          {r.exactFee ? "At 0.1% on quantities in steps of 0.00001 BTC, every fee is a whole number of satoshis, so there's nothing to round. Pick a discounted rate to see dust appear."
            : mode === "reported" ? "The ledger posts what the venue charged, so it matches by construction."
              : mode === "exact" ? "Each fee has more decimal places than BTC. The venue truncates; the ledger keeps the fraction, about half a satoshi a fill, always in the same direction."
                : "Rounding half up and truncating disagree on about half of all fills, by one satoshi each time, always in the same direction."}
          {floats && ` Stored as doubles, the running total is off from the exact one by ${r.floatErr.toExponential(1)} BTC: small, but "equal" no longer means equal, and every check needs a tolerance.`}
        </p>
      </div>
    </div>
  );
};

// ---------- Registration ----------
const SIMS: Record<string, Sim> = {};
const reg = (name: string, sim: Sim) => { SIMS[name] = sim; };
reg("journal", Journal);
reg("balances", Balances);
reg("fees", Fees);
reg("dust", Dust);

/** Adds the Finance widgets to the lesson simulator registry. Called once the legacy modules have loaded. */
export function registerFinanceSims() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reg = (window as any).SDSims?.register;
  if (!reg) return;
  for (const [name, Comp] of Object.entries(SIMS)) {
    reg(name, (el: HTMLElement, cfg: Cfg, api: Api) => {
      const root = createRoot(el);
      root.render(<Comp api={api} cfg={cfg || {}} />);
      return { destroy() { root.unmount(); } };
    });
  }
}
