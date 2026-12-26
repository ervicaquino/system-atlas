export type BreakerState = 'closed' | 'open' | 'half-open';

export type BreakerOptions = {
  /** Number of most recent calls considered. */
  window: number;
  /** Calls needed before the breaker may trip. */
  minCalls: number;
  /** Failure fraction that trips it. */
  threshold: number;
  /** How long it stays open before probing. */
  openMs: number;
  /** Consecutive successful probes needed to close. */
  probes: number;
};

export const BREAKER_DEFAULTS: BreakerOptions = {
  window: 100,
  minCalls: 30,
  threshold: 0.5,
  openMs: 5000,
  probes: 5,
};

/** Count-based circuit breaker: closed → open → half-open → closed (or back to open). */
export class CircuitBreaker {
  state: BreakerState = 'closed';
  private results: boolean[] = [];
  private failures = 0;
  private openedAt = 0;
  private probesStarted = 0;
  private probesPassed = 0;
  /** Bumped on every transition so a late result from an earlier state is ignored. */
  private generation = 1;

  constructor(
    private opts: BreakerOptions = BREAKER_DEFAULTS,
    private onChange?: (s: BreakerState) => void,
  ) {}

  /** True if a call would be let through now, without reserving a probe. */
  canPass(now: number): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') return now - this.openedAt >= this.opts.openMs;
    return this.probesStarted < this.opts.probes;
  }

  /** Returns a token to hand back to record(), or 0 if the call is rejected. */
  acquire(now: number): number {
    if (!this.canPass(now)) return 0;
    if (this.state === 'open') {
      this.probesStarted = this.probesPassed = 0;
      this.go('half-open');
    }
    if (this.state === 'half-open') this.probesStarted++;
    return this.generation;
  }

  record(token: number, ok: boolean, now: number) {
    if (token !== this.generation) return;
    if (this.state === 'half-open') {
      if (!ok) this.trip(now);
      else if (++this.probesPassed >= this.opts.probes) this.reset();
      return;
    }
    this.results.push(ok);
    if (!ok) this.failures++;
    if (this.results.length > this.opts.window && !this.results.shift()) this.failures--;
    if (this.results.length >= this.opts.minCalls && this.failures / this.results.length >= this.opts.threshold)
      this.trip(now);
  }

  reset() {
    this.results = [];
    this.failures = 0;
    this.go('closed');
  }

  private trip(now: number) {
    this.openedAt = now;
    this.go('open');
  }

  private go(s: BreakerState) {
    if (s === this.state) return;
    this.state = s;
    this.generation++;
    this.onChange?.(s);
  }
}
