import { makeNode as n } from './catalog';
import type { AtlasDoc, AtlasEdge } from './types';

const edge = (from: string, to: string, latencyMs = 1, share = 1): AtlasEdge => ({ id: `${from}>${to}`, from, to, latencyMs, share });

export type Preset = { id: string; title: string; summary: string; build: () => AtlasDoc };

export const PRESETS: Preset[] = [
  {
    id: 'commerce',
    title: 'Global Edge E-Commerce',
    summary: 'Cached storefront reads, a transactional checkout and async fulfilment.',
    build: () => ({
      version: 1, name: 'Global Edge E-Commerce', seed: 2026,
      nodes: [
        n('client', 'shoppers', 'Shoppers', 0, 160, { rps: 400, readRatio: 0.85 }),
        n('cdn', 'cdn', 'Edge CDN', 220, 160, { hitRatio: 0.6 }),
        n('gateway', 'gateway', 'API Gateway', 440, 160),
        n('worker', 'storefront', 'Storefront', 660, 20, { servers: 200 }),
        n('service', 'checkout', 'Checkout', 660, 300, { servers: 24, serviceMs: 10, queueCap: 80 }),
        n('cache', 'redis', 'Product Cache', 900, 0, { hitRatio: 0.9 }),
        n('replica', 'replica', 'Catalog Replica', 900, 120, { servers: 3, serviceMs: 28, sloMs: 120 }),
        n('primary', 'orders', 'Orders DB', 900, 240, { servers: 8, serviceMs: 14 }),
        n('queue', 'fulfil-q', 'Order Events', 660, 440),
        n('service', 'fulfil', 'Fulfilment', 900, 380, { servers: 10, serviceMs: 25, sloMs: 300 }),
        n('dlq', 'dlq', 'Failed Orders', 440, 440),
      ],
      edges: [
        edge('shoppers', 'cdn', 20), edge('cdn', 'gateway', 12),
        edge('gateway', 'storefront', 1, 0.8), edge('gateway', 'checkout', 1, 0.2),
        edge('storefront', 'redis'), edge('storefront', 'replica'), edge('storefront', 'orders', 1, 0.4),
        edge('checkout', 'orders'), edge('checkout', 'fulfil-q'),
        edge('fulfil-q', 'fulfil'), edge('fulfil-q', 'dlq'), edge('fulfil', 'orders'),
        edge('orders', 'replica', 2),
      ],
    }),
  },
  {
    id: 'streaming',
    title: 'High-Throughput Event Streaming Pipeline',
    summary: 'Ingest, enrich and store events through two queues, with a dashboard reading a replica.',
    build: () => ({
      version: 1, name: 'High-Throughput Event Streaming Pipeline', seed: 77,
      nodes: [
        n('client', 'devices', 'Devices', 0, 60, { rps: 900, readRatio: 0 }),
        n('worker', 'ingest', 'Ingest Worker', 220, 60, { servers: 400, serviceMs: 3 }),
        n('queue', 'raw', 'Raw Events', 440, 60),
        n('service', 'enrich', 'Enricher', 660, 60, { servers: 40, serviceMs: 14 }),
        n('cache', 'lookup', 'Device Lookup', 660, 200, { hitRatio: 0.97 }),
        n('queue', 'clean', 'Clean Events', 900, 60),
        n('service', 'writer', 'Batch Writer', 900, 200, { servers: 32, serviceMs: 8 }),
        n('primary', 'store', 'Event Store', 900, 340, { servers: 24, serviceMs: 10 }),
        n('dlq', 'dlq', 'Poison Events', 440, 200),
        n('client', 'analysts', 'Analysts', 0, 340, { rps: 60, readRatio: 1 }),
        n('gateway', 'query', 'Query API', 220, 340),
        n('replica', 'replica', 'Analytics Replica', 660, 340, { servers: 12, serviceMs: 35, sloMs: 150 }),
        n('worker', 'dash', 'Dashboard', 440, 340, { servers: 100, serviceMs: 6 }),
      ],
      edges: [
        edge('devices', 'ingest', 30), edge('ingest', 'raw'), edge('raw', 'enrich'), edge('raw', 'dlq'),
        edge('enrich', 'lookup'), edge('enrich', 'replica'), edge('enrich', 'clean'), edge('clean', 'writer'), edge('writer', 'store'),
        edge('store', 'replica', 2), edge('analysts', 'query', 25), edge('query', 'dash'), edge('dash', 'replica'),
      ],
    }),
  },
  {
    id: 'saas',
    title: 'Multi-Region SaaS API',
    summary: 'Two regions with local reads. All writes cross to the primary in us-west.',
    build: () => ({
      version: 1, name: 'Multi-Region SaaS API', seed: 411,
      nodes: [
        n('client', 'tenants', 'Tenants', 0, 200, { rps: 450, readRatio: 0.8 }),
        n('cdn', 'edge', 'Global Router', 220, 200, { hitRatio: 0.15, retries: 1, timeoutMs: 1200 }),
        n('gateway', 'gw-us', 'US Gateway', 440, 60, {}, 'us-west'),
        n('service', 'api-us', 'US API', 660, 60, { servers: 48, serviceMs: 10 }, 'us-west'),
        n('cache', 'cache-us', 'US Cache', 900, 0, { hitRatio: 0.85 }, 'us-west'),
        n('primary', 'db', 'Accounts DB', 900, 140, { servers: 12, serviceMs: 14 }, 'us-west'),
        n('gateway', 'gw-eu', 'EU Gateway', 440, 340, {}, 'eu-west'),
        n('service', 'api-eu', 'EU API', 660, 340, { servers: 48, serviceMs: 10, sloMs: 250 }, 'eu-west'),
        n('replica', 'db-eu', 'EU Replica', 900, 280, { servers: 12, serviceMs: 12 }, 'eu-west'),
        n('cache', 'cache-eu', 'EU Cache', 900, 400, { hitRatio: 0.85 }, 'eu-west'),
      ],
      edges: [
        edge('tenants', 'edge', 20), edge('edge', 'gw-us', 15, 0.6), edge('edge', 'gw-eu', 15, 0.4),
        edge('gw-us', 'api-us'), edge('gw-eu', 'api-eu'),
        edge('api-us', 'cache-us'), edge('api-us', 'db'),
        edge('api-eu', 'cache-eu'), edge('api-eu', 'db-eu'), edge('api-eu', 'db', 70),
        edge('db', 'db-eu', 70),
      ],
    }),
  },
];
