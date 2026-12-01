"use client";
// Shared pieces of the Finance widgets: stat tiles, controls, a journal-entry table and a small line chart.
import type { ReactNode } from "react";
import { assetOf, fmt, type Account, type Leg } from "./models";

export interface Api { touched(): void; metrics(m: Record<string, number>): void }
export interface Cfg { initial?: Record<string, unknown> }
export type Sim = (p: { api: Api; cfg: Cfg }) => ReactNode;

export const usd = (n: number) => (Math.abs(n) >= 100 ? "$" + Math.round(n).toLocaleString("en-GB") : "$" + n.toFixed(2));

export function Stats({ items }: { items: { label: string; value: string; tone?: string }[] }) {
  return <div className="sim-stats">{items.map((s) => <div key={s.label} className={s.tone ? "is-" + s.tone : ""}><b>{s.value}</b><span>{s.label}</span></div>)}</div>;
}
export function Select<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <label className="sim-ctl"><span>{label}</span>
      <select value={String(value)} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
    </label>
  );
}
export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <label className="sim-ctl sim-toggle"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>;
}
export function Entry({ legs, accounts, caption }: { legs: Leg[]; accounts?: Account[]; caption?: string }) {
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

export interface Series { label: string; points: [number, number][]; tone?: "a" | "b" | "c" }
/** A plain line chart: x and y ranges from the data, an optional vertical marker and horizontal reference line. */
export function LineChart({ series, x, y, markX, refY, xLabel, yLabel, fmtX = String, fmtY = String }: {
  series: Series[]; x: [number, number]; y: [number, number]; markX?: number; refY?: number; xLabel: string; yLabel: string;
  fmtX?: (v: number) => string; fmtY?: (v: number) => string;
}) {
  const W = 520, H = 200, L = 56, B = 26, T = 8, R = 8;
  const sx = (v: number) => L + ((v - x[0]) / (x[1] - x[0])) * (W - L - R);
  const sy = (v: number) => T + (1 - (v - y[0]) / (y[1] - y[0])) * (H - T - B);
  const ticks = (lo: number, hi: number) => [0, 0.5, 1].map((f) => lo + f * (hi - lo));
  return (
    <figure className="fin-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${yLabel} against ${xLabel}`}>
        {ticks(...y).map((v) => <g key={"y" + v}><line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="fin-grid" /><text x={L - 6} y={sy(v) + 4} textAnchor="end">{fmtY(v)}</text></g>)}
        {ticks(...x).map((v) => <text key={"x" + v} x={sx(v)} y={H - 8} textAnchor="middle">{fmtX(v)}</text>)}
        {refY !== undefined && refY >= y[0] && refY <= y[1] && <line x1={L} x2={W - R} y1={sy(refY)} y2={sy(refY)} className="fin-ref" />}
        {series.map((s) => <polyline key={s.label} className={"fin-line is-" + (s.tone ?? "a")} fill="none" points={s.points.map(([a, b]) => `${sx(a)},${sy(Math.max(y[0], Math.min(y[1], b)))}`).join(" ")} />)}
        {markX !== undefined && <line x1={sx(markX)} x2={sx(markX)} y1={T} y2={H - B} className="fin-mark" />}
      </svg>
      <figcaption>{series.map((s) => <span key={s.label} className={"is-" + (s.tone ?? "a")}>{s.label}</span>)}<em>{yLabel} against {xLabel}</em></figcaption>
    </figure>
  );
}

export const num = (n: number, places = 0) => n.toLocaleString("en-GB", { minimumFractionDigits: places, maximumFractionDigits: places });
export const signed = (n: number, places = 0) => (n > 0 ? "+" : n < 0 ? "−" : "") + num(Math.abs(n), places);
export const money = (n: number, sign = true) => (n < 0 ? "−" : sign && n > 0 ? "+" : "") + "$" + num(Math.abs(n));
