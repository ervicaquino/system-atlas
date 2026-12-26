import type { HopKind } from '../sim/engine';
import { curveAt, type Curve, type View } from './geometry';
import { C } from './theme';

type Tone = 'healthy' | 'degraded' | 'outage' | 'copy';
type Packet = { edge: string; back: boolean; tone: Tone; born: number; life: number };

const MAX_PACKETS = 420;
const SPEED = 170; // world units per second, the same on every edge
const COLORS: Record<Tone, string> = { healthy: C.healthy, degraded: C.degraded, outage: C.outage, copy: C.select };

/**
 * Real calls finish in milliseconds and arrive by the thousand, so drawing every one would be a blur.
 * This draws a sample at a readable speed. Density still rises with traffic.
 */
export class PacketLayer {
  private packets: Packet[] = [];
  private nextAt = new Map<string, number>();
  private sprites = new Map<string, HTMLCanvasElement>();
  /** Set each time metrics refresh. */
  rate = (_edge: string): number => 0;
  slow = (_edge: string): boolean => false;
  curves = new Map<string, Curve>();
  wall = 0;

  emit(edge: string, kind: HopKind) {
    if (this.packets.length >= MAX_PACKETS) return;
    const back = kind === 'failure';
    const key = back ? `${edge}!` : edge;
    if ((this.nextAt.get(key) ?? 0) > this.wall) return;
    const gap = 95 + 900 / Math.sqrt(Math.max(4, this.rate(edge)));
    this.nextAt.set(key, this.wall + gap);
    const tone: Tone = back ? 'outage' : kind === 'retry' ? 'degraded' : kind === 'replication' ? 'copy' : this.slow(edge) ? 'degraded' : 'healthy';
    const curve = this.curves.get(edge);
    if (!curve) return;
    const length = Math.hypot(curve[3].x - curve[0].x, curve[3].y - curve[0].y);
    this.packets.push({ edge, back, tone, born: this.wall, life: Math.max(260, (length / SPEED) * 1000) });
  }

  clear() {
    this.packets = [];
    this.nextAt.clear();
  }

  draw(ctx: CanvasRenderingContext2D, view: View, dpr: number) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    let keep = 0;
    for (const p of this.packets) {
      const t = (this.wall - p.born) / p.life;
      const curve = this.curves.get(p.edge);
      if (t >= 1 || !curve) continue;
      this.packets[keep++] = p;
      const at = curveAt(curve, p.back ? 1 - t : t);
      const size = (p.tone === 'copy' ? 16 : 26) / Math.min(1, Math.max(0.55, view.k));
      ctx.drawImage(this.sprite(p.tone), at.x - size / 2, at.y - size / 2, size, size);
    }
    this.packets.length = keep;
  }

  private sprite(tone: Tone) {
    let s = this.sprites.get(tone);
    if (s) return s;
    s = document.createElement('canvas');
    s.width = s.height = 64;
    const g = s.getContext('2d')!;
    const glow = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    glow.addColorStop(0, '#ffffff');
    glow.addColorStop(0.16, COLORS[tone]);
    glow.addColorStop(0.32, `${COLORS[tone]}66`);
    glow.addColorStop(1, `${COLORS[tone]}00`);
    g.fillStyle = glow;
    g.fillRect(0, 0, 64, 64);
    this.sprites.set(tone, s);
    return s;
  }
}
