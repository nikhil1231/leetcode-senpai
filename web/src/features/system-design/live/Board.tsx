"use client";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { LegacyMount } from "@/legacy/LegacyStage";
import { BOARD_H, BOARD_W, draw, hits, inkHash, simplify, snapshot, type Line, type Shape, type Stroke } from "./ink";

// The live interview board: the design builder's canvas (components you drag in and connect) with a layer of ink on
// top. A pen always writes; with "Pen" on, the mouse and finger write too, otherwise they drag components as usual.
// The pen's eraser end (or the eraser tool) rubs out whole strokes. Ink lives in board coordinates, inside the
// builder's zoomed canvas, so it pans and zooms with the components.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const NODE_W = 136, NODE_H = 62;

export interface BoardNode { id: string; label: string; name?: string; cfg?: Record<string, unknown> }
export interface BoardState { nodes: BoardNode[]; edges: { from: string; to: string; label?: string }[] }
export interface BoardApi {
  state: () => BoardState;
  graph: () => Any;
  strokes: () => Stroke[];
  hash: () => string;
  png: () => string | null;
}
export type Tool = "pen" | "accent" | "erase";

const colourOf = (token: string) => {
  const css = getComputedStyle(document.body);
  return (token === "accent" ? css.getPropertyValue("--accent") : css.getPropertyValue("--text")).trim() || "#e9ecf3";
};

export function Board({ id, initial, initialStrokes, readOnly, penAll, tool, handle, onChange }: {
  id: string; initial: Any; initialStrokes: Stroke[]; readOnly?: boolean; penAll: boolean; tool: Tool;
  handle: MutableRefObject<BoardApi | null>; onChange: (what: "board" | "ink") => void;
}) {
  const live = useRef({ penAll, tool, onChange });
  live.current = { penAll, tool, onChange };
  const [, setTheme] = useState(0);
  const repaint = useRef<() => void>(() => {});
  // The ink follows the theme: repaint when the body's theme or section changes.
  useEffect(() => {
    const mo = new MutationObserver(() => { repaint.current(); setTheme((t) => t + 1); });
    mo.observe(document.body, { attributes: true, attributeFilter: ["data-theme", "data-section", "class"] });
    return () => mo.disconnect();
  }, []);

  return (
    <LegacyMount className="sl-board" deps={[id]} fallback={<div className="tr-loading">Loading the board…</div>}
      open={async (el) => {
        const b = (window as Any).SDBuilder.mount(el, { mode: "live", storageKey: `sd-live:${id}`, initial: initial?.nodes ? initial : undefined,
          onChange: () => live.current.onChange("board") });
        await b.ready;
        const canvasEl = el.querySelector("[data-canvas]") as HTMLElement | null, stage = el.querySelector("[data-stage]") as HTMLElement | null;
        if (!canvasEl || !stage) return () => b.destroy();
        if (readOnly) el.classList.add("is-readonly");

        // ---- the ink layer ----
        let strokes: Stroke[] = (initialStrokes || []).map((s) => ({ ...s, p: [...s.p] }));
        const undo: Stroke[][] = [];
        const ink = document.createElement("canvas");
        ink.className = "sl-ink";
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        ink.width = BOARD_W * dpr; ink.height = BOARD_H * dpr;
        ink.style.width = BOARD_W + "px"; ink.style.height = BOARD_H + "px";
        canvasEl.appendChild(ink);
        const ctx = ink.getContext("2d")!;
        const paint = () => { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, BOARD_W, BOARD_H); draw(ctx, strokes, colourOf); };
        repaint.current = paint;
        paint();

        const at = (e: PointerEvent): [number, number] => {
          const r = canvasEl.getBoundingClientRect(), k = r.width / BOARD_W || 1;
          return [Math.round((e.clientX - r.left) / k), Math.round((e.clientY - r.top) / k)];
        };
        const pressure = (e: PointerEvent) => Math.round((e.pointerType === "mouse" || !e.pressure ? 0.5 : e.pressure) * 100);
        let active: { id: number; erase: boolean; stroke: Stroke | null; changed: boolean } | null = null;
        const erasing = (e: PointerEvent) => e.button === 5 || (e.buttons & 32) !== 0 || live.current.tool === "erase";
        const erase = (e: PointerEvent) => {
          const [x, y] = at(e), before = strokes.length;
          strokes = strokes.filter((s) => !hits(s, x, y, 8));
          if (strokes.length !== before) { active!.changed = true; paint(); }
        };

        const down = (e: PointerEvent) => {
          if (readOnly || active) return;
          if (!(e.pointerType === "pen" || live.current.penAll)) return;
          if ((e.target as HTMLElement).closest("input,textarea,select,button")) return;
          e.stopPropagation(); e.preventDefault();
          stage.setPointerCapture?.(e.pointerId);
          undo.push(strokes); if (undo.length > 50) undo.shift();
          strokes = [...strokes];
          active = { id: e.pointerId, erase: erasing(e), stroke: null, changed: false };
          if (active.erase) { erase(e); return; }
          const [x, y] = at(e), tool = live.current.tool;
          active.stroke = { c: tool === "accent" ? "accent" : "ink", w: 3, p: [x, y, pressure(e)] };
          strokes.push(active.stroke); active.changed = true; paint();
        };
        const move = (e: PointerEvent) => {
          if (!active || e.pointerId !== active.id) return;
          e.stopPropagation(); e.preventDefault();
          if (active.erase) { erase(e); return; }
          const s = active.stroke!;
          for (const ev of (e.getCoalescedEvents?.() || [e])) {
            const [x, y] = at(ev), n = s.p.length;
            if (Math.abs(x - s.p[n - 3]) + Math.abs(y - s.p[n - 2]) < 2) continue;
            const [px, py, pp] = s.p.slice(n - 3);
            s.p.push(x, y, pressure(ev));
            draw(ctx, [{ c: s.c, w: s.w, p: [px, py, pp, x, y, pressure(ev)] }], colourOf);
          }
        };
        const up = (e: PointerEvent) => {
          if (!active || e.pointerId !== active.id) return;
          e.stopPropagation();
          if (active.stroke) active.stroke.p = simplify(active.stroke.p);
          const changed = active.changed;
          active = null;
          if (!changed) undo.pop();
          paint();
          if (changed) live.current.onChange("ink");
        };
        const key = (e: KeyboardEvent) => {
          if (readOnly || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || !live.current.penAll) return;
          if ((e.target as HTMLElement).closest?.("input,textarea,select")) return;
          const prev = undo.pop();
          if (prev) { e.stopPropagation(); e.preventDefault(); strokes = prev; paint(); live.current.onChange("ink"); }
        };
        stage.addEventListener("pointerdown", down, true);
        stage.addEventListener("pointermove", move, true);
        stage.addEventListener("pointerup", up, true);
        stage.addEventListener("pointercancel", up, true);
        el.addEventListener("keydown", key, true);
        // Clearing the ink is a toolbar action the page asks for through the handle's strokes; see `clearInk`.
        (el as Any)._clearInk = () => { undo.push(strokes); strokes = []; paint(); live.current.onChange("ink"); };
        (el as Any)._undoInk = () => { const prev = undo.pop(); if (prev) { strokes = prev; paint(); live.current.onChange("ink"); } };

        const shapes = (): Shape[] => b.state().nodes.map((n: Any) => ({ x: n.x, y: n.y, w: NODE_W, h: NODE_H, label: n.name || b.labelOf(n.defId) }));
        const lines = (): Line[] => {
          const at = new Map(b.state().nodes.map((n: Any) => [n.id, n]));
          return b.state().edges.flatMap((e: Any) => {
            const a: Any = at.get(e.from), c: Any = at.get(e.to);
            return a && c ? [{ x1: a.x + NODE_W / 2, y1: a.y + NODE_H / 2, x2: c.x + NODE_W / 2, y2: c.y + NODE_H / 2 }] : [];
          });
        };
        handle.current = {
          state: () => ({
            nodes: b.state().nodes.map((n: Any) => ({ id: n.id, label: b.labelOf(n.defId), ...(n.name ? { name: n.name } : {}), ...(n.cfg ? { cfg: n.cfg } : {}) })),
            edges: b.state().edges.map((e: Any) => ({ from: e.from, to: e.to, ...(e.label ? { label: e.label } : {}) })),
          }),
          graph: () => b.graph(),
          strokes: () => strokes,
          hash: () => inkHash(strokes),
          png: () => snapshot(strokes, shapes(), lines()),
        };
        return () => {
          stage.removeEventListener("pointerdown", down, true); stage.removeEventListener("pointermove", move, true);
          stage.removeEventListener("pointerup", up, true); stage.removeEventListener("pointercancel", up, true);
          el.removeEventListener("keydown", key, true);
          handle.current = null; repaint.current = () => {};
          b.destroy();
        };
      }} />
  );
}

/** The ink actions the page's toolbar offers, on the board element. */
export const inkAction = (what: "clear" | "undo") => {
  const el = document.querySelector(".sl-board") as Any;
  (what === "clear" ? el?._clearInk : el?._undoInk)?.();
};
