import { isCacheLike, isCompute } from '../model/catalog';
import type { AtlasDoc, AtlasEdge, AtlasNode, NodeConfig, NodeType, StandingFault } from '../model/types';
import { CircuitBreaker, type BreakerState } from './breaker';
import { EventHeap } from './heap';
import { backoffMs, createRng, exponential, sampleService, type Rng } from './rng';
import { RollingWindow, SLOT_MS } from './window';

export const SPIKE_FACTOR = 10;
export const REGION_LATENCY_MS = 400;
const REDELIVERY_BASE_MS = 500;
const SERVICE_CV = 0.6;

export type Status = 'idle' | 'healthy' | 'degraded' | 'outage';
export type HopKind = 'request' | 'retry' | 'failure' | 'replication';
export type LogTone = 'fault' | 'bad' | 'warn' | 'good';
export type LogEntry = { id: number; t: number; tone: LogTone; text: string };

export type NodeSnapshot = {
  status: Status;
  rate: number;
  errorRate: number;
  p50: number | null;
  p95: number | null;
  utilisation: number;
  /** requests waiting for a slot, or messages waiting in a queue */
  waiting: number;
  fill: number;
  warmth: number;
  hitRatio: number | null;
};
export type EdgeSnapshot = { rate: number; errorRate: number; breaker: BreakerState; p95: number | null };
export type Sample = {
  t: number;
  throughput: number;
  offered: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  errorRate: number;
  hitRatio: number | null;
  queueDepth: number;
};
export type Snapshot = {
  now: number;
  nodes: Record<string, NodeSnapshot>;
  edges: Record<string, EdgeSnapshot>;
  history: Sample[];
  log: LogEntry[];
};

type Op = 'read' | 'write' | 'job';
/** MISS is a successful cache lookup that found nothing. */
const FAIL = 0, OK = 1, MISS = 2;
type Outcome = typeof FAIL | typeof OK | typeof MISS;
type Done = (r: Outcome) => void;
type Job = { op: Op; done: Done; arrived: number; epoch: number };
type Message = { attempts: number; enqueued: number };

/** FIFO with O(1) amortised shift. */
class Fifo<T> {
  private a: T[] = [];
  private head = 0;
  get length() {
    return this.a.length - this.head;
  }
  push(x: T) {
    this.a.push(x);
  }
  peek(): T | undefined {
    return this.a[this.head];
  }
  shift(): T | undefined {
    if (this.head >= this.a.length) return undefined;
    const x = this.a[this.head++];
    if (this.head > 1024 && this.head * 2 > this.a.length) {
      this.a = this.a.slice(this.head);
      this.head = 0;
    }
    return x;
  }
}

/** Successful fills (cache) or requests (everything else) needed to warm up by a factor of e. */
const WARMUP: Record<NodeType, number> = {
  client: 1, cdn: 150, gateway: 150, worker: 200, service: 200, cache: 150, primary: 300, replica: 300, queue: 1, dlq: 1,
};
/** How much slower a fully cold instance is (empty buffer pool, cold isolate, unwarmed JIT). */
const COLD_PENALTY = 5;

class NodeRt {
  win: RollingWindow;
  busy = 0;
  waiting = new Fifo<Job>();
  down = false;
  epoch = 0;
  warmth = 1;
  spikeRate = 0;
  arrivalChain = 0;
  // queue / dlq
  ready = new Fifo<Message>();
  delayed = 0;
  dead = 0;
  cursor = 0;
  // wiring
  caches: EdgeRt[] = [];
  primaries: EdgeRt[] = [];
  replicas: EdgeRt[] = [];
  calls: EdgeRt[] = [];
  queues: EdgeRt[] = [];
  dlqs: EdgeRt[] = [];
  consumers: EdgeRt[] = [];
  feeders: NodeRt[] = [];
  inbound: EdgeRt[] = [];
  routes: EdgeRt[] = [];
  // status tracking
  status: Status = 'idle';
  pending: Status = 'idle';
  rejecting = false;
  lastBusyAt: number;
  constructor(public node: AtlasNode, now: number) {
    this.win = new RollingWindow(now);
    this.lastBusyAt = now;
  }
  get cfg(): NodeConfig {
    return this.node.config;
  }
  get depth() {
    return this.ready.length + this.delayed;
  }
}

class EdgeRt {
  win: RollingWindow;
  breaker: CircuitBreaker;
  inflight = 0;
  extraMs = 0;
  constructor(public edge: AtlasEdge, public from: NodeRt, public to: NodeRt, now: number, log: (s: BreakerState, e: EdgeRt) => void) {
    this.win = new RollingWindow(now);
    this.breaker = new CircuitBreaker(undefined, (s) => log(s, this));
  }
}

export class Engine {
  now = 0;
  onHop: ((edgeId: string, kind: HopKind) => void) | null = null;
  private heap = new EventHeap();
  private rng: Rng;
  private nodes = new Map<string, NodeRt>();
  private edges = new Map<string, EdgeRt>();
  private faults: StandingFault[] = [];
  private global = new RollingWindow(0);
  private history: Sample[] = [];
  private log: LogEntry[] = [];
  private logId = 0;
  /** Coefficient of variation for service times. Tests set 1 for M/M/c. */
  cv = SERVICE_CV;

  constructor(doc: AtlasDoc) {
    this.rng = createRng(doc.seed);
    this.setDoc(doc);
    this.after(SLOT_MS, () => this.tick());
  }

  // ---- clock ---------------------------------------------------------------

  private after(ms: number, fn: () => void) {
    this.heap.push(this.now + ms, fn);
  }

  /** Advance simulated time. Returns the ms actually simulated, which is less than asked if the budget runs out. */
  advance(ms: number, budgetMs = Infinity): number {
    const start = this.now;
    const end = start + ms;
    const wall = budgetMs === Infinity ? 0 : performance.now();
    let n = 0;
    while (this.heap.peek() <= end) {
      const e = this.heap.pop()!;
      this.now = e.t;
      e.fn();
      if (budgetMs !== Infinity && (++n & 255) === 0 && performance.now() - wall > budgetMs) return this.now - start;
    }
    this.now = end;
    return ms;
  }

  // ---- configuration -------------------------------------------------------

  /** Apply an edited diagram while running. Nodes and connections that still exist keep their state. */
  setDoc(doc: AtlasDoc) {
    const seen = new Set<string>();
    for (const node of doc.nodes) {
      seen.add(node.id);
      let rt = this.nodes.get(node.id);
      if (rt && rt.node.type !== node.type) {
        this.retire(rt);
        rt = undefined;
      }
      if (!rt) {
        rt = new NodeRt(node, this.now);
        this.nodes.set(node.id, rt);
        if (node.type === 'client') this.startArrivals(rt);
      } else {
        const rateChanged = rt.cfg.rps !== node.config.rps;
        rt.node = node;
        if (rateChanged && node.type === 'client') this.startArrivals(rt);
      }
      const n = rt;
      n.caches = []; n.primaries = []; n.replicas = []; n.calls = []; n.queues = []; n.dlqs = [];
      n.consumers = []; n.feeders = []; n.inbound = []; n.routes = [];
    }
    for (const [id, rt] of this.nodes) {
      if (seen.has(id)) continue;
      this.retire(rt);
      this.nodes.delete(id);
    }

    const keep = new Set<string>();
    for (const edge of doc.edges) {
      const from = this.nodes.get(edge.from);
      const to = this.nodes.get(edge.to);
      if (!from || !to) continue;
      keep.add(edge.id);
      let e = this.edges.get(edge.id);
      if (!e || e.from !== from || e.to !== to) {
        e = new EdgeRt(edge, from, to, this.now, (s, x) => this.logBreaker(s, x));
        this.edges.set(edge.id, e);
      }
      e.edge = edge;
      this.wire(e);
    }
    for (const id of this.edges.keys()) if (!keep.has(id)) this.edges.delete(id);
    this.faults = this.faults.filter((f) => this.nodes.has(f.node));
    this.applyLatencyFaults();
    for (const n of this.nodes.values()) {
      this.fillSlots(n);
      if (n.node.type === 'queue') this.dispatch(n);
    }
  }

  private wire(e: EdgeRt) {
    const { from, to } = e;
    to.inbound.push(e);
    if (from.node.type === 'queue') {
      if (to.node.type === 'dlq') from.dlqs.push(e);
      else {
        from.consumers.push(e);
        to.feeders.push(from);
      }
      return;
    }
    const lookaside = to.node.type === 'cache' && (from.node.type === 'gateway' || isCompute(from.node.type));
    if (lookaside) from.caches.push(e);
    else if (to.node.type === 'primary') from.primaries.push(e);
    else if (to.node.type === 'replica') from.replicas.push(e);
    else if (to.node.type === 'queue') from.queues.push(e);
    else from.calls.push(e);
    if (!lookaside) from.routes.push(e);
  }

  private retire(n: NodeRt) {
    n.down = true;
    n.arrivalChain++;
    this.dropWork(n);
  }

  setFaults(next: StandingFault[]) {
    const has = (list: StandingFault[], f: StandingFault) => list.some((x) => x.node === f.node && x.kind === f.kind);
    const added = next.filter((f) => !has(this.faults, f));
    const removed = this.faults.filter((f) => !has(next, f));
    this.faults = next.slice();
    this.applyLatencyFaults();
    for (const f of removed) this.toggle(f, false);
    for (const f of added) this.toggle(f, true);
  }

  private toggle(f: StandingFault, on: boolean) {
    const n = this.nodes.get(f.node);
    if (!n) return;
    const name = n.node.name;
    if (f.kind === 'kill') {
      n.down = on;
      if (on) this.dropWork(n);
      else {
        n.warmth = isCacheLike(n.node.type) ? 0 : n.warmth;
        if (n.node.type === 'queue') this.dispatch(n);
        for (const q of n.feeders) this.dispatch(q);
      }
      this.note(on ? 'fault' : 'good', on ? `${name} killed` : `${name} is back up`);
    } else if (f.kind === 'spike') {
      if (n.node.type !== 'client') {
        const seenRate = n.win.stats(this.now).arrivalRate;
        n.spikeRate = on ? Math.max(20, seenRate) * (SPIKE_FACTOR - 1) : 0;
      }
      this.startArrivals(n);
      this.note(on ? 'fault' : 'good', on ? `10× traffic hits ${name}` : `Traffic to ${name} back to normal`);
    } else {
      const where = n.node.region ? `the ${n.node.region} region` : name;
      this.note(on ? 'fault' : 'good', on ? `400 ms added on the way into ${where}` : `Latency into ${where} back to normal`);
    }
  }

  /** One-off: empty a cache, or send any other node back to a cold start. */
  flush(id: string) {
    const n = this.nodes.get(id);
    if (!n) return;
    n.warmth = 0;
    this.note('fault', isCacheLike(n.node.type) ? `${n.node.name} flushed` : `${n.node.name} restarted cold`);
  }

  private applyLatencyFaults() {
    const targets = this.faults.filter((f) => f.kind === 'latency').map((f) => this.nodes.get(f.node)!);
    for (const e of this.edges.values()) {
      const hit = targets.some((t) =>
        t.node.region ? e.to.node.region === t.node.region && e.from.node.region !== t.node.region : e.to === t,
      );
      e.extraMs = hit ? REGION_LATENCY_MS : 0;
    }
  }

  private dropWork(n: NodeRt) {
    this.accrueBusy(n);
    n.epoch++;
    n.busy = 0;
    for (let j = n.waiting.shift(); j; j = n.waiting.shift()) {
      n.win.at(this.now).err++;
      const { done } = j;
      this.after(1, () => done(FAIL));
    }
  }

  // ---- traffic -------------------------------------------------------------

  private startArrivals(n: NodeRt) {
    const chain = ++n.arrivalChain;
    const next = () => {
      const spiking = this.faults.some((f) => f.node === n.node.id && f.kind === 'spike');
      const rate = n.node.type === 'client' ? n.cfg.rps * (spiking ? SPIKE_FACTOR : 1) : n.spikeRate;
      if (rate <= 0) return;
      this.after(exponential(this.rng, 1000 / rate), () => {
        if (chain !== n.arrivalChain) return;
        this.root(n);
        next();
      });
    };
    next();
  }

  /** A request entering the system from outside. These drive the headline metrics. */
  private root(n: NodeRt) {
    const t0 = this.now;
    this.global.at(t0).arrivals++;
    const finish: Done = (r) => {
      const slot = this.global.at(this.now);
      if (r === FAIL) slot.err++;
      else {
        slot.ok++;
        slot.hist.add(this.now - t0);
      }
      if (n.node.type === 'client') this.record(n, r, t0);
    };
    if (n.node.type === 'client') {
      n.win.at(t0).arrivals++;
      const op: Op = this.rng() < n.cfg.readRatio ? 'read' : 'write';
      this.route(n, op, finish);
    } else {
      this.execute(n, this.spikeOp(n.node.type), finish);
    }
  }

  private spikeOp(t: NodeType): Op {
    if (t === 'queue') return 'write';
    if (t === 'replica' || isCacheLike(t)) return 'read';
    return this.rng() < (t === 'primary' ? 0.5 : 0.8) ? 'read' : 'write';
  }

  // ---- calls between nodes ---------------------------------------------------

  /** One logical call: timeout, breaker, retries with jittered backoff. `pick` runs again on every attempt. */
  private invoke(caller: NodeRt, pick: (attempt: number) => EdgeRt | null, op: Op, done: Done, retries = caller.cfg.retries, attempt = 0) {
    const e = pick(attempt);
    if (!e) return done(FAIL);
    const guarded = caller.cfg.breaker;
    const token = guarded ? e.breaker.acquire(this.now) : 1;
    if (!token) {
      e.win.at(this.now).err++;
      return done(FAIL); // failing fast is the point of the breaker, so no retry
    }
    const t0 = this.now;
    e.win.at(t0).arrivals++;
    this.onHop?.(e.edge.id, attempt ? 'retry' : 'request');

    let settled = false;
    const settle = (r: Outcome) => {
      if (settled) return;
      settled = true;
      const slot = e.win.at(this.now);
      if (guarded) e.breaker.record(token, r !== FAIL, this.now);
      if (r !== FAIL) {
        slot.ok++;
        slot.hist.add(this.now - t0);
        return done(r);
      }
      slot.err++;
      this.onHop?.(e.edge.id, 'failure');
      if (attempt >= retries) return done(FAIL);
      this.after(backoffMs(attempt, this.rng), () => this.invoke(caller, pick, op, done, retries, attempt + 1));
    };
    // The callee is not told about a timeout. It finishes work nobody is waiting for, as real servers do.
    this.after(caller.cfg.timeoutMs, () => settle(FAIL));
    const half = e.edge.latencyMs / 2;
    this.after(half + e.extraMs, () => this.execute(e.to, op, (r) => this.after(half, () => settle(r))));
  }

  /** Weighted choice that avoids open breakers, which is how a global router fails over. */
  private choose(from: NodeRt, list: EdgeRt[]): EdgeRt | null {
    if (!list.length) return null;
    const open = from.cfg.breaker ? list.filter((e) => e.breaker.canPass(this.now)) : list;
    const pool = open.length ? open : list;
    if (pool.length === 1) return pool[0];
    let total = 0;
    for (const e of pool) total += e.edge.share;
    let x = this.rng() * total;
    for (const e of pool) if ((x -= e.edge.share) <= 0) return e;
    return pool[pool.length - 1];
  }

  private route(n: NodeRt, op: Op, done: Done) {
    if (!n.routes.length) return done(n.node.type === 'client' ? FAIL : OK);
    this.invoke(n, () => this.choose(n, n.routes), op, (r) => done(r === FAIL ? FAIL : OK));
  }

  // ---- node behaviour --------------------------------------------------------

  private execute(n: NodeRt, op: Op, done: Done) {
    n.win.at(this.now).arrivals++;
    if (n.down) return this.refuse(n, done);
    if (n.node.type === 'queue') return this.publish(n, done);
    const job: Job = { op, done, arrived: this.now, epoch: n.epoch };
    if (n.busy < n.cfg.servers) return this.start(n, job);
    if (n.waiting.length < n.cfg.queueCap) return n.waiting.push(job);
    if (!n.rejecting) {
      n.rejecting = true;
      this.note('bad', `${n.node.name} is full and rejecting requests`);
    }
    this.refuse(n, done);
  }

  private refuse(n: NodeRt, done: Done) {
    n.win.at(this.now).err++;
    this.after(1, () => done(FAIL));
  }

  private accrueBusy(n: NodeRt) {
    n.win.at(this.now).busyMs += n.busy * (this.now - n.lastBusyAt);
    n.lastBusyAt = this.now;
  }

  private start(n: NodeRt, job: Job) {
    this.accrueBusy(n);
    n.busy++;
    const cold = isCacheLike(n.node.type) ? 1 : 1 + COLD_PENALTY * (1 - n.warmth);
    this.after(sampleService(this.rng, n.cfg.serviceMs * cold, this.cv), () => {
      if (job.epoch !== n.epoch) return this.finish(n, job, FAIL);
      if (n.cfg.errorRate && this.rng() < n.cfg.errorRate) return this.finish(n, job, FAIL);
      // The slot stays busy during downstream calls. That is what carries backpressure upstream.
      this.handle(n, job.op, (r) => this.finish(n, job, r));
    });
  }

  private finish(n: NodeRt, job: Job, r: Outcome) {
    if (job.epoch !== n.epoch) {
      n.win.at(this.now).err++;
      return job.done(FAIL);
    }
    this.accrueBusy(n);
    n.busy--;
    this.record(n, r, job.arrived);
    if (r !== FAIL && !isCacheLike(n.node.type)) this.warm(n);
    this.fillSlots(n);
    job.done(r);
    for (const q of n.feeders) this.dispatch(q);
  }

  private fillSlots(n: NodeRt) {
    while (n.busy < n.cfg.servers) {
      const j = n.waiting.shift();
      if (!j) break;
      this.start(n, j);
    }
  }

  private record(n: NodeRt, r: Outcome, since: number) {
    const s = n.win.at(this.now);
    if (r === FAIL) s.err++;
    else {
      s.ok++;
      s.hist.add(this.now - since);
    }
  }

  private warm(n: NodeRt) {
    if (n.warmth < 1) n.warmth = Math.min(1, n.warmth + (1 - n.warmth) / WARMUP[n.node.type]);
  }

  private lookup(n: NodeRt): boolean {
    const hit = this.rng() < n.cfg.hitRatio * n.warmth;
    const local = n.win.at(this.now);
    const all = this.global.at(this.now);
    if (hit) {
      local.hits++;
      all.hits++;
    } else {
      local.misses++;
      all.misses++;
    }
    return hit;
  }

  private handle(n: NodeRt, op: Op, done: Done) {
    const type = n.node.type;
    if (isCacheLike(type)) {
      if (op !== 'write' && this.lookup(n)) return done(OK);
      if (!n.routes.length) return done(type === 'cache' && op !== 'write' ? MISS : OK);
      return this.route(n, op, (r) => {
        // Only a successful origin read refills the cache, so a dead origin also stops it recovering.
        if (r !== FAIL && op !== 'write') this.warm(n);
        done(r);
      });
    }
    if (type === 'primary') {
      if (op !== 'read') for (const e of n.replicas) this.replicate(e);
      return done(OK);
    }
    if (type === 'gateway')
      return this.readCaches(n, op, (hit) => (hit ? done(OK) : this.route(n, op, (r) => {
        if (r !== FAIL) this.refill(n, op);
        done(r);
      })));
    if (isCompute(type)) return this.compute(n, op, done);
    done(OK);
  }

  private replicate(e: EdgeRt) {
    const s = e.win.at(this.now);
    s.arrivals++;
    if (e.to.down) s.err++;
    else {
      s.ok++;
      s.hist.add(e.edge.latencyMs + e.extraMs);
    }
    this.onHop?.(e.edge.id, 'replication');
  }

  private readCaches(n: NodeRt, op: Op, next: (hit: boolean) => void, i = 0): void {
    const e = n.caches[i];
    if (op === 'write' || !e) return next(false);
    if (!this.taken(e)) return this.readCaches(n, op, next, i + 1);
    // A cache failure counts as a miss: no retry, the request falls through to the database.
    this.invoke(n, () => e, op, (r) => (r === OK ? next(true) : this.readCaches(n, op, next, i + 1)), 0);
  }

  private refill(n: NodeRt, op: Op) {
    if (op === 'write') return;
    for (const e of n.caches) if (!e.to.down && !e.to.routes.length) this.warm(e.to);
  }

  private taken = (e: EdgeRt) => e.edge.share >= 1 || this.rng() < e.edge.share;

  /** Worker or microservice: cache, then database read, database write, service calls and queue publishes. */
  private compute(n: NodeRt, op: Op, done: Done) {
    const pickRead = (attempt: number) => {
      const live = n.replicas.filter((e) => !n.cfg.breaker || e.breaker.canPass(this.now));
      const usePrimary = n.primaries.length && (!live.length || attempt > 0);
      return this.choose(n, usePrimary ? n.primaries : n.replicas);
    };
    const hasStore = n.replicas.length + n.primaries.length > 0;

    const publish = (i: number): void => {
      const e = n.queues[i];
      if (!e) return done(OK);
      if (!this.taken(e)) return publish(i + 1);
      this.invoke(n, () => e, 'write', (r) => (r === FAIL ? done(FAIL) : publish(i + 1)));
    };
    const calls = (i: number): void => {
      const e = n.calls[i];
      if (!e) return publish(0);
      if (!this.taken(e)) return calls(i + 1);
      this.invoke(n, () => e, op === 'job' ? 'write' : op, (r) => (r === FAIL ? done(FAIL) : calls(i + 1)));
    };
    const write = () => {
      if (op === 'read' || !n.primaries.length) return calls(0);
      const e = this.choose(n, n.primaries)!;
      if (!this.taken(e)) return calls(0);
      this.invoke(n, () => e, 'write', (r) => (r === FAIL ? done(FAIL) : calls(0)));
    };
    const read = (hit: boolean) => {
      // A job that only has a primary does a single write there.
      const skip = hit || op === 'write' || !hasStore || (op === 'job' && !n.replicas.length);
      if (skip) {
        if (!hit) this.refill(n, op);
        return write();
      }
      this.invoke(n, pickRead, 'read', (r) => {
        if (r === FAIL) return done(FAIL);
        this.refill(n, op);
        write();
      });
    };
    this.readCaches(n, op, read);
  }

  // ---- queues ----------------------------------------------------------------

  private publish(q: NodeRt, done: Done) {
    if (q.depth >= q.cfg.queueCap) {
      if (!q.rejecting) {
        q.rejecting = true;
        this.note('bad', `${q.node.name} hit its queue limit and is rejecting messages`);
      }
      return this.refuse(q, done);
    }
    q.ready.push({ attempts: 0, enqueued: this.now });
    q.win.at(this.now).ok++;
    this.after(q.cfg.serviceMs, () => done(OK));
    this.dispatch(q);
  }

  /** Hand messages to consumers that have a free slot. Consumers compete for messages. */
  private dispatch(q: NodeRt) {
    if (q.down) return;
    const list = q.consumers;
    let idle = 0;
    while (q.ready.length && idle < list.length) {
      const e = list[q.cursor++ % list.length];
      if (e.to.down || e.inflight >= e.to.cfg.servers) {
        idle++;
        continue;
      }
      idle = 0;
      this.deliver(q, e, q.ready.shift()!);
    }
  }

  private deliver(q: NodeRt, e: EdgeRt, m: Message) {
    const t0 = this.now;
    e.inflight++;
    m.attempts++;
    e.win.at(t0).arrivals++;
    this.onHop?.(e.edge.id, m.attempts > 1 ? 'retry' : 'request');
    this.after(e.edge.latencyMs + e.extraMs, () =>
      this.execute(e.to, 'job', (r) => {
        e.inflight--;
        const slot = e.win.at(this.now);
        if (r !== FAIL) {
          slot.ok++;
          slot.hist.add(this.now - t0);
          q.win.at(this.now).hist.add(this.now - m.enqueued);
        } else {
          slot.err++;
          this.onHop?.(e.edge.id, 'failure');
          if (m.attempts >= q.cfg.maxReceives) this.bury(q);
          else {
            q.delayed++;
            this.after(backoffMs(m.attempts, this.rng, REDELIVERY_BASE_MS, 8000), () => {
              q.delayed--;
              q.ready.push(m);
              this.dispatch(q);
            });
          }
        }
        this.dispatch(q);
      }),
    );
  }

  private bury(q: NodeRt) {
    q.win.at(this.now).err++;
    const e = q.dlqs.find((x) => !x.to.down);
    if (!e) return;
    if (!e.to.dead) this.note('bad', `First message lands in ${e.to.node.name}`);
    e.to.dead++;
    const s = e.win.at(this.now);
    s.arrivals++;
    s.ok++;
    const d = e.to.win.at(this.now);
    d.arrivals++;
    d.ok++;
    this.onHop?.(e.edge.id, 'request');
  }

  // ---- observation -----------------------------------------------------------

  private note(tone: LogTone, text: string) {
    this.log.unshift({ id: ++this.logId, t: this.now, tone, text });
    if (this.log.length > 150) this.log.length = 150;
  }

  private logBreaker(s: BreakerState, e: EdgeRt) {
    const path = `${e.from.node.name} → ${e.to.node.name}`;
    if (s === 'open') this.note('bad', `Breaker open: ${path}`);
    else if (s === 'half-open') this.note('warn', `Breaker testing: ${path}`);
    else this.note('good', `Breaker closed: ${path}`);
  }

  private tick() {
    for (const n of this.nodes.values()) {
      this.accrueBusy(n);
      if (n.rejecting && (n.node.type === 'queue' ? n.depth < n.cfg.queueCap * 0.9 : n.waiting.length < n.cfg.queueCap / 2))
        n.rejecting = false;
      const s = this.nodeSnapshot(n).status;
      // Two consecutive readings are needed before a change counts, so one noisy slot doesn't flap.
      if (s !== n.status && (s === n.pending || s === 'outage')) {
        const was = n.status;
        n.status = s;
        const name = n.node.name;
        if (s === 'outage' && !n.down) this.note('bad', `${name} is failing`);
        else if (s === 'degraded' && was !== 'outage' && was !== 'idle') this.note('warn', `${name} is degraded`);
        else if (s === 'healthy' && was !== 'idle') this.note('good', `${name} recovered`);
      }
      n.pending = s;
    }
    const g = this.global.stats(this.now);
    let depth = 0;
    for (const n of this.nodes.values()) if (n.node.type === 'queue') depth += n.depth;
    this.history.push({
      t: this.now, throughput: g.okRate, offered: g.arrivalRate, p50: g.p50, p95: g.p95, p99: g.p99,
      errorRate: g.errorRate, hitRatio: g.hitRatio, queueDepth: depth,
    });
    if (this.history.length > 240) this.history.shift();
    this.after(SLOT_MS, () => this.tick());
  }

  private nodeSnapshot(n: NodeRt): NodeSnapshot {
    const s = n.win.stats(this.now);
    const { type } = n.node;
    const c = n.cfg;
    const waiting = type === 'queue' ? n.depth : type === 'dlq' ? n.dead : n.waiting.length;
    const cap = Math.max(1, c.queueCap);
    const oldest = type === 'queue' ? n.ready.peek() : undefined;
    const lag = oldest ? this.now - oldest.enqueued : 0;
    const breakerOpen = n.inbound.some((e) => e.from.cfg.breaker && e.breaker.state === 'open');
    let status: Status = 'healthy';
    if (n.down || breakerOpen || (s.errorRate >= 0.5 && s.arrivalRate > 0)) status = 'outage';
    else if (type === 'dlq') status = n.dead ? 'degraded' : 'idle';
    else if (s.errorRate >= 0.02 || (s.p95 ?? 0) > c.sloMs || lag > c.sloMs || waiting > cap / 2) status = 'degraded';
    else if (s.arrivalRate === 0 && !waiting && !n.busy) status = 'idle';
    return {
      status, rate: s.arrivalRate, errorRate: s.errorRate, p50: s.p50, p95: s.p95,
      utilisation: type === 'client' || type === 'queue' || type === 'dlq' ? 0 : Math.min(1, s.busyMs / (s.spanMs * c.servers)),
      waiting, fill: Math.min(1, waiting / cap), warmth: n.warmth, hitRatio: s.hitRatio,
    };
  }

  /** Requests waiting for a slot at a node right now. */
  waitingAt(id: string) {
    return this.nodes.get(id)?.waiting.length ?? 0;
  }

  snapshot(): Snapshot {
    const nodes: Snapshot['nodes'] = {};
    const edges: Snapshot['edges'] = {};
    for (const [id, n] of this.nodes) nodes[id] = this.nodeSnapshot(n);
    for (const [id, e] of this.edges) {
      const s = e.win.stats(this.now);
      edges[id] = { rate: s.arrivalRate, errorRate: s.errorRate, breaker: e.from.cfg.breaker ? e.breaker.state : 'closed', p95: s.p95 };
    }
    return { now: this.now, nodes, edges, history: this.history.slice(), log: this.log.slice() };
  }
}

