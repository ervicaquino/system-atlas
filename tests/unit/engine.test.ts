import { describe, expect, it } from 'vitest';
import { makeNode } from '../../src/model/catalog';
import { PRESETS } from '../../src/model/presets';
import type { AtlasDoc, NodeConfig, NodeType } from '../../src/model/types';
import { Engine } from '../../src/sim/engine';

type N = [NodeType, string, Partial<NodeConfig>?, string?];
const build = (nodes: N[], links: [string, string, number?][], seed = 1): AtlasDoc => ({
  version: 1, name: 't', seed,
  nodes: nodes.map(([t, id, c, region]) => makeNode(t, id, id, 0, 0, c, region)),
  edges: links.map(([from, to, latencyMs = 0]) => ({ id: `${from}>${to}`, from, to, share: 1, latencyMs })),
});
const preset = (id: string) => PRESETS.find((p) => p.id === id)!.build();
const last = (e: Engine) => e.snapshot().history.at(-1)!;

describe('presets', () => {
  it.each(PRESETS.map((p) => [p.id, p] as const))('%s settles healthy with no errors', (_id, p) => {
    const e = new Engine(p.build());
    e.advance(15_000);
    const s = e.snapshot();
    expect(last(e).errorRate).toBeLessThan(0.005);
    expect(Object.values(s.nodes).filter((n) => n.status === 'degraded' || n.status === 'outage')).toEqual([]);
  });

  it('replays identically from the same seed', () => {
    const run = () => {
      const e = new Engine(preset('commerce'));
      e.advance(5000);
      return e.snapshot();
    };
    expect(run()).toEqual(run());
  });
});

describe('chaos faults', () => {
  it('killing the primary opens breakers upstream, spares replica reads, and heals afterwards', () => {
    const e = new Engine(preset('commerce'));
    e.advance(5000);
    e.setFaults([{ node: 'orders', kind: 'kill' }]);
    e.advance(2000);
    let s = e.snapshot();
    expect(s.nodes.orders.status).toBe('outage');
    expect(s.log.some((l) => l.text === 'Breaker open: Checkout → Orders DB')).toBe(true);
    expect(s.nodes.replica.errorRate).toBe(0);
    expect(last(e).errorRate).toBeGreaterThan(0.01);
    e.setFaults([]);
    e.advance(20_000);
    s = e.snapshot();
    expect(s.edges['checkout>orders'].breaker).toBe('closed');
    expect(last(e).errorRate).toBeLessThan(0.005);
  });

  it('a 10× spike multiplies offered traffic by ten and saturates the bottleneck', () => {
    const e = new Engine(preset('commerce'));
    e.advance(5000);
    e.setFaults([{ node: 'shoppers', kind: 'spike' }]);
    e.advance(8000);
    expect(last(e).offered / 4000).toBeCloseTo(1, 1);
    expect(e.snapshot().nodes.orders.utilisation).toBeGreaterThan(0.6);
    expect(e.snapshot().log.some((l) => l.text === 'Checkout is full and rejecting requests')).toBe(true);
    expect(e.snapshot().log.some((l) => l.text === 'Breaker open: API Gateway → Checkout')).toBe(true);
  });

  it('a spike on an inner node sends it about ten times its usual traffic', () => {
    const e = new Engine(build([['client', 'c', { rps: 100 }], ['primary', 'd', { servers: 100 }]], [['c', 'd']]));
    e.advance(5000);
    e.setFaults([{ node: 'd', kind: 'spike' }]);
    e.advance(6000);
    expect(e.snapshot().nodes.d.rate).toBeGreaterThan(800);
    expect(e.snapshot().nodes.d.rate).toBeLessThan(1200);
  });

  it('a cache flush drops the hit ratio, loads the database, then rewarms', () => {
    const e = new Engine(preset('commerce'));
    e.advance(6000);
    const before = e.snapshot().nodes;
    e.flush('redis');
    e.advance(1500);
    const cold = e.snapshot().nodes;
    expect(cold.redis.warmth).toBeLessThan(0.6);
    expect(cold.replica.rate).toBeGreaterThan(before.replica.rate * 2);
    e.advance(25_000);
    expect(e.snapshot().nodes.redis.warmth).toBeGreaterThan(0.95);
  });

  it('a cache cannot rewarm while the database behind it is down', () => {
    const e = new Engine(build([['client', 'c', { readRatio: 1 }], ['worker', 'w'], ['cache', 'r'], ['primary', 'd']], [['c', 'w'], ['w', 'r'], ['w', 'd']]));
    e.advance(3000);
    e.setFaults([{ node: 'd', kind: 'kill' }]);
    e.flush('r');
    e.advance(5000);
    expect(e.snapshot().nodes.r.warmth).toBeLessThan(0.1);
  });

  it('adds 400 ms to calls that arrive at a node, and removes it again', () => {
    const e = new Engine(build([['client', 'c', { rps: 200 }], ['primary', 'd', { serviceMs: 1 }]], [['c', 'd', 10]]));
    e.advance(5000);
    const base = last(e).p50!;
    e.setFaults([{ node: 'd', kind: 'latency' }]);
    e.advance(5000);
    expect(last(e).p50! - base).toBeGreaterThan(385);
    expect(last(e).p50! - base).toBeLessThan(415);
    e.setFaults([]);
    e.advance(5000);
    expect(last(e).p50!).toBeLessThan(base * 1.1);
  });

  it('region latency hits calls crossing into the region but not calls inside it', () => {
    const e = new Engine(build(
      [['client', 'c', { rps: 200 }], ['service', 's', {}, 'eu'], ['primary', 'd', { serviceMs: 1 }, 'eu']],
      [['c', 's'], ['s', 'd']],
    ));
    e.setFaults([{ node: 'd', kind: 'latency' }]);
    e.advance(5000);
    const s = e.snapshot();
    expect(s.edges['s>d'].p95!).toBeLessThan(50);
    expect(s.edges['c>s'].p95!).toBeGreaterThan(400);
  });
});

describe('failure mechanics', () => {
  const dead: N[] = [['client', 'c', { rps: 100, retries: 0 }], ['service', 's', { retries: 2, breaker: false }], ['primary', 'd']];

  it('retries multiply load on a failing dependency when breakers are off', () => {
    const e = new Engine(build(dead, [['c', 's'], ['s', 'd']]));
    e.setFaults([{ node: 'd', kind: 'kill' }]);
    e.advance(10_000);
    const amplification = e.snapshot().edges['s>d'].rate / e.snapshot().edges['c>s'].rate;
    expect(amplification).toBeGreaterThan(2.7);
    expect(amplification).toBeLessThan(3.3);
  });

  it('an open breaker stops almost all of that load', () => {
    const doc = build(dead, [['c', 's'], ['s', 'd']]);
    doc.nodes[1].config.breaker = true;
    const e = new Engine(doc);
    e.setFaults([{ node: 'd', kind: 'kill' }]);
    e.advance(10_000);
    expect(e.snapshot().edges['s>d'].rate).toBeLessThan(20);
  });

  it('slow dependencies exhaust the caller’s threads (backpressure)', () => {
    const e = new Engine(build(
      [['client', 'c', { rps: 200 }], ['service', 's', { servers: 20, serviceMs: 1, queueCap: 50 }], ['primary', 'd', { serviceMs: 1 }]],
      [['c', 's'], ['s', 'd']],
    ));
    e.advance(4000);
    expect(e.snapshot().nodes.s.utilisation).toBeLessThan(0.1);
    e.setFaults([{ node: 'd', kind: 'latency' }]);
    e.advance(4000);
    const s = e.snapshot();
    expect(s.nodes.d.utilisation).toBeLessThan(0.1);
    expect(s.nodes.s.utilisation).toBeGreaterThan(0.95);
    expect(s.nodes.s.errorRate).toBeGreaterThan(0.3);
  });

  it('queues hold messages while a consumer is down, then drain', () => {
    const e = new Engine(build([['client', 'c', { rps: 100, readRatio: 0 }], ['queue', 'q'], ['service', 's']], [['c', 'q'], ['q', 's']]));
    e.setFaults([{ node: 's', kind: 'kill' }]);
    e.advance(10_000);
    expect(e.snapshot().nodes.q.waiting).toBeGreaterThan(900);
    expect(last(e).errorRate).toBe(0);
    e.setFaults([]);
    e.advance(5000);
    expect(e.snapshot().nodes.q.waiting).toBeLessThan(10);
  });

  it('messages that keep failing reach the dead-letter queue', () => {
    const e = new Engine(build(
      [['client', 'c', { rps: 50, readRatio: 0 }], ['queue', 'q', { maxReceives: 2 }], ['service', 's', { errorRate: 1 }], ['dlq', 'x']],
      [['c', 'q'], ['q', 's'], ['q', 'x']],
    ));
    e.advance(10_000);
    const n = e.snapshot().nodes;
    expect(n.x.waiting).toBeGreaterThan(350);
    expect(n.x.status).toBe('degraded');
  });

  it('a router fails over to the healthy region', () => {
    const e = new Engine(build(
      [['client', 'c', { rps: 200, retries: 0 }], ['cdn', 'r', { hitRatio: 0, retries: 1 }], ['service', 'a'], ['service', 'b']],
      [['c', 'r'], ['r', 'a'], ['r', 'b']],
    ));
    e.advance(3000);
    e.setFaults([{ node: 'a', kind: 'kill' }]);
    e.advance(8000);
    expect(e.snapshot().edges['r>a'].breaker).not.toBe('closed');
    expect(e.snapshot().edges['r>b'].rate).toBeGreaterThan(180);
    expect(last(e).errorRate).toBeLessThan(0.02);
  });

  it('accepts live edits without losing state on untouched nodes', () => {
    const doc = preset('commerce');
    const e = new Engine(doc);
    e.advance(5000);
    e.setDoc({
      ...doc,
      nodes: doc.nodes.filter((n) => n.id !== 'redis'),
      edges: doc.edges.filter((x) => x.from !== 'redis' && x.to !== 'redis'),
    });
    e.advance(5000);
    const s = e.snapshot();
    expect(s.nodes.redis).toBeUndefined();
    expect(s.nodes.shoppers.rate).toBeGreaterThan(340);
    expect(s.history.length).toBeGreaterThan(30);
  });
});
