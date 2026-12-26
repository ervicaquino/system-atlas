import type { Status } from '../sim/engine';

/** Canvas colours live here as well as in CSS because exported SVG and PNG files can't read the stylesheet. */
export const C = {
  field: '#0f1f35',
  plate: '#172c48',
  plateOff: '#14253c',
  grid: '#1c3352',
  line: '#4a6b94',
  ink: '#e3ecf8',
  dim: '#9db3ce',
  select: '#8fd0ff',
  healthy: '#2fd69b',
  degraded: '#ff9a3d',
  outage: '#ff4f6d',
};

export const SANS = "'Spline Sans Variable', 'Segoe UI', system-ui, sans-serif";
export const MONO = "'Spline Sans Mono Variable', ui-monospace, Menlo, monospace";

export const statusColor = (s: Status) => (s === 'idle' ? C.line : C[s]);
export const STATUS_LABEL: Record<Status, string> = { idle: 'Idle', healthy: 'Healthy', degraded: 'Degraded', outage: 'Failing' };

export const fmtCount = (v: number) =>
  v >= 10_000 ? `${(v / 1000).toFixed(0)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(0);
export const fmtMs = (v: number | null) =>
  v === null ? '–' : v >= 10_000 ? `${(v / 1000).toFixed(0)} s` : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : v >= 10 ? `${v.toFixed(0)} ms` : `${v.toFixed(1)} ms`;
export const fmtPct = (v: number | null) =>
  v === null ? '–' : `${(v * 100).toFixed(v > 0 && v < 0.0995 ? 1 : 0)}%`;
export const fmtClock = (ms: number) => {
  const s = ms / 1000;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};
