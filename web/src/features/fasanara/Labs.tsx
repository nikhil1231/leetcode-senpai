"use client";
import { useMemo, useState } from "react";
import { breaksSortedByTid, byMillisecond, classify, gaps, opening, positionAt, replay, startOf, type LabFill } from "./chain";
import { LAB_END, LAB_FILLS, LAB_PRESETS, LAB_SNAPSHOTS } from "./data/lab";
import { CodeBlock, SectionTitle } from "./bits";

const fmt = (n: number | null) => (n === null ? "–" : (n > 0 ? "+" : "") + (Math.round(n * 1e5) / 1e5).toString());
const sized = (n: number | null) => (n === null ? "–" : (Math.round(n * 1e5) / 1e5).toString());

function StepChart({ truth, rebuilt, snapshots, watermark, gapsAt }: { truth: { ms: number; size: number }[]; rebuilt: { ms: number; size: number }[]; snapshots: { ms: number; size: number }[]; watermark: number; gapsAt: { after: number; before: number }[] }) {
  const W = 760, H = 250, L = 46, R = 16, T = 16, B = 34;
  const lo = -1, hi = 3.5;
  const x = (ms: number) => L + (ms / LAB_END) * (W - L - R);
  const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const path = (pts: { ms: number; size: number }[]) => {
    if (!pts.length) return "";
    let d = `M${x(pts[0].ms)},${y(pts[0].size)}`;
    for (let i = 1; i < pts.length; i++) d += ` H${x(pts[i].ms)} V${y(pts[i].size)}`;
    return d + ` H${x(LAB_END)}`;
  };
  return (
    <svg className="fz-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="True position, reconstructed position and exchange snapshots over time">
      {[-1, 0, 1, 2, 3].map((v) => (
        <g key={v}>
          <line className={`fz-grid${v === 0 ? " is-zero" : ""}`} x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
          <text className="fz-axis" x={L - 8} y={y(v) + 4} textAnchor="end">{v}</text>
        </g>
      ))}
      {[0, 100, 200, 300, 400, 500, 600].map((ms) => <text key={ms} className="fz-axis" x={x(ms)} y={H - 10} textAnchor="middle">{ms} ms</text>)}
      {gapsAt.map((g) => <rect key={g.before} className="fz-gap-band" x={x(g.after)} y={T} width={x(g.before) - x(g.after)} height={H - T - B} />)}
      <rect className="fz-wm-band" x={L} y={T} width={Math.max(0, x(watermark) - L)} height={H - T - B} />
      <line className="fz-wm-line" x1={x(watermark)} x2={x(watermark)} y1={T} y2={H - B} />
      <path className="fz-line is-truth" d={path(truth)} />
      <path className="fz-line is-rebuilt" d={path(rebuilt)} />
      {snapshots.map((s) => <circle key={s.ms} className="fz-snap" cx={x(s.ms)} cy={y(s.size)} r={5.5} />)}
    </svg>
  );
}

export function ChainLab() {
  const [lost, setLost] = useState<string[]>(["d"]);
  const [watermark, setWatermark] = useState(400);
  const [preset, setPreset] = useState(1);
  const kept = useMemo(() => LAB_FILLS.filter((f) => !lost.includes(f.id)), [lost]);
  const open = opening(kept);
  const found = gaps(kept);
  const truth = replay(LAB_FILLS, opening(LAB_FILLS));
  const rebuilt = replay(kept, open);
  const tidBreaks = breaksSortedByTid(kept);
  const groups = byMillisecond(LAB_FILLS);
  const toggle = (f: LabFill) => { setPreset(-1); setLost(lost.includes(f.id) ? lost.filter((x) => x !== f.id) : [...lost, f.id]); };
  const usePreset = (i: number) => { setPreset(i); setLost(LAB_PRESETS[i].lose); };
  const keptGroups = byMillisecond(kept);
  const startByMs = new Map(keptGroups.map((g) => [g[0].ms, startOf(g)]));

  return (
    <div className="fz-card fz-lab">
      <div className="fz-lab-head">
        <div>
          <div className="fz-kicker">Chain lab</div>
          <h3>Lose fills and watch the reconstruction</h3>
          <p className="fz-muted">One BTC market, nine fills in five milliseconds, listed with Hyperliquid's tids (out of order inside a millisecond). Each fill carries its startPosition. Select a fill to lose it.</p>
        </div>
      </div>
      <div className="fz-presets" role="group" aria-label="Presets">
        {LAB_PRESETS.map((p, i) => <button key={p.label} type="button" className={`fz-filter-chip${preset === i ? " is-active" : ""}`} aria-pressed={preset === i} onClick={() => usePreset(i)}>{p.label}</button>)}
      </div>
      {preset >= 0 && <p className="fz-note">{LAB_PRESETS[preset].note}</p>}
      <div className="fz-ms-row">
        {groups.map((g) => {
          const ms = g[0].ms;
          const start = startByMs.get(ms) ?? null;
          const keptHere = g.filter((f) => !lost.includes(f.id));
          return (
            <div key={ms} className="fz-ms">
              <div className="fz-ms-head"><span>ms {ms}</span><span className={`fz-ms-start${keptHere.length && start === null ? " is-bad" : ""}`}>{keptHere.length ? (start === null ? "no single start" : `starts ${sized(start)}`) : "all lost"}</span></div>
              {g.map((f) => (
                <button key={f.id} type="button" className={`fz-fill${lost.includes(f.id) ? " is-lost" : ""}`} aria-pressed={!lost.includes(f.id)} aria-label={`Fill ${f.id}, size ${fmt(f.size)}, start ${sized(f.before)}${lost.includes(f.id) ? ", lost" : ""}`} onClick={() => toggle(f)}>
                  <span className="fz-fill-id">{f.id}</span>
                  <span className="fz-fill-size">{fmt(f.size)}</span>
                  <span className="fz-fill-meta"><span>start {sized(f.before)}</span><span>tid {f.tid}</span></span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
      <div className="fz-lab-grid">
        <div>
          <StepChart truth={truth} rebuilt={rebuilt} snapshots={LAB_SNAPSHOTS} watermark={watermark} gapsAt={found} />
          <div className="fz-chart-legend">
            <span><i className="is-truth" />true position</span><span><i className="is-rebuilt" />reconstructed from fills held</span><span><i className="is-snap" />exchange snapshot</span><span><i className="is-gap" />where a gap lies</span><span><i className="is-wm" />before the watermark</span>
          </div>
          <label className="fz-slider">
            <span>Watermark at <strong>{watermark} ms</strong></span>
            <input type="range" min={0} max={LAB_END} step={10} value={watermark} onChange={(e) => setWatermark(Number(e.target.value))} />
          </label>
        </div>
        <div className="fz-lab-side">
          <dl className="fz-facts is-tight">
            <div><dt>Opening</dt><dd>{open ? `ms ${open.anchoredAt}, from ${sized(open.size)}` : "none: every position UNKNOWN"}</dd></div>
            <div><dt>Gaps</dt><dd>{found.length ? found.map((g) => `after ms ${g.after}, before ms ${g.before}: expected ${sized(g.expected)}, reported ${sized(g.reported)} (missing ${fmt(g.reported - g.expected)})`).join("; ") : "none"}</dd></div>
            <div><dt>If you sorted by tid</dt><dd>{tidBreaks} false break{tidBreaks === 1 ? "" : "s"} {tidBreaks ? "(the live window gave 760)" : ""}</dd></div>
          </dl>
        </div>
      </div>
      <div className="fz-table-wrap">
        <table className="fz-table">
          <thead><tr><th>Snapshot</th><th>Reported</th><th>Reconstructed</th><th>Status</th><th>Drift</th><th>Drift status</th></tr></thead>
          <tbody>
            {LAB_SNAPSHOTS.map((s) => {
              const p = positionAt(kept, s.ms);
              const drift = p.size === null ? null : s.size - p.size;
              const ds = classify(drift, s.ms, watermark);
              return (
                <tr key={s.ms}>
                  <td>ms {s.ms}</td><td>{sized(s.size)}</td><td>{sized(p.size)}</td>
                  <td><span className={`fz-status is-${p.status.toLowerCase()}`}>{p.status}</span>{p.reason && <span className="fz-muted"> {p.reason}</span>}</td>
                  <td>{drift === null ? "–" : fmt(drift)}</td>
                  <td><span className={`fz-status is-${ds.toLowerCase()}`}>{ds === "UNKNOWN" ? "no drift" : ds}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="fz-muted">Move the watermark: a non-zero drift is PENDING while its snapshot is after the watermark (a fill in transit may still fix it) and becomes a BREAK once the watermark passes it.</p>
    </div>
  );
}

const T0 = "10:05:";
const WM_STEPS: { event: string; call: string; w: string; open: boolean | null; note: string }[] = [
  { event: "Connector starts", call: "observeCheckpoint(10:00:00.000)", w: "10:00:00.000", open: null, note: "The last FillsWatermark read back from the fills topic. W = max(W, checkpoint)." },
  { event: "WebSocket opened", call: `observeStreamOpen(${T0}00.000)`, w: "10:00:00.000", open: false, note: "The gap between the old coverage and the new stream is open. Messages queue on the socket while REST pages are fetched and published; nothing moves W yet." },
  { event: "Backfill finishes; last request at 10:05:03", call: `observeBackfillThrough(${T0}03.000)`, w: "10:04:58.000", open: true, note: "through (03.000) is not before the stream opened (00.000): REST and the stream overlap. W = through − 5 s margin." },
  { event: "Live fill at 10:05:07.250", call: `observeExchangeTime(${T0}07.250)`, w: `${T0}07.249999`, open: true, note: "Gap closed, stream up: W = t − 1 µs. Not t, because more fills from the same millisecond may be in the next message." },
  { event: "Silence for 30 s, stream dropped", call: "observeStreamLoss()", w: `${T0}07.249999`, open: false, note: "W freezes. Snapshots after it are PENDING until coverage is proven again." },
  { event: "Reopened at 10:05:40, backfilled through 10:05:42", call: `observeStreamOpen(${T0}40.000) · observeBackfillThrough(${T0}42.000)`, w: `${T0}37.000`, open: true, note: "Overlap again, so W jumps to 10:05:37. Any snapshot up to then with drift is now a BREAK." },
];

export function WatermarkLab() {
  const [i, setI] = useState(0);
  const s = WM_STEPS[i];
  return (
    <div className="fz-card fz-lab">
      <div className="fz-kicker">Watermark lab</div>
      <h3>StreamCompletenessTracker, call by call</h3>
      <ol className="fz-wm-steps">
        {WM_STEPS.map((x, n) => (
          <li key={x.call} className={n === i ? "is-active" : n < i ? "is-done" : ""}>
            <button type="button" onClick={() => setI(n)} aria-current={n === i ? "step" : undefined}><span>{x.event}</span></button>
          </li>
        ))}
      </ol>
      <div className="fz-wm-panel" aria-live="polite">
        <code className="fz-wm-call">{s.call}</code>
        <div className="fz-wm-state">
          <div><span className="fz-muted">W</span><strong className="fz-mono">{s.w}</strong></div>
          <div><span className="fz-muted">gap</span><strong>{s.open === null ? "no stream yet" : s.open ? "closed" : "open"}</strong></div>
        </div>
        <p>{s.note}</p>
        <div className="fz-step-actions">
          <button type="button" className="button" disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
          <button type="button" className="button is-primary" disabled={i === WM_STEPS.length - 1} onClick={() => setI(i + 1)}>Next call</button>
        </div>
      </div>
    </div>
  );
}

const FIELDS = [
  { k: "dav", label: "Δ account value", hint: "this snapshot's accountValue less the previous one's" },
  { k: "pnl", label: "Realised PnL", hint: "sum of closedPnl of fills in (previous, this]" },
  { k: "fees", label: "Fees", hint: "sum of fees (rebates negative), subtracted" },
  { k: "funding", label: "Funding", hint: "funding cash flows in the interval" },
  { k: "transfers", label: "Transfers", hint: "deposits, withdrawals, sends, class transfers" },
  { k: "upnl", label: "Δ unrealised PnL", hint: "change in the sum of positions' unrealizedPnl" },
] as const;

export function ResidualLab() {
  const [v, setV] = useState<Record<string, number>>({ dav: 412.31, pnl: 380.0, fees: 12.4, funding: -5.1, transfers: 0, upnl: 49.8 });
  const explained = v.pnl - v.fees + v.funding + v.transfers + v.upnl;
  const residual = v.dav - explained;
  const r = (n: number) => (Math.round(n * 1e6) / 1e6).toString();
  return (
    <div className="fz-card fz-lab">
      <div className="fz-kicker">Residual lab</div>
      <h3>One interval of ComponentAccountValueReconciler</h3>
      <p className="fz-muted">Per margin account, between two consecutive snapshots. Events exactly on a boundary belong to the interval they end. Change any number.</p>
      <div className="fz-residual">
        <div className="fz-residual-inputs">
          {FIELDS.map((f) => (
            <label key={f.k} className="fz-field">
              <span>{f.label}<small>{f.hint}</small></span>
              <input type="number" step="0.01" value={v[f.k]} onChange={(e) => setV({ ...v, [f.k]: Number(e.target.value) })} />
            </label>
          ))}
        </div>
        <div className="fz-residual-out">
          <div className="fz-formula">explained = realised PnL − fees + funding + transfers + Δ unrealised PnL</div>
          <div className="fz-big-row"><span>explained</span><strong>{r(explained)}</strong></div>
          <div className="fz-big-row is-residual"><span>residual</span><strong>{r(residual)}</strong></div>
          <p className="fz-muted">Live: 0.012 to 0.164 USDC in total on main over 17 to 43 minutes, about 0.37 on xyz. Quiet intervals were exactly 0.</p>
        </div>
      </div>
      <div className="fz-block">
        <h4>Where the cents come from</h4>
        <ul>
          <li>A fill that partly closes a position: the venue's closedPnl appears to use the displayed entry price, rounded to about six significant figures, while cash moves by the exact cost basis.</li>
          <li>Illustration with the xyz:GOLD constant: if the exact basis were 3758.575634 and the displayed entryPx 3758.57, each unit closed leaves 0.005634 in the residual. The live runs showed exactly that per unit, two hours apart.</li>
          <li>One constant per market and entry price takes xyz from 0.362 to 0.0018. It is explained, not corrected: correcting needs every fill since the position was last flat.</li>
        </ul>
      </div>
    </div>
  );
}

export function AlgorithmsView() {
  return (
    <div className="fz-stack">
      <p className="fz-intro">The three pieces of logic most likely to be probed, as small working models. The chain lab runs a TypeScript copy of MillisecondChain, PositionBeforeChainDetector, the opening rule and WatermarkDriftClassifier, with the same rules as the Java.</p>
      <ChainLab />
      <div className="fz-two">
        <WatermarkLab />
        <div className="fz-card">
          <SectionTitle title="startOf, in Java terms" sub="MillisecondChain.startOf: fills in one millisecond, no order." />
          <CodeBlock text={`ends   = count of (positionBefore + size) per value
starts = each fill's positionBefore
for each start:
  if ends[start] > 0: ends[start] -= 1     // some fill ends here: not the beginning
  else unmatched.add(start)
return unmatched.size() == 1 && oneChain(fills)   // union-find over before → after
       ? Optional.of(unmatched.get(0))
       : Optional.empty()                          // missing fill, cycle, or two chains`} />
          <SectionTitle title="Gap check" sub="PositionBeforeChainDetector, per market" />
          <CodeBlock text={`for each millisecond, in time order:
  start = startOf(fills)
  link  = start present ? (through = ms,      before = start,    after = start + Σsize)
        : prev present  ? (through = prev.ms, before = prev.end, after = prev.end + Σsize)
        : none
  if prev and link and prev.after != link.before:
      gap(after = prev.through, before = link.through,
          expected = prev.after, reported = link.before)
  prev = link   // a fill without positionBefore resets prev to none`} />
        </div>
      </div>
      <ResidualLab />
    </div>
  );
}
