import { CATALOG, FIELD_META, type FieldKey } from './catalog';
import { NODE_TYPES, type AtlasDoc, type AtlasEdge, type AtlasNode, type NodeConfig, type NodeType } from './types';

export const GRID = 20;
export const NODE_W = 180;
export const NODE_H = 80;
export const MAX_NODES = 60;
export const snap = (v: number) => Math.round(v / GRID) * GRID;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Why a connection is not allowed, in words for the person drawing it, or null if it is fine. */
export function connectionProblem(doc: Pick<AtlasDoc, 'nodes' | 'edges'>, from: string, to: string): string | null {
  if (from === to) return 'A node can’t connect to itself.';
  const a = doc.nodes.find((n) => n.id === from);
  const b = doc.nodes.find((n) => n.id === to);
  if (!a || !b) return 'Both ends of a connection must exist.';
  if (doc.edges.some((e) => e.from === from && e.to === to)) return `${a.name} already connects to ${b.name}.`;
  if (b.type === 'client') return 'Clients only send traffic, so nothing can connect into them.';
  if (b.type === 'dlq' && a.type !== 'queue') return 'Only a message queue can feed a dead-letter queue.';
  if (a.type === 'dlq') return 'A dead-letter queue is the end of the line.';
  if (a.type === 'replica') return 'A read replica has no downstream calls.';
  if (a.type === 'primary' && b.type !== 'replica') return 'A primary database can only replicate to a read replica.';
  if (a.type === 'queue' && !['worker', 'service', 'dlq'].includes(b.type)) return 'A queue delivers to a worker, a microservice or a dead-letter queue.';
  if (a.type === 'cache' && !['primary', 'replica', 'worker', 'service'].includes(b.type)) return 'A cache can only read through to a database, worker or microservice.';
  if (reaches(doc.edges, to, from)) return 'That would create a loop, and requests would never finish.';
  return null;
}

function reaches(edges: AtlasEdge[], start: string, goal: string): boolean {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === goal) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of edges) if (e.from === id) stack.push(e.to);
  }
  return false;
}

export function defaultLatency(a: AtlasNode, b: AtlasNode): number {
  if (a.type === 'client') return 20;
  if (a.region && b.region && a.region !== b.region) return 70;
  return a.type === 'cdn' ? 8 : 1;
}

export const newId = (prefix: string, taken: Iterable<string>) => {
  const set = new Set(taken);
  let i = 1;
  while (set.has(`${prefix}-${i}`)) i++;
  return `${prefix}-${i}`;
};

export class ImportError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function num(v: unknown, fallback: number, lo: number, hi: number, where: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ImportError(`${where} must be a number.`);
  return clamp(v, lo, hi);
}
function str(v: unknown, where: string, max: number): string {
  if (typeof v !== 'string' || !v.trim()) throw new ImportError(`${where} must be text.`);
  return v.trim().slice(0, max);
}

/** Keep a config value inside the range its input allows. */
export function cleanConfig(type: NodeType, raw: unknown, where = 'config'): NodeConfig {
  const out: NodeConfig = { ...CATALOG[type].config };
  if (raw === undefined) return out;
  if (!isRecord(raw)) throw new ImportError(`${where} must be an object.`);
  for (const key of Object.keys(FIELD_META) as FieldKey[]) {
    if (raw[key] === undefined) continue;
    if (key === 'breaker') {
      if (typeof raw.breaker !== 'boolean') throw new ImportError(`${where}.breaker must be true or false.`);
      out.breaker = raw.breaker;
      continue;
    }
    const m = FIELD_META[key];
    const v = num(raw[key], out[key], m.min, m.max, `${where}.${key}`);
    out[key] = m.step === 1 ? Math.round(v) : v;
  }
  return out;
}

/** Parse and validate an exported diagram. Throws ImportError with a readable reason. */
export function parseDoc(text: string): AtlasDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ImportError('That file isn’t valid JSON.');
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges))
    throw new ImportError('That file isn’t a SystemAtlas diagram (version 1 with nodes and edges).');
  if (raw.nodes.length > MAX_NODES) throw new ImportError(`Diagrams are limited to ${MAX_NODES} nodes.`);
  if (raw.edges.length > MAX_NODES * MAX_NODES) throw new ImportError('That file has too many connections.');

  const ids = new Set<string>();
  const nodes = raw.nodes.map((n: unknown, i): AtlasNode => {
    const where = `Node ${i + 1}`;
    if (!isRecord(n)) throw new ImportError(`${where} must be an object.`);
    if (!NODE_TYPES.includes(n.type as NodeType)) throw new ImportError(`${where} has an unknown type.`);
    const type = n.type as NodeType;
    const id = str(n.id, `${where} id`, 60);
    if (ids.has(id)) throw new ImportError(`Two nodes share the id “${id}”.`);
    ids.add(id);
    return {
      id, type,
      name: str(n.name, `${where} name`, 40),
      x: snap(num(n.x, 0, -20000, 20000, `${where} x`)),
      y: snap(num(n.y, 0, -20000, 20000, `${where} y`)),
      region: typeof n.region === 'string' ? n.region.trim().slice(0, 24) : '',
      config: cleanConfig(type, n.config, `${where} config`),
    };
  });

  const edges: AtlasEdge[] = [];
  const edgeIds = new Set<string>();
  raw.edges.forEach((e: unknown, i: number) => {
    const where = `Connection ${i + 1}`;
    if (!isRecord(e)) throw new ImportError(`${where} must be an object.`);
    const id = str(e.id, `${where} id`, 80);
    if (edgeIds.has(id)) throw new ImportError(`Two connections share the id “${id}”.`);
    edgeIds.add(id);
    const from = str(e.from, `${where} from`, 60);
    const to = str(e.to, `${where} to`, 60);
    const problem = connectionProblem({ nodes, edges }, from, to);
    if (problem) throw new ImportError(`${where}: ${problem}`);
    edges.push({ id, from, to, share: num(e.share, 1, 0, 1, `${where} share`), latencyMs: num(e.latencyMs, 1, 0, 5000, `${where} latencyMs`) });
  });

  return {
    version: 1,
    name: raw.name === undefined ? 'Imported diagram' : str(raw.name, 'Diagram name', 60),
    seed: Math.floor(num(raw.seed, 1, 0, 4294967295, 'Seed')),
    nodes, edges,
  };
}

export const serializeDoc = (doc: AtlasDoc) => JSON.stringify(doc, null, 2);
