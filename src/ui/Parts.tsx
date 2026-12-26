import { useRef, useState } from 'react';
import { CATALOG } from '../model/catalog';
import { NODE_TYPES, type NodeType } from '../model/types';
import { SHAPES } from './shapes';
import { C } from './theme';

export function PartGlyph({ type }: { type: NodeType }) {
  const s = SHAPES[type];
  return (
    <svg className="glyph" viewBox="-6 -14 200 100" aria-hidden="true">
      <path d={s.body} fill={C.plate} stroke={C.select} strokeWidth={7} strokeLinejoin="round" strokeDasharray={s.dashed ? '22 12' : undefined} />
      {s.detail && <path d={s.detail} fill="none" stroke={C.select} strokeWidth={5} />}
    </svg>
  );
}

/** Drag a part onto the canvas, or press it to drop one in the middle. */
export function Parts({ onAdd }: { onAdd: (type: NodeType, at?: { x: number; y: number }) => void }) {
  const [ghost, setGhost] = useState<{ type: NodeType; x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  return (
    <section className="parts" aria-label="Parts">
      {NODE_TYPES.map((type) => (
        <button
          key={type} type="button" title={CATALOG[type].blurb} data-testid={`part-${type}`}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { x: e.clientX, y: e.clientY, dragged: false };
          }}
          onPointerMove={(e) => {
            const s = start.current;
            if (!s) return;
            if (!s.dragged && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 6) return;
            s.dragged = true;
            setGhost({ type, x: e.clientX, y: e.clientY });
          }}
          onPointerUp={(e) => {
            if (start.current?.dragged) onAdd(type, { x: e.clientX, y: e.clientY });
            setGhost(null);
          }}
          onPointerCancel={() => {
            start.current = null;
            setGhost(null);
          }}
          onClick={() => {
            // A drag also ends in a click on the captured button, and that one is already handled.
            if (!start.current?.dragged) onAdd(type);
            start.current = null;
          }}
        >
          <PartGlyph type={type} />
          <span>{CATALOG[type].label}</span>
        </button>
      ))}
      {ghost && <div className="ghost" style={{ left: ghost.x, top: ghost.y }}><PartGlyph type={ghost.type} /></div>}
    </section>
  );
}
