import type { NodeType } from '../model/types';

/** Each node type has its own silhouette, so the diagram reads by shape before colour or text. Size 180 x 80. */
export const SHAPES: Record<NodeType, { body: string; detail?: string; dashed?: boolean }> = {
  client: { body: 'M40 0H172A8 8 0 0 1 180 8V72A8 8 0 0 1 172 80H40A40 40 0 0 1 40 0Z' },
  cdn: { body: 'M40 0H140A40 40 0 0 1 140 80H40A40 40 0 0 1 40 0Z' },
  gateway: { body: 'M0 0H160L180 40L160 80H0Z' },
  worker: { body: 'M18 0H162L180 40L162 80H18L0 40Z' },
  service: { body: 'M0 0H180V80H0Z', detail: 'M9 0V80M171 0V80' },
  cache: { body: 'M0 0H180V80H0Z', detail: 'M5 0V-5H185V75H180M10 -5V-10H190V70H185' },
  primary: { body: 'M0 11C0 -3.5 180 -3.5 180 11V69C180 83.5 0 83.5 0 69Z', detail: 'M0 11C0 23 180 23 180 11' },
  replica: { body: 'M0 11C0 -3.5 180 -3.5 180 11V69C180 83.5 0 83.5 0 69Z', detail: 'M0 11C0 23 180 23 180 11', dashed: true },
  queue: { body: 'M10 0H170C183.5 0 183.5 80 170 80H10C-3.5 80 -3.5 0 10 0Z', detail: 'M170 0C159 0 159 80 170 80' },
  dlq: { body: 'M16 0H164L180 16V64L164 80H16L0 64V16Z', detail: 'M10 22V58' },
};
