import type { AtlasNode, NodeConfig, NodeType } from './types';

export type FieldKey = keyof NodeConfig;
export type CatalogEntry = {
  label: string;
  short: string;
  blurb: string;
  config: NodeConfig;
  fields: FieldKey[];
};

const base: NodeConfig = {
  rps: 0, readRatio: 0.8, servers: 64, serviceMs: 5, queueCap: 256, timeoutMs: 1000, retries: 1,
  breaker: true, hitRatio: 0.9, errorRate: 0, sloMs: 200, maxReceives: 3,
};

const compute: FieldKey[] = ['servers', 'serviceMs', 'queueCap', 'timeoutMs', 'retries', 'breaker', 'errorRate', 'sloMs'];
const store: FieldKey[] = ['servers', 'serviceMs', 'queueCap', 'errorRate', 'sloMs'];

export const CATALOG: Record<NodeType, CatalogEntry> = {
  client: {
    label: 'Client traffic', short: 'Clients',
    blurb: 'Generates requests. Every diagram needs at least one.',
    config: { ...base, rps: 300, timeoutMs: 3000, retries: 1, breaker: false, sloMs: 500 },
    fields: ['rps', 'readRatio', 'timeoutMs', 'retries', 'sloMs'],
  },
  cdn: {
    label: 'CDN / Edge', short: 'CDN',
    blurb: 'Answers cached reads and forwards the rest to an origin.',
    config: { ...base, servers: 4000, serviceMs: 2, queueCap: 4000, timeoutMs: 2500, retries: 0, hitRatio: 0.7, sloMs: 250 },
    fields: ['hitRatio', 'servers', 'serviceMs', 'timeoutMs', 'retries', 'breaker', 'sloMs'],
  },
  gateway: {
    label: 'API Gateway', short: 'Gateway',
    blurb: 'Routes each request to one target, weighted by share.',
    config: { ...base, servers: 800, serviceMs: 2, queueCap: 800, timeoutMs: 2000, retries: 0, sloMs: 250 },
    fields: compute,
  },
  worker: {
    label: 'Cloudflare Worker', short: 'Worker',
    blurb: 'High-concurrency edge compute that calls its dependencies.',
    config: { ...base, servers: 500, serviceMs: 4, queueCap: 500, timeoutMs: 800, retries: 1, sloMs: 150 },
    fields: compute,
  },
  service: {
    label: 'Microservice', short: 'Service',
    blurb: 'Fixed thread pool. A thread stays busy while it waits on a dependency.',
    config: { ...base, servers: 48, serviceMs: 12, queueCap: 200, timeoutMs: 800, retries: 2, sloMs: 200 },
    fields: compute,
  },
  cache: {
    label: 'Redis / Edge Cache', short: 'Cache',
    blurb: 'Checked before databases. Its hit ratio falls to zero when flushed.',
    config: { ...base, servers: 32, serviceMs: 0.6, queueCap: 2000, hitRatio: 0.9, sloMs: 15 },
    fields: ['hitRatio', 'servers', 'serviceMs', 'queueCap', 'sloMs'],
  },
  primary: {
    label: 'Postgres / D1 Primary', short: 'Primary DB',
    blurb: 'Takes all writes, and reads when no replica is connected.',
    config: { ...base, servers: 16, serviceMs: 8, queueCap: 300, sloMs: 80 },
    fields: store,
  },
  replica: {
    label: 'Read Replica', short: 'Replica',
    blurb: 'Serves reads. Keeps working when the primary is down.',
    config: { ...base, servers: 16, serviceMs: 6, queueCap: 300, sloMs: 60 },
    fields: store,
  },
  queue: {
    label: 'Message Queue', short: 'Queue',
    blurb: 'Accepts writes immediately and feeds consumers at their own pace.',
    config: { ...base, servers: 1000, serviceMs: 2, queueCap: 50000, sloMs: 5000 },
    fields: ['queueCap', 'maxReceives', 'sloMs'],
  },
  dlq: {
    label: 'Dead-Letter Queue', short: 'Dead letters',
    blurb: 'Holds messages that failed every delivery.',
    config: { ...base, queueCap: 100000 },
    fields: [],
  },
};

export const FIELD_META: Record<FieldKey, { label: string; unit?: string; min: number; max: number; step: number; percent?: boolean }> = {
  rps: { label: 'Request rate', unit: 'req/s', min: 0, max: 3000, step: 10 },
  readRatio: { label: 'Reads', unit: '%', min: 0, max: 1, step: 0.01, percent: true },
  servers: { label: 'Concurrency', min: 1, max: 5000, step: 1 },
  serviceMs: { label: 'Service time', unit: 'ms', min: 0.1, max: 5000, step: 0.1 },
  queueCap: { label: 'Queue limit', min: 0, max: 100000, step: 1 },
  timeoutMs: { label: 'Call timeout', unit: 'ms', min: 10, max: 30000, step: 10 },
  retries: { label: 'Retries', min: 0, max: 5, step: 1 },
  breaker: { label: 'Circuit breakers', min: 0, max: 1, step: 1 },
  hitRatio: { label: 'Warm hit ratio', unit: '%', min: 0, max: 1, step: 0.01, percent: true },
  errorRate: { label: 'Background errors', unit: '%', min: 0, max: 1, step: 0.01, percent: true },
  sloMs: { label: 'p95 target', unit: 'ms', min: 1, max: 60000, step: 1 },
  maxReceives: { label: 'Delivery attempts', min: 1, max: 10, step: 1 },
};

const ROUTERS: NodeType[] = ['client', 'cdn', 'gateway'];
/** Routers send each request to one target. Workers and services call every dependency. */
export const isRouter = (t: NodeType) => ROUTERS.includes(t);
export const isCacheLike = (t: NodeType) => t === 'cache' || t === 'cdn';
export const isCompute = (t: NodeType) => t === 'worker' || t === 'service';

export function makeNode(type: NodeType, id: string, name: string, x: number, y: number, config: Partial<NodeConfig> = {}, region = ''): AtlasNode {
  return { id, type, name, x, y, region, config: { ...CATALOG[type].config, ...config } };
}
