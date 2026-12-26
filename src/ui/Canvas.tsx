import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { GRID, NODE_H, NODE_W, snap as snapTo } from '../model/graph';
import type { AtlasDoc } from '../model/types';
import type { Snapshot } from '../sim/engine';
import { EdgeArt, NodeArt, nodeAria, Regions } from './Diagram';
import { curvePath, edgeCurve, fitView, zoomAt, type Pt, type View } from './geometry';
import type { PacketLayer } from './packets';
import { C } from './theme';

export type Selection = { kind: 'node' | 'edge'; id: string } | null;
export type CanvasApi = {
  toWorld: (clientX: number, clientY: number) => Pt | null;
  center: () => Pt;
  fit: () => void;
};

type Props = {
  doc: AtlasDoc;
  snap: Snapshot | null;
  faults: Record<string, string[]>;
  selection: Selection;
  packets: PacketLayer;
  api: RefObject<CanvasApi | null>;
  /** Changes when a different diagram is loaded, which refits the view. */
  fitKey: number;
  onSelect: (s: Selection) => void;
  onMove: (id: string, x: number, y: number, first: boolean) => void;
  onConnect: (from: string, to: string) => void;
  onDelete: (s: NonNullable<Selection>) => void;
};

type Gesture =
  | { mode: 'pan'; start: Pt; view: View; moved: boolean }
  | { mode: 'node'; id: string; start: Pt; origin: Pt; moved: boolean }
  | { mode: 'wire'; from: string }
  | { mode: 'pinch'; dist: number; mid: Pt; view: View };

const COMPACT_BELOW = 0.55;

export function Canvas(props: Props) {
  const { doc, snap, faults, selection, packets, api, fitKey, onSelect, onMove, onConnect, onDelete } = props;
  const box = useRef<HTMLDivElement>(null);
  const paint = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 0.8 });
  const [wire, setWire] = useState<{ from: string; to: Pt; over: string | null } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const nodesRef = useRef(doc.nodes);
  nodesRef.current = doc.nodes;
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  /** Once the person pans or zooms, a window resize leaves their view alone. */
  const touched = useRef(false);

  const local = (x: number, y: number): Pt => {
    const r = box.current!.getBoundingClientRect();
    return { x: x - r.left, y: y - r.top };
  };
  const world = (x: number, y: number): Pt => {
    const p = local(x, y);
    const v = viewRef.current;
    return { x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k };
  };
  const fit = () => {
    const el = box.current;
    if (!el || !el.clientWidth) return;
    touched.current = false;
    setView(fitView(nodesRef.current, el.clientWidth, el.clientHeight));
  };
  const zoom = (factor: number, at?: Pt) => {
    touched.current = true;
    const el = box.current!;
    setView((v) => zoomAt(v, factor, at?.x ?? el.clientWidth / 2, at?.y ?? el.clientHeight / 2));
  };

  useEffect(() => {
    api.current = {
      toWorld: (x, y) => {
        const r = box.current!.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? world(x, y) : null;
      },
      center: () => {
        const r = box.current!.getBoundingClientRect();
        return world(r.left + r.width / 2, r.top + r.height / 2);
      },
      fit,
    };
  });

  useLayoutEffect(fit, [fitKey]);

  useEffect(() => {
    const el = box.current!;
    const cv = paint.current!;
    const ro = new ResizeObserver(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(el.clientWidth * dpr);
      cv.height = Math.round(el.clientHeight * dpr);
      if (!touched.current) fit();
    });
    ro.observe(el);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0065)), local(e.clientX, e.clientY));
      else {
        touched.current = true;
        const m = e.deltaMode ? 20 : 1;
        setView((v) => ({ ...v, x: v.x - e.deltaX * m, y: v.y - e.deltaY * m }));
      }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    let raf = 0;
    const loop = () => {
      const ctx = cv.getContext('2d');
      if (ctx && cv.width) packets.draw(ctx, viewRef.current, cv.width / el.clientWidth);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', wheel);
      cancelAnimationFrame(raf);
    };
  }, [packets]);

  const nodeAt = (p: Pt) => {
    const pad = 12;
    return [...nodesRef.current].reverse().find((n) => p.x >= n.x - pad && p.x <= n.x + NODE_W + pad && p.y >= n.y - pad && p.y <= n.y + NODE_H + pad)?.id ?? null;
  };

  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button > 1) return;
    const p = local(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, p);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { mode: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view: viewRef.current };
      setWire(null);
      return;
    }
    const target = e.target as Element;
    const port = target.closest('[data-port]')?.getAttribute('data-port');
    const node = target.closest('[data-node]')?.getAttribute('data-node');
    const edge = target.closest('[data-edge]')?.getAttribute('data-edge');
    if (port && e.button === 0) {
      gesture.current = { mode: 'wire', from: port };
      setWire({ from: port, to: world(e.clientX, e.clientY), over: null });
    } else if (node && e.button === 0) {
      const n = nodesRef.current.find((x) => x.id === node)!;
      onSelect({ kind: 'node', id: node });
      gesture.current = { mode: 'node', id: node, start: world(e.clientX, e.clientY), origin: { x: n.x, y: n.y }, moved: false };
    } else {
      if (edge) onSelect({ kind: 'edge', id: edge });
      gesture.current = { mode: 'pan', start: p, view: viewRef.current, moved: !!edge };
    }
  };

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    if (!g || !pointers.current.has(e.pointerId)) return;
    const p = local(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, p);
    if (g.mode === 'pinch') {
      const [a, b] = [...pointers.current.values()];
      if (!b) return;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const v = zoomAt(g.view, Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, g.dist), g.mid.x, g.mid.y);
      touched.current = true;
      setView({ ...v, x: v.x + mid.x - g.mid.x, y: v.y + mid.y - g.mid.y });
    } else if (g.mode === 'pan') {
      const dx = p.x - g.start.x, dy = p.y - g.start.y;
      if (!g.moved && Math.hypot(dx, dy) < 4) return;
      g.moved = true;
      touched.current = true;
      setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
    } else if (g.mode === 'node') {
      const w = world(e.clientX, e.clientY);
      const x = snapTo(g.origin.x + w.x - g.start.x), y = snapTo(g.origin.y + w.y - g.start.y);
      const n = nodesRef.current.find((k) => k.id === g.id);
      if (!n || (n.x === x && n.y === y)) return;
      onMove(g.id, x, y, !g.moved);
      g.moved = true;
    } else {
      const w = world(e.clientX, e.clientY);
      const over = nodeAt(w);
      setWire({ from: g.from, to: w, over: over === g.from ? null : over });
    }
  };

  const up = (e: PointerEvent<SVGSVGElement>) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (g?.mode === 'pinch' && pointers.current.size) {
      gesture.current = { mode: 'pan', start: [...pointers.current.values()][0], view: viewRef.current, moved: true };
      return;
    }
    gesture.current = null;
    setWire(null);
    if (e.type === 'pointercancel') return;
    if (g?.mode === 'wire') {
      const to = nodeAt(world(e.clientX, e.clientY));
      if (to && to !== g.from) onConnect(g.from, to);
    } else if (g?.mode === 'pan' && !g.moved) onSelect(null);
  };

  const nodeKey = (e: KeyboardEvent, id: string) => {
    const n = doc.nodes.find((x) => x.id === id)!;
    const step: Record<string, Pt> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      onSelect({ kind: 'node', id });
    } else if (step[e.key]) {
      e.preventDefault();
      onMove(id, n.x + step[e.key].x * GRID, n.y + step[e.key].y * GRID, !e.repeat);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      onDelete({ kind: 'node', id });
    }
  };

  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const compact = view.k < COMPACT_BELOW;
  const wireFrom = wire && byId.get(wire.from);
  const wireTo = wire?.over ? byId.get(wire.over) : null;

  return (
    <div className="canvas" ref={box} data-testid="canvas">
      <svg onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} role="group" aria-label={`Architecture diagram: ${doc.name}`}>
        <defs>
          <pattern id="dots" width={GRID} height={GRID} patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <path d={`M${GRID} 0H0V${GRID}`} fill="none" stroke={C.grid} strokeWidth={0.6} />
          </pattern>
          <pattern id="major" width={GRID * 5} height={GRID * 5} patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <path d={`M${GRID * 5} 0H0V${GRID * 5}`} fill="none" stroke="#24405f" strokeWidth={1} />
          </pattern>
        </defs>
        {view.k > 0.45 && <rect width="100%" height="100%" fill="url(#dots)" />}
        <rect width="100%" height="100%" fill="url(#major)" />
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          <Regions doc={doc} faults={faults} />
          {doc.edges.map((e) => {
            const from = byId.get(e.from)!, to = byId.get(e.to)!;
            const on = selection?.kind === 'edge' && selection.id === e.id;
            return (
              <g
                key={e.id} data-edge={e.id} className="edge" tabIndex={0} role="button"
                aria-label={`Connection from ${from.name} to ${to.name}, breaker ${snap?.edges[e.id]?.breaker ?? 'closed'}`}
                onKeyDown={(k) => {
                  if (k.key === 'Enter' || k.key === ' ') {
                    k.preventDefault();
                    k.stopPropagation();
                    onSelect({ kind: 'edge', id: e.id });
                  } else if (k.key === 'Delete' || k.key === 'Backspace') {
                    k.stopPropagation();
                    onDelete({ kind: 'edge', id: e.id });
                  }
                }}
              >
                <path d={curvePath(edgeCurve(from, to))} fill="none" stroke="transparent" strokeWidth={18} />
                <EdgeArt edge={e} from={from} to={to} snap={snap?.edges[e.id]} selected={on} />
              </g>
            );
          })}
        </g>
      </svg>
      <canvas ref={paint} aria-hidden="true" />
      {/* Nodes sit in a second layer so packets pass underneath them. Its empty space lets events through. */}
      <svg className="nodes" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {wireFrom && (
            <path
              d={wireTo ? curvePath(edgeCurve(wireFrom, wireTo)) : `M${wireFrom.x + NODE_W} ${wireFrom.y + NODE_H / 2}L${wire.to.x} ${wire.to.y}`}
              fill="none" stroke={C.select} strokeWidth={2.5} strokeDasharray="6 5"
            />
          )}
          {doc.nodes.map((n) => {
            const on = (selection?.kind === 'node' && selection.id === n.id) || wire?.over === n.id;
            return (
              <g
                key={n.id} data-node={n.id} className="node" transform={`translate(${n.x} ${n.y})`}
                tabIndex={0} role="button" aria-pressed={on} aria-label={nodeAria(n, snap?.nodes[n.id])}
                onKeyDown={(e) => nodeKey(e, n.id)}
              >
                <NodeArt node={n} snap={snap?.nodes[n.id]} selected={on} compact={compact} faults={faults[n.id]} />
                {n.type !== 'dlq' && n.type !== 'replica' && (
                  <g data-port={n.id} className="port">
                    <circle cx={NODE_W} cy={NODE_H / 2} r={compact ? 26 : 15} fill="transparent" />
                    <circle className="port-dot" cx={NODE_W} cy={NODE_H / 2} r={6} fill={C.field} stroke={C.select} strokeWidth={2} />
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      {!doc.nodes.length && (
        <p className="canvas-empty">Add a client and something for it to call. Then drag from a node’s round handle to connect them.</p>
      )}
      <div className="zoom" role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom out">−</button>
        <button type="button" onClick={fit}>Fit</button>
      </div>
    </div>
  );
}
