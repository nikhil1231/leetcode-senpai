// Handwriting on the live interview board. Pure apart from `draw` and `snapshot`, which paint onto a canvas they are
// given. A stroke is { c: colour token, w: width, p: [x, y, pressure×100, ...] } in board coordinates (the builder's
// 1600×860 canvas), so ink moves and zooms with the components. Colour tokens resolve to the theme at draw time: on a
// dark theme the ink is chalk on a blackboard, on a light one pen on a whiteboard.

export interface Stroke { c: string; w: number; p: number[] }
export interface Box { x: number; y: number; w: number; h: number }
export interface Shape { x: number; y: number; w: number; h: number; label: string }
export interface Line { x1: number; y1: number; x2: number; y2: number }

export const BOARD_W = 1600, BOARD_H = 860;
export const COLOURS = ["ink", "accent"] as const;

/** Drops points closer than `tol` to the line through their neighbours (Ramer–Douglas–Peucker on x, y). */
export function simplify(p: number[], tol = 0.8): number[] {
  const n = p.length / 3;
  if (n <= 2) return p.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = p[a * 3], ay = p[a * 3 + 1], bx = p[b * 3], by = p[b * 3 + 1];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    let far = -1, best = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * p[i * 3] - dx * p[i * 3 + 1] + bx * ay - by * ax) / len;
      if (d > best) { best = d; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  return out;
}

/** Whether a stroke passes within `r` of (x, y): the eraser's test. */
export function hits(s: Stroke, x: number, y: number, r: number): boolean {
  const p = s.p, rr = (r + s.w / 2) ** 2;
  for (let i = 0; i < p.length; i += 3) {
    if (i + 3 >= p.length) return (p[i] - x) ** 2 + (p[i + 1] - y) ** 2 <= rr;
    const ax = p[i], ay = p[i + 1], bx = p[i + 3], by = p[i + 4];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    if ((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= rr) return true;
  }
  return false;
}

export function bounds(strokes: Stroke[]): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (let i = 0; i < s.p.length; i += 3) {
    x0 = Math.min(x0, s.p[i]); y0 = Math.min(y0, s.p[i + 1]); x1 = Math.max(x1, s.p[i]); y1 = Math.max(y1, s.p[i + 1]);
  }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A short, stable fingerprint of the ink: the server reads the handwriting again only when it changes. */
export function inkHash(strokes: Stroke[]): string {
  if (!strokes.length) return "";
  let h = 0x811c9dc5;
  for (const s of strokes) for (const v of [s.w, s.c.length, ...s.p]) { h ^= v & 0xffff; h = Math.imul(h, 0x01000193) >>> 0; }
  return `${strokes.length}-${h.toString(36)}`;
}

/** Width of a segment for a pen pressure (0–100); a mouse reports 50. */
export const widthAt = (w: number, pressure: number) => w * (0.45 + Math.min(100, Math.max(0, pressure)) / 90);

export function draw(ctx: CanvasRenderingContext2D, strokes: Stroke[], colour: (token: string) => string) {
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (const s of strokes) {
    ctx.strokeStyle = colour(s.c); ctx.fillStyle = ctx.strokeStyle;
    const p = s.p;
    if (p.length === 3) { ctx.beginPath(); ctx.arc(p[0], p[1], widthAt(s.w, p[2]) / 2, 0, Math.PI * 2); ctx.fill(); continue; }
    for (let i = 3; i < p.length; i += 3) {
      ctx.lineWidth = widthAt(s.w, (p[i - 1] + p[i + 2]) / 2);
      ctx.beginPath(); ctx.moveTo(p[i - 3], p[i - 2]); ctx.lineTo(p[i], p[i + 1]); ctx.stroke();
    }
  }
}

/** The area worth showing the vision model: the ink, plus any component it touches, padded. Null without ink. */
export function cropFor(strokes: Stroke[], shapes: Shape[], pad = 24): Box | null {
  const b = bounds(strokes);
  if (!b) return null;
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h;
  for (const s of shapes) if (s.x < x1 && s.x + s.w > x0 && s.y < y1 && s.y + s.h > y0) {
    x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x + s.w); y1 = Math.max(y1, s.y + s.h);
  }
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  return { x: x0, y: y0, w: Math.min(BOARD_W, x1 + pad) - x0, h: Math.min(BOARD_H, y1 + pad) - y0 };
}

/** Scale that fits a box within `max` pixels on its long side, never enlarging past 1.5×. */
export const fitScale = (b: Box, max = 1024) => Math.min(1.5, max / Math.max(b.w, b.h, 1));

/** The cropped board as a small PNG for the vision model: black ink on white, components in grey so it can tell
 *  handwriting from what is already listed. Null without ink. */
export function snapshot(strokes: Stroke[], shapes: Shape[], lines: Line[], max = 1024): string | null {
  const box = cropFor(strokes, shapes);
  if (!box) return null;
  const k = fitScale(box, max), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(box.w * k)); c.height = Math.max(1, Math.round(box.h * k));
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(k, 0, 0, k, -box.x * k, -box.y * k);
  ctx.strokeStyle = "#999"; ctx.lineWidth = 1.5;
  for (const l of lines) { ctx.beginPath(); ctx.moveTo(l.x1, l.y1); ctx.lineTo(l.x2, l.y2); ctx.stroke(); }
  ctx.font = "600 13px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const s of shapes) {
    ctx.strokeStyle = "#999"; ctx.strokeRect(s.x, s.y, s.w, s.h);
    ctx.fillStyle = "#777"; ctx.fillText(s.label, s.x + s.w / 2, s.y + s.h / 2, s.w - 8);
  }
  draw(ctx, strokes, () => "#000");
  return c.toDataURL("image/png");
}
