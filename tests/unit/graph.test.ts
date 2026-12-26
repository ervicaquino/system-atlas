import { describe, expect, it } from 'vitest';
import { connectionProblem, ImportError, parseDoc, serializeDoc, snap } from '../../src/model/graph';
import { PRESETS } from '../../src/model/presets';

const doc = PRESETS[0].build();

describe('diagram files', () => {
  it.each(PRESETS.map((p) => [p.title, p] as const))('%s survives export and import', (_t, p) => {
    expect(parseDoc(serializeDoc(p.build()))).toEqual(p.build());
  });

  it.each([
    ['not json', '{', 'valid JSON'],
    ['wrong shape', '{"version":2}', 'SystemAtlas diagram'],
    ['unknown type', '{"version":1,"nodes":[{"id":"a","type":"mainframe","name":"A"}],"edges":[]}', 'unknown type'],
    ['duplicate id', '{"version":1,"nodes":[{"id":"a","type":"client","name":"A"},{"id":"a","type":"cdn","name":"B"}],"edges":[]}', 'share the id'],
    ['dangling edge', '{"version":1,"nodes":[{"id":"a","type":"client","name":"A"}],"edges":[{"id":"e","from":"a","to":"z"}]}', 'must exist'],
    ['non-numeric config', '{"version":1,"nodes":[{"id":"a","type":"client","name":"A","config":{"rps":"lots"}}],"edges":[]}', 'must be a number'],
  ])('rejects %s with a readable reason', (_n, text, reason) => {
    expect(() => parseDoc(text)).toThrow(ImportError);
    expect(() => parseDoc(text)).toThrow(reason);
  });

  it('clamps out-of-range settings', () => {
    const d = parseDoc('{"version":1,"nodes":[{"id":"a","type":"client","name":"A","x":33,"config":{"rps":1e9,"servers":-4}}],"edges":[]}');
    expect(d.nodes[0].config.rps).toBe(3000);
    expect(d.nodes[0].config.servers).toBe(1);
    expect(d.nodes[0].x).toBe(40);
  });
});

describe('wiring rules', () => {
  it('allows sensible connections and explains the rest', () => {
    expect(connectionProblem(doc, 'gateway', 'redis')).toBeNull();
    expect(connectionProblem(doc, 'gateway', 'gateway')).toMatch(/itself/);
    expect(connectionProblem(doc, 'cdn', 'gateway')).toMatch(/already/);
    expect(connectionProblem(doc, 'checkout', 'shoppers')).toMatch(/only send/);
    expect(connectionProblem(doc, 'checkout', 'dlq')).toMatch(/Only a message queue/);
    expect(connectionProblem(doc, 'orders', 'redis')).toMatch(/replicate/);
    expect(connectionProblem(doc, 'fulfil', 'gateway')).toMatch(/loop/);
  });

  it('snaps to the grid', () => {
    expect(snap(29)).toBe(20);
    expect(snap(31)).toBe(40);
  });
});
