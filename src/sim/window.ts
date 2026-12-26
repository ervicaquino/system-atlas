import { Histogram } from './histogram';

export const SLOT_MS = 250;
export const WINDOW_SLOTS = 12; // 3 s rolling window

class Slot {
  id = -1;
  ok = 0;
  err = 0;
  arrivals = 0;
  hits = 0;
  misses = 0;
  busyMs = 0;
  hist = new Histogram();
  reset(id: number) {
    this.id = id;
    this.ok = this.err = this.arrivals = this.hits = this.misses = this.busyMs = 0;
    this.hist.clear();
  }
}

export type WindowStats = {
  okRate: number;
  arrivalRate: number;
  errorRate: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  hitRatio: number | null;
  busyMs: number;
  spanMs: number;
};

/** Rolling 3-second window built from 250 ms slots. */
export class RollingWindow {
  private slots = Array.from({ length: WINDOW_SLOTS }, () => new Slot());
  private scratch = new Histogram();

  constructor(private born = 0) {}

  at(now: number): Slot {
    const id = Math.floor(now / SLOT_MS);
    const s = this.slots[id % WINDOW_SLOTS];
    if (s.id !== id) s.reset(id);
    return s;
  }

  stats(now: number): WindowStats {
    const newest = Math.floor(now / SLOT_MS);
    const oldest = newest - WINDOW_SLOTS + 1;
    const h = this.scratch;
    h.clear();
    let ok = 0, err = 0, arrivals = 0, hits = 0, misses = 0, busyMs = 0;
    for (const s of this.slots) {
      if (s.id < oldest || s.id > newest) continue;
      ok += s.ok;
      err += s.err;
      arrivals += s.arrivals;
      hits += s.hits;
      misses += s.misses;
      busyMs += s.busyMs;
      h.merge(s.hist);
    }
    const spanMs = Math.max(SLOT_MS, now - Math.max(this.born, oldest * SLOT_MS));
    return {
      okRate: (ok / spanMs) * 1000,
      arrivalRate: (arrivals / spanMs) * 1000,
      errorRate: ok + err ? err / (ok + err) : 0,
      p50: h.quantile(0.5),
      p95: h.quantile(0.95),
      p99: h.quantile(0.99),
      hitRatio: hits + misses ? hits / (hits + misses) : null,
      busyMs,
      spanMs,
    };
  }
}
