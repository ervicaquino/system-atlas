const MIN = 0.05;
const GROWTH = 1.05;
const LOG_G = Math.log(GROWTH);
const BUCKETS = 310; // covers 0.05 ms to about 180 s

/** Log-bucketed latency histogram. Quantiles are accurate to about 2.5%. */
export class Histogram {
  readonly counts = new Uint32Array(BUCKETS);
  total = 0;

  add(ms: number) {
    const i = ms <= MIN ? 0 : Math.min(BUCKETS - 1, 1 + Math.floor(Math.log(ms / MIN) / LOG_G));
    this.counts[i]++;
    this.total++;
  }

  merge(other: Histogram) {
    if (!other.total) return;
    for (let i = 0; i < BUCKETS; i++) this.counts[i] += other.counts[i];
    this.total += other.total;
  }

  clear() {
    if (!this.total) return;
    this.counts.fill(0);
    this.total = 0;
  }

  /** Nearest-rank quantile, or null when nothing has been recorded. */
  quantile(q: number): number | null {
    if (!this.total) return null;
    const rank = Math.max(1, Math.ceil(q * this.total));
    let seen = 0;
    for (let i = 0; i < BUCKETS; i++) {
      seen += this.counts[i];
      if (seen >= rank) return i === 0 ? MIN : MIN * GROWTH ** (i - 0.5);
    }
    return null;
  }
}
