export const NODE_TYPES = [
  'client', 'cdn', 'gateway', 'worker', 'service', 'cache', 'primary', 'replica', 'queue', 'dlq',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export type NodeConfig = {
  /** client: requests per second it generates */
  rps: number;
  /** client: fraction of requests that are reads */
  readRatio: number;
  /** requests handled at once (threads, isolates or connections) */
  servers: number;
  /** mean service time, excluding downstream calls */
  serviceMs: number;
  /** requests allowed to wait before new ones are rejected */
  queueCap: number;
  /** how long this node waits on a downstream call */
  timeoutMs: number;
  /** extra attempts after a failed downstream call */
  retries: number;
  /** guard each outgoing call with a circuit breaker */
  breaker: boolean;
  /** cache/CDN: hit ratio once warm */
  hitRatio: number;
  /** background failure rate */
  errorRate: number;
  /** p95 above this marks the node degraded */
  sloMs: number;
  /** queue: deliveries before a message goes to the dead-letter queue */
  maxReceives: number;
};

export type AtlasNode = {
  id: string;
  type: NodeType;
  name: string;
  x: number;
  y: number;
  region: string;
  config: NodeConfig;
};

export type AtlasEdge = {
  id: string;
  from: string;
  to: string;
  /** Routers use it as a relative weight; workers and services as the fraction of requests that make the call. */
  share: number;
  /** network round trip */
  latencyMs: number;
};

export type AtlasDoc = {
  version: 1;
  name: string;
  seed: number;
  nodes: AtlasNode[];
  edges: AtlasEdge[];
};

export const FAULT_KINDS = ['spike', 'kill', 'flush', 'latency'] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];
/** Flush is a one-off event, so only the other three persist as toggles. */
export type StandingFault = { node: string; kind: Exclude<FaultKind, 'flush'> };
