import { describe, expect, it } from 'vitest';
import { CircuitBreaker, type BreakerState } from '../../src/sim/breaker';

const opts = { window: 10, minCalls: 5, threshold: 0.5, openMs: 1000, probes: 2 };
const call = (b: CircuitBreaker, ok: boolean, now: number) => {
  const token = b.acquire(now);
  if (token) b.record(token, ok, now);
  return token > 0;
};

describe('circuit breaker', () => {
  it('needs a minimum number of calls before it can trip', () => {
    const b = new CircuitBreaker(opts);
    for (let i = 0; i < 4; i++) call(b, false, i);
    expect(b.state).toBe('closed');
    call(b, false, 4);
    expect(b.state).toBe('open');
  });

  it('stays closed under the failure threshold and forgets old failures', () => {
    const b = new CircuitBreaker(opts);
    for (let i = 0; i < 100; i++) call(b, i % 5 !== 0, i);
    expect(b.state).toBe('closed');
  });

  it('rejects while open, then probes, then closes', () => {
    const seen: BreakerState[] = [];
    const b = new CircuitBreaker(opts, (s) => seen.push(s));
    for (let i = 0; i < 5; i++) call(b, false, 0);
    expect(call(b, true, 999)).toBe(false);
    expect(call(b, true, 1000)).toBe(true);
    expect(b.state).toBe('half-open');
    call(b, true, 1001);
    expect(b.state).toBe('closed');
    expect(seen).toEqual(['open', 'half-open', 'closed']);
  });

  it('limits concurrent probes and reopens on the first failed one', () => {
    const b = new CircuitBreaker(opts);
    for (let i = 0; i < 5; i++) call(b, false, 0);
    const p1 = b.acquire(1000);
    const p2 = b.acquire(1000);
    expect(p1 && p2).toBeTruthy();
    expect(b.acquire(1000)).toBe(0);
    b.record(p1, false, 1010);
    expect(b.state).toBe('open');
    b.record(p2, true, 1011); // late result from the earlier state
    expect(b.state).toBe('open');
    expect(b.canPass(2009)).toBe(false);
    expect(b.canPass(2010)).toBe(true);
  });

  it('ignores results from calls started before it tripped', () => {
    const b = new CircuitBreaker(opts);
    const early = b.acquire(0);
    for (let i = 0; i < 5; i++) call(b, false, 0);
    call(b, true, 1000);
    b.record(early, false, 1001);
    expect(b.state).toBe('half-open');
  });
});
