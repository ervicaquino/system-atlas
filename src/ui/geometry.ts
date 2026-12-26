import { NODE_H, NODE_W } from '../model/graph';
import type { AtlasNode } from '../model/types';

export type Pt = { x: number; y: number };
export type Curve = [Pt, Pt, Pt, Pt];
export type View = { x: number; y: number; k: number };
type Box = Pick<AtlasNode, 'x' | 'y'>;

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;

/** Leave from the side that faces the target, so lines stay short however nodes are arranged. */
export function edgeCurve(a: Box, b: Box): Curve {
  const gap = b.x - (a.x + NODE_W);
  const back = a.x - (b.x + NODE_W);
  if (gap >= 0 || back >= 0) {
    const s = gap >= 0 ? 1 : -1;
    const p0 = { x: s > 0 ? a.x + NODE_W : a.x, y: a.y + NODE_H / 2 };
    const p3 = { x: s > 0 ? b.x : b.x + NODE_W, y: b.y + NODE_H / 2 };
    const c = Math.max(24, Math.abs(p3.x - p0.x) * 0.5);
    return [p0, { x: p0.x + s * c, y: p0.y }, { x: p3.x - s * c, y: p3.y }, p3];
  }
  const s = b.y >= a.y ? 1 : -1;
  const p0 = { x: a.x + NODE_W / 2, y: s > 0 ? a.y + NODE_H : a.y };
  const p3 = { x: b.x + NODE_W / 2, y: s > 0 ? b.y : b.y + NODE_H };
  // Bow out around whatever sits between two stacked nodes that are far apart.
  const span = Math.abs(p3.y - p0.y);
  const c = Math.max(16, span * 0.4);
  const bow = span > 100 ? 124 : 0;
  return [p0, { x: p0.x + bow, y: p0.y + s * c }, { x: p3.x + bow, y: p3.y - s * c }, p3];
}

export const curvePath = ([a, b, c, d]: Curve) => `M${a.x} ${a.y}C${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`;

export function curveAt([a, b, c, d]: Curve, t: number): Pt {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  return { x: a.x * w0 + b.x * w1 + c.x * w2 + d.x * w3, y: a.y * w0 + b.y * w1 + c.y * w2 + d.y * w3 };
}

export function bounds(nodes: Box[]) {
  if (!nodes.length) return { x: 0, y: 0, w: 600, h: 400 };
  const x = Math.min(...nodes.map((n) => n.x));
  const y = Math.min(...nodes.map((n) => n.y));
  return {
    x, y,
    w: Math.max(...nodes.map((n) => n.x + NODE_W)) - x,
    h: Math.max(...nodes.map((n) => n.y + NODE_H)) - y,
  };
}

export function fitView(nodes: Box[], width: number, height: number): View {
  const b = bounds(nodes);
  const pad = Math.min(44, width * 0.05);
  const k = Math.min(1.1, Math.max(MIN_ZOOM, Math.min((width - pad * 2) / b.w, (height - pad * 2) / b.h)));
  return { k, x: (width - b.w * k) / 2 - b.x * k, y: (height - b.h * k) / 2 - b.y * k };
}

export function zoomAt(v: View, factor: number, cx: number, cy: number): View {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * factor));
  const r = k / v.k;
  return { k, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r };
}
