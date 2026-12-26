import { memo } from 'react';
import { CATALOG } from '../model/catalog';
import { NODE_W } from '../model/graph';
import type { AtlasDoc, AtlasEdge, AtlasNode } from '../model/types';
import type { EdgeSnapshot, NodeSnapshot, Snapshot } from '../sim/engine';
import { bounds, curveAt, curvePath, edgeCurve } from './geometry';
import { SHAPES } from './shapes';
import { C, fmtCount, fmtMs, fmtPct, MONO, SANS, STATUS_LABEL, statusColor } from './theme';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function reading(node: AtlasNode, s: NodeSnapshot | undefined): string {
  if (node.type === 'client') return s && s.rate > 0 ? `${fmtCount(s.rate)} req/s` : `${fmtCount(node.config.rps)} req/s set`;
  if (!s) return CATALOG[node.type].short;
  if (node.type === 'queue') return `${fmtCount(s.waiting)} waiting`;
  if (node.type === 'dlq') return `${fmtCount(s.waiting)} dead`;
  if (s.status === 'idle') return 'no traffic';
  if (node.type === 'cache') return `${fmtPct(s.hitRatio)} hit ${fmtMs(s.p95)}`;
  return `${fmtCount(s.rate)}/s ${fmtMs(s.p95)}`;
}

/** Shape as well as colour, so state survives colour blindness and greyscale prints. */
function StatusMark({ status, x, y, r = 5 }: { status: NodeSnapshot['status']; x: number; y: number; r?: number }) {
  const fill = statusColor(status);
  if (status === 'degraded') return <path d={`M${x} ${y - r - 1}L${x + r + 1} ${y + r}H${x - r - 1}Z`} fill={fill} />;
  if (status === 'outage')
    return <path d={`M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}`} stroke={fill} strokeWidth={r * 0.6} strokeLinecap="square" />;
  if (status === 'idle') return <circle cx={x} cy={y} r={r - 1} fill="none" stroke={fill} strokeWidth={1.5} />;
  return <circle cx={x} cy={y} r={r - 0.5} fill={fill} />;
}

type NodeArtProps = { node: AtlasNode; snap?: NodeSnapshot; selected?: boolean; compact?: boolean; faults?: string[] };

export const NodeArt = memo(function NodeArt({ node, snap, selected, compact, faults = [] }: NodeArtProps) {
  const shape = SHAPES[node.type];
  const status = snap?.status ?? 'idle';
  const color = statusColor(status);
  const level = !snap ? 0 : node.type === 'cache' || node.type === 'cdn' ? snap.warmth : node.type === 'queue' || node.type === 'dlq' ? snap.fill : snap.utilisation;
  const hasBar = node.type !== 'client' && node.type !== 'dlq';
  const waiting = node.type === 'queue' ? Math.min(14, Math.ceil(Math.log2((snap?.waiting ?? 0) + 1))) : 0;
  const words = node.name.split(' ');
  const mid = Math.ceil(words.length / 2);
  const lines = node.name.length > 9 && words.length > 1 ? [words.slice(0, mid).join(' '), words.slice(mid).join(' ')] : [node.name];
  return (
    <>
      {selected && <path d={shape.body} fill="none" stroke={C.select} strokeWidth={9} strokeOpacity={0.35} strokeLinejoin="round" />}
      {shape.detail && node.type === 'cache' && <path d={shape.detail} fill="none" stroke={color} strokeOpacity={0.55} strokeWidth={1.5} />}
      <path d={shape.body} fill={status === 'outage' ? '#3a1c33' : snap ? C.plate : C.plateOff} stroke={selected ? C.select : color} strokeWidth={status === 'outage' ? 2.75 : 1.75} strokeLinejoin="round" strokeDasharray={shape.dashed ? '7 4' : undefined} />
      {shape.detail && node.type !== 'cache' && <path d={shape.detail} fill="none" stroke={color} strokeOpacity={0.6} strokeWidth={1.5} />}
      {compact ? (
        <>
          {lines.map((l, i) => (
            <text key={i} x={NODE_W / 2} y={(lines.length > 1 ? 36 : 50) + i * 30} textAnchor="middle" fontFamily={SANS} fontSize={29} fontWeight={600} fill={C.ink}>
              {clip(l, 11)}
            </text>
          ))}
          <StatusMark status={status} x={NODE_W - 4} y={2} r={11} />
        </>
      ) : (
        <>
          <text x={24} y={38} fontFamily={SANS} fontSize={16} fontWeight={600} fill={C.ink}>{clip(node.name, 15)}</text>
          <text x={24} y={57} fontFamily={MONO} fontSize={12.5} fill={snap && status !== 'idle' ? C.ink : C.dim}>{reading(node, snap)}</text>
          <StatusMark status={status} x={153} y={33} />
          {hasBar && node.type !== 'queue' && (
            <>
              <rect x={24} y={65} width={126} height={3.5} fill={C.grid} />
              <rect x={24} y={65} width={126 * level} height={3.5} fill={color} />
            </>
          )}
          {node.type === 'queue' &&
            Array.from({ length: 14 }, (_, i) => (
              <rect key={i} x={24 + i * 9} y={64} width={6.5} height={5.5} fill={i < waiting ? color : C.grid} />
            ))}
        </>
      )}
      {faults.length > 0 && (
        <g transform={compact ? 'translate(0 -34) scale(1.5)' : 'translate(0 -25)'}>
          <rect width={faults.join(', ').length * 7.1 + 16} height={20} fill={C.outage} />
          <text x={8} y={14.5} fontFamily={SANS} fontSize={12.5} fontWeight={600} fill="#1d0a16">{faults.join(', ')}</text>
        </g>
      )}
    </>
  );
});

export function edgeTone(s: EdgeSnapshot | undefined): string {
  if (!s) return C.line;
  if (s.breaker === 'open' || s.errorRate >= 0.5) return C.outage;
  if (s.breaker === 'half-open' || s.errorRate >= 0.02) return C.degraded;
  return s.rate > 0 ? '#5f8dbd' : C.line;
}

type EdgeArtProps = { edge: AtlasEdge; from: AtlasNode; to: AtlasNode; snap?: EdgeSnapshot; selected?: boolean };

export const EdgeArt = memo(function EdgeArt({ from, to, snap, selected }: EdgeArtProps) {
  const curve = edgeCurve(from, to);
  const color = selected ? C.select : edgeTone(snap);
  const mid = curveAt(curve, 0.5);
  const tip = curve[3];
  const before = curveAt(curve, 0.93);
  const angle = (Math.atan2(tip.y - before.y, tip.x - before.x) * 180) / Math.PI;
  const breaker = snap?.breaker ?? 'closed';
  const replication = from.type === 'primary';
  return (
    <>
      <path d={curvePath(curve)} fill="none" stroke={color} strokeWidth={selected ? 3 : 1.75} strokeDasharray={breaker === 'open' ? '4 7' : replication ? '2 5' : undefined} />
      <path d="M0 0L-10 -5V5Z" fill={color} transform={`translate(${tip.x} ${tip.y}) rotate(${angle})`} />
      {breaker !== 'closed' && (
        <g transform={`translate(${mid.x} ${mid.y})`}>
          <circle r={12} fill={C.field} stroke={breaker === 'open' ? C.outage : C.degraded} strokeWidth={2} />
          {/* Schematic switch: lifted contact when open, nearly closed while testing. */}
          <path d={breaker === 'open' ? 'M-7 3H-4L4 -5M5 3H7' : 'M-7 3H-4L4 0M5 3H7'} fill="none" stroke={breaker === 'open' ? C.outage : C.degraded} strokeWidth={2} strokeLinecap="round" />
        </g>
      )}
    </>
  );
});

/** Badge key for a fault that covers a whole region rather than one node. */
export const regionKey = (name: string) => `region:${name}`;

export function Regions({ doc, faults }: { doc: AtlasDoc; faults: Record<string, string[]> }) {
  const names = [...new Set(doc.nodes.map((n) => n.region).filter(Boolean))];
  return names.map((name) => {
    const b = bounds(doc.nodes.filter((n) => n.region === name));
    const slow = !!faults[regionKey(name)];
    return (
      <g key={name}>
        <rect x={b.x - 22} y={b.y - 22} width={b.w + 44} height={b.h + 40} fill="#7fb2e6" fillOpacity={0.05} stroke={slow ? C.outage : C.line} strokeOpacity={slow ? 1 : 0.7} strokeWidth={slow ? 2 : 1} strokeDasharray="10 6" />
        <text x={b.x - 14} y={b.y - 5} fontFamily={MONO} fontSize={13} fill={slow ? '#ff9aac' : C.dim}>{name}{slow && ' +400 ms on entry'}</text>
      </g>
    );
  });
}

export function nodeAria(node: AtlasNode, s: NodeSnapshot | undefined) {
  return `${node.name}, ${CATALOG[node.type].label}, ${STATUS_LABEL[s?.status ?? 'idle']}${s ? `, ${reading(node, s)}` : ''}`;
}

/** Self-contained drawing used for SVG and PNG export. */
export function ExportSvg({ doc, snap, faults, fontCss }: { doc: AtlasDoc; snap: Snapshot | null; faults: Record<string, string[]>; fontCss: string }) {
  const b = bounds(doc.nodes);
  const pad = 60;
  const w = Math.max(b.w + pad * 2, 480);
  const h = b.h + pad * 2 + 40;
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={w} height={h} viewBox={`${b.x - pad} ${b.y - pad - 40} ${w} ${h}`}>
      <title>{doc.name}</title>
      <style>{fontCss}</style>
      <defs>
        <pattern id="grid" width={20} height={20} patternUnits="userSpaceOnUse"><path d="M20 0H0V20" fill="none" stroke={C.grid} strokeWidth={0.75} /></pattern>
      </defs>
      <rect x={b.x - pad} y={b.y - pad - 40} width={w} height={h} fill={C.field} />
      <rect x={b.x - pad} y={b.y - pad - 40} width={w} height={h} fill="url(#grid)" />
      <text x={b.x} y={b.y - pad - 2} fontFamily={SANS} fontSize={22} fontWeight={600} fill={C.ink}>{doc.name}</text>
      <Regions doc={doc} faults={faults} />
      {doc.edges.map((e) => <g key={e.id}><EdgeArt edge={e} from={byId.get(e.from)!} to={byId.get(e.to)!} snap={snap?.edges[e.id]} /></g>)}
      {doc.nodes.map((n) => <g key={n.id} transform={`translate(${n.x} ${n.y})`}><NodeArt node={n} snap={snap?.nodes[n.id]} faults={faults[n.id]} /></g>)}
    </svg>
  );
}

