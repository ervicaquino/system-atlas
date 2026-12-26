import { useState, type PointerEvent } from 'react';
import type { Sample } from '../sim/engine';
import { C, fmtCount, fmtMs, fmtPct } from './theme';

const MAX_SPAN_MS = 60_000;
const W = 200, H = 44;

type Series = { key: keyof Sample; color: string; width?: number };
type Tile = { id: string; title: string; series: Series[]; format: (v: number | null) => string; floor: number; max?: number };

const TILES: Tile[] = [
  { id: 'throughput', title: 'Throughput', series: [{ key: 'offered', color: '#6d8fb5' }, { key: 'throughput', color: C.healthy, width: 2 }], format: (v) => (v === null ? '–' : `${fmtCount(v)} req/s`), floor: 10 },
  { id: 'latency', title: 'Latency', series: [{ key: 'p99', color: '#c08cff' }, { key: 'p95', color: C.select }, { key: 'p50', color: C.ink, width: 2 }], format: fmtMs, floor: 50 },
  { id: 'errors', title: 'Error rate', series: [{ key: 'errorRate', color: C.outage, width: 2 }], format: fmtPct, floor: 0.05, max: 1 },
  { id: 'hits', title: 'Cache hit ratio', series: [{ key: 'hitRatio', color: C.select, width: 2 }], format: fmtPct, floor: 1, max: 1 },
  { id: 'queue', title: 'Queue depth', series: [{ key: 'queueDepth', color: C.degraded, width: 2 }], format: (v) => (v === null ? '–' : fmtCount(v)), floor: 20 },
];

function line(history: Sample[], key: keyof Sample, top: number, end: number, span: number) {
  let d = '';
  let pen = false;
  for (const s of history) {
    const v = s[key];
    if (v === null) {
      pen = false;
      continue;
    }
    const x = W - ((end - s.t) / span) * W;
    const y = H - 2 - (Math.min(v, top) / top) * (H - 4);
    d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  }
  return d;
}

export function Metrics({ history }: { history: Sample[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const end = history.at(-1)?.t ?? 0;
  // Start zoomed in on what there is, then settle at a rolling minute.
  const span = Math.min(MAX_SPAN_MS, Math.max(15_000, end - (history[0]?.t ?? 0)));
  // One cursor across every chart, so a spike in one lines up with its effect in the others.
  const at = hover === null || !history.length ? history.at(-1)
    : history.reduce((best, s) => (Math.abs(s.t - (end - hover * span)) < Math.abs(best.t - (end - hover * span)) ? s : best));
  const track = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(1, Math.max(0, 1 - (e.clientX - r.left) / r.width)));
  };
  const ago = hover !== null && at ? Math.round((end - at.t) / 1000) : null;

  return (
    <section className="metrics" aria-label="System metrics">
      {TILES.map((t) => {
        const peak = Math.max(t.floor, ...history.flatMap((s) => t.series.map((x) => (s[x.key] as number | null) ?? 0)));
        const top = t.max ? Math.min(t.max, peak * 1.1) : peak * 1.1;
        return (
          <div className={`tile tile-${t.id}`} key={t.id} data-testid={`metric-${t.id}`}>
            <h3>{t.title}{ago !== null && <span className="ago">{ago} s ago</span>}</h3>
            {t.id === 'latency' ? (
              <dl className="trio">
                {[...t.series].reverse().map((s) => (
                  <div key={s.key}><dt style={{ color: s.color }}>{s.key}</dt><dd>{fmtMs((at?.[s.key] as number | null) ?? null)}</dd></div>
                ))}
              </dl>
            ) : (
              <p className="value">
                {t.format((at?.[t.series.at(-1)!.key] as number | null) ?? null)}
                {t.id === 'throughput' && at && <span> of {fmtCount(at.offered)} sent</span>}
              </p>
            )}
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onPointerMove={track} onPointerDown={track} onPointerLeave={() => setHover(null)} role="img" aria-label={`${t.title}, last ${Math.round(span / 1000)} seconds`}>
              <path d={`M0 ${H - 1}H${W}`} stroke={C.grid} strokeWidth={1} vectorEffect="non-scaling-stroke" />
              {t.series.map((s) => <path key={s.key} d={line(history, s.key, top, end, span)} fill="none" stroke={s.color} strokeWidth={s.width ?? 1.25} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
              {hover !== null && at && <path d={`M${W - ((end - at.t) / span) * W} 0V${H}`} stroke={C.ink} strokeOpacity={0.6} vectorEffect="non-scaling-stroke" />}
            </svg>
          </div>
        );
      })}
    </section>
  );
}
