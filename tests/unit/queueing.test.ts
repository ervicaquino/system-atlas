import { describe, expect, it } from 'vitest';
import { makeNode } from '../../src/model/catalog';
import type { AtlasDoc } from '../../src/model/types';
import { Engine } from '../../src/sim/engine';
import { Histogram } from '../../src/sim/histogram';
import { erlangC, littlesLaw, meanWaitMs, utilisation } from '../../src/sim/queueing';
import { backoffMs, createRng, sampleService } from '../../src/sim/rng';

/** One client straight into one database: a textbook M/M/c queue when cv = 1. */
function mmc(rps: number, serviceMs: number, servers: number) {
  const doc: AtlasDoc = {
    version: 1, name: 'mmc', seed: 9,
    nodes: [
      makeNode('client', 'c', 'C', 0, 0, { rps, retries: 0, timeoutMs: 30000 }),
      makeNode('primary', 'd', 'D', 200, 0, { servers, serviceMs, queueCap: 100000 }),
    ],
    edges: [{ id: 'e', from: 'c', to: 'd', share: 1, latencyMs: 0 }],
  };
  const e = new Engine(doc);
  e.cv = 1;
  return e;
}

describe('closed-form queueing math', () => {
  it('matches published Erlang C values', () => {
    // 1 server: probability of waiting equals utilisation.
    expect(erlangC(80, 10, 1)).toBeCloseTo(0.8, 10);
    // 2 servers, 1 erlang: exactly 1/3.
    expect(erlangC(100, 10, 2)).toBeCloseTo(1 / 3, 10);
    // 10 servers, 8 erlangs: 0.4092.
    expect(erlangC(800, 10, 10)).toBeCloseTo(0.4092, 3);
  });

  it('computes M/M/1 waiting time as rho / (mu - lambda)', () => {
    expect(meanWaitMs(80, 10, 1)).toBeCloseTo(40, 8);
  });

  it('reports overload as an infinite wait', () => {
    expect(utilisation(200, 10, 1)).toBe(2);
    expect(erlangC(200, 10, 1)).toBe(1);
    expect(meanWaitMs(200, 10, 1)).toBe(Infinity);
  });

  it('stays finite with thousands of servers', () => {
    expect(meanWaitMs(390_000, 10, 4000)).toBeGreaterThan(0);
    expect(meanWaitMs(390_000, 10, 4000)).toBeLessThan(10);
  });
});

describe('simulated queues agree with theory', () => {
  it('M/M/1 sojourn quantiles', () => {
    const e = mmc(700, 1, 1); // mean sojourn 1 / (1000 - 700) s = 3.333 ms, exponentially distributed
    let p50 = 0, p95 = 0;
    const runs = 60;
    e.advance(5000);
    for (let i = 0; i < runs; i++) {
      e.advance(3000);
      const n = e.snapshot().nodes.d;
      p50 += n.p50! / runs;
      p95 += n.p95! / runs;
    }
    expect(p50).toBeGreaterThan(3.333 * Math.LN2 * 0.9);
    expect(p50).toBeLessThan(3.333 * Math.LN2 * 1.1);
    expect(p95).toBeGreaterThan(3.333 * Math.log(20) * 0.88);
    expect(p95).toBeLessThan(3.333 * Math.log(20) * 1.12);
  });

  it('M/M/4 queue length matches Erlang C through Little’s law', () => {
    const e = mmc(340, 10, 4); // utilisation 0.85
    e.advance(5000);
    let sum = 0;
    const n = 20_000;
    for (let i = 0; i < n; i++) {
      e.advance(20);
      sum += e.waitingAt('d');
    }
    const expected = littlesLaw(340, meanWaitMs(340, 10, 4));
    expect(sum / n / expected).toBeGreaterThan(0.88);
    expect(sum / n / expected).toBeLessThan(1.12);
  });

  it('measured utilisation equals offered load below saturation and caps at 1 above it', () => {
    const under = mmc(400, 10, 8);
    under.advance(20_000);
    expect(under.snapshot().nodes.d.utilisation).toBeCloseTo(0.5, 1);
    const over = mmc(1600, 10, 8);
    over.advance(20_000);
    const s = over.snapshot();
    expect(s.nodes.d.utilisation).toBeGreaterThan(0.99);
    // Overload grows the backlog at (arrivals - capacity) = 800/s.
    expect(s.nodes.d.waiting / 16_000).toBeGreaterThan(0.93);
    expect(s.nodes.d.waiting / 16_000).toBeLessThan(1.07);
  });
});

describe('sampling', () => {
  it('histogram quantiles are within 3% of exact ones', () => {
    const rng = createRng(5);
    const h = new Histogram();
    const xs: number[] = [];
    for (let i = 0; i < 20_000; i++) {
      const x = sampleService(rng, 40, 0.8);
      xs.push(x);
      h.add(x);
    }
    xs.sort((a, b) => a - b);
    for (const q of [0.5, 0.95, 0.99]) {
      const exact = xs[Math.ceil(q * xs.length) - 1];
      expect(Math.abs(h.quantile(q)! / exact - 1)).toBeLessThan(0.03);
    }
    expect(new Histogram().quantile(0.5)).toBeNull();
  });

  it('service times keep the requested mean for every shape', () => {
    for (const cv of [0, 0.6, 1, 1.5]) {
      const rng = createRng(3);
      let sum = 0;
      for (let i = 0; i < 100_000; i++) sum += sampleService(rng, 12, cv);
      expect(sum / 100_000 / 12).toBeGreaterThan(0.97);
      expect(sum / 100_000 / 12).toBeLessThan(1.03);
    }
  });

  it('backoff doubles, stays jittered and respects its cap', () => {
    const rng = createRng(1);
    for (let a = 0; a < 12; a++) {
      const ceiling = Math.min(2000, 50 * 2 ** a);
      const v = backoffMs(a, rng);
      expect(v).toBeGreaterThanOrEqual(ceiling / 2);
      expect(v).toBeLessThanOrEqual(ceiling);
    }
  });
});
