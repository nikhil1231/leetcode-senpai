"use client";
import type { KeyboardEvent } from "react";
import { EDGES, NODES, TABLE_NAMES } from "./data/architecture";
import type { DiagramEdge, DiagramNode } from "./data/types";

// The architecture as one SVG. Every box is a button; `lit` and `litEdges` pick out the parts a scenario step uses
// (the rest dims), `down` marks parts that are failing, `selected` is the box whose details are open.
const W = 1280, H = 600, TOP = 40;
const byId = new Map(NODES.map((n) => [n.id, n]));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function anchor(n: DiagramNode, side: "r" | "l" | "t" | "b", toward: { x: number; y: number }) {
  if (side === "r") return { x: n.x + n.w, y: clamp(toward.y, n.y + 14, n.y + n.h - 14) };
  if (side === "l") return { x: n.x, y: clamp(toward.y, n.y + 14, n.y + n.h - 14) };
  if (side === "t") return { x: clamp(toward.x, n.x + 14, n.x + n.w - 14), y: n.y };
  return { x: clamp(toward.x, n.x + 14, n.x + n.w - 14), y: n.y + n.h };
}

export function edgePath(e: DiagramEdge) {
  const a = byId.get(e.from)!, b = byId.get(e.to)!;
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const fs = e.fromSide ?? (cb.x >= ca.x ? "r" : "l"), ts = e.toSide ?? (cb.x >= ca.x ? "l" : "r");
  const p = anchor(a, fs, cb);
  const q = anchor(b, ts, p);
  const pull = (s: string, pt: { x: number; y: number }, d: number) =>
    s === "r" ? { x: pt.x + d, y: pt.y } : s === "l" ? { x: pt.x - d, y: pt.y } : s === "t" ? { x: pt.x, y: pt.y - d } : { x: pt.x, y: pt.y + d };
  const d = Math.max(36, Math.abs(q.x - p.x) * 0.45, (fs === "t" || fs === "b" || ts === "t" || ts === "b") ? Math.abs(q.y - p.y) * 0.45 : 0);
  const c1 = pull(fs, p, d), c2 = pull(ts, q, d);
  return { d: `M${p.x},${p.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${q.x},${q.y}`, mid: { x: (p.x + 3 * c1.x + 3 * c2.x + q.x) / 8, y: (p.y + 3 * c1.y + 3 * c2.y + q.y) / 8 } };
}

interface Props {
  selected?: string | null;
  lit?: string[];
  litEdges?: string[];
  down?: string[];
  onSelect?: (id: string) => void;
  label?: string;
}

export function Diagram({ selected, lit, litEdges, down = [], onSelect, label = "System architecture" }: Props) {
  const focus = lit && lit.length > 0;
  const isLit = (id: string) => !focus || lit!.includes(id) || down.includes(id);
  const press = (id: string) => (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect?.(id); } };
  const box = (n: DiagramNode) => {
    const cls = ["fz-node", `is-${n.kind ?? "node"}`, isLit(n.id) ? "" : "is-dim", selected === n.id ? "is-selected" : "", down.includes(n.id) ? "is-down" : "", focus && lit!.includes(n.id) ? "is-lit" : ""].filter(Boolean).join(" ");
    const group = n.kind === "group";
    return (
      <g key={n.id} className={cls} role={onSelect ? "button" : undefined} tabIndex={onSelect ? 0 : undefined}
        aria-label={onSelect ? `${n.label}: details` : undefined} onClick={onSelect ? (e) => { e.stopPropagation(); onSelect(n.id); } : undefined} onKeyDown={onSelect ? press(n.id) : undefined}>
        <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={group ? 16 : n.kind === "store" ? 14 : 10} />
        {group ? (
          <>
            <text className="fz-group-label" x={n.x + 14} y={n.y + 22}>{n.label}</text>
            {n.sub && <text className="fz-group-sub" x={n.x + 14} y={n.y + 22} dx={n.label.length * 8.2 + 10}>{n.sub}</text>}
          </>
        ) : n.kind === "store" ? (
          <>
            <text className="fz-label" x={n.x + n.w / 2} y={n.y + 26} textAnchor="middle">{n.label}</text>
            <text className="fz-sub" x={n.x + n.w / 2} y={n.y + 44} textAnchor="middle">{n.sub}</text>
            {TABLE_NAMES.map((t, i) => (
              <g key={t}>
                <rect className={`fz-table ${i >= 5 ? "is-derived" : ""}`} x={n.x + 12} y={n.y + 58 + i * 32} width={n.w - 24} height={26} rx={6} />
                <text className="fz-table-name" x={n.x + 22} y={n.y + 76 + i * 32}>{t}</text>
              </g>
            ))}
          </>
        ) : n.kind === "topic" ? (
          <>
            <text className="fz-label is-mono" x={n.x + 12} y={n.y + 24}>{n.label}</text>
            {(n.sub ?? "").replace(/\|(?=marginAccount)/, "|\n").split("\n").map((line, i) => (
              <text key={line} className="fz-sub is-mono" x={n.x + 12} y={n.y + 44 + i * 16}>{line}</text>
            ))}
            {Array.from({ length: 6 }, (_, i) => (
              <rect key={i} className={`fz-partition ${n.id === "t-fills" && i === 3 ? "is-used" : ""}`} x={n.x + 12 + i * 27} y={n.y + 70} width={22} height={22} rx={4} />
            ))}
          </>
        ) : (
          <>
            <text className="fz-label" x={n.x + 12} y={n.y + (n.h > 60 ? 26 : 22)}>{n.label}</text>
            {n.sub && <text className="fz-sub" x={n.x + 12} y={n.y + (n.h > 60 ? 46 : 40)}>{n.sub}</text>}
          </>
        )}
      </g>
    );
  };
  return (
    <div className="fz-diagram-scroll">
      <svg className="fz-diagram" viewBox={`0 ${TOP} ${W} ${H}`} role="group" aria-label={label}>
        <defs>
          <marker id="fz-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="fz-arrowhead" />
          </marker>
          <marker id="fz-arrow-lit" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="fz-arrowhead is-lit" />
          </marker>
        </defs>
        {NODES.filter((n) => n.kind === "group").map(box)}
        {EDGES.map((e) => {
          const { d, mid } = edgePath(e);
          const on = litEdges?.includes(e.id);
          const dim = focus && !on;
          return (
            <g key={e.id} className={`fz-edge${e.dashed ? " is-dashed" : ""}${on ? " is-lit" : ""}${dim ? " is-dim" : ""}`}>
              <path d={d} markerEnd={on ? "url(#fz-arrow-lit)" : "url(#fz-arrow)"} />
            </g>
          );
        })}
        {NODES.filter((n) => n.kind !== "group").map(box)}
        {EDGES.filter((e) => e.label).map((e) => {
          const { mid } = edgePath(e);
          const dim = focus && !litEdges?.includes(e.id);
          return (
            <g key={e.id} className={`fz-edge-label${dim ? " is-dim" : ""}`} aria-hidden="true">
              <rect x={mid.x - e.label!.length * 3.6 - 6} y={mid.y - 11} width={e.label!.length * 7.2 + 12} height={20} rx={5} />
              <text x={mid.x} y={mid.y + 4} textAnchor="middle">{e.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
