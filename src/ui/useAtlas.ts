import { useReducer } from 'react';
import type { AtlasDoc, AtlasEdge, AtlasNode } from '../model/types';
import type { Selection } from './Canvas';

export type State = { doc: AtlasDoc; past: AtlasDoc[]; future: AtlasDoc[]; selection: Selection; /** bumped when a different diagram is loaded */ load: number };

export type Action =
  | { type: 'load'; doc: AtlasDoc }
  | { type: 'addNode'; node: AtlasNode }
  | { type: 'patchNode'; id: string; patch: Partial<AtlasNode>; coalesce?: boolean }
  | { type: 'addEdge'; edge: AtlasEdge }
  | { type: 'patchEdge'; id: string; patch: Partial<AtlasEdge>; coalesce?: boolean }
  | { type: 'remove'; target: NonNullable<Selection> }
  | { type: 'select'; selection: Selection }
  | { type: 'undo' }
  | { type: 'redo' };

const LIMIT = 80;
const alive = (doc: AtlasDoc, s: Selection): Selection =>
  s && (s.kind === 'node' ? doc.nodes : doc.edges).some((x) => x.id === s.id) ? s : null;

function commit(s: State, doc: AtlasDoc, extra: Partial<State> = {}, coalesce = false): State {
  return {
    ...s, doc, future: [],
    past: coalesce ? s.past : [...s.past.slice(-LIMIT + 1), s.doc],
    selection: alive(doc, s.selection),
    ...extra,
  };
}

export function reducer(s: State, a: Action): State {
  const { doc } = s;
  switch (a.type) {
    case 'load':
      return commit(s, a.doc, { selection: null, load: s.load + 1 });
    case 'addNode':
      return commit(s, { ...doc, nodes: [...doc.nodes, a.node] }, { selection: { kind: 'node', id: a.node.id } });
    case 'patchNode':
      return commit(s, { ...doc, nodes: doc.nodes.map((n) => (n.id === a.id ? { ...n, ...a.patch } : n)) }, {}, a.coalesce);
    case 'addEdge':
      return commit(s, { ...doc, edges: [...doc.edges, a.edge] }, { selection: { kind: 'edge', id: a.edge.id } });
    case 'patchEdge':
      return commit(s, { ...doc, edges: doc.edges.map((e) => (e.id === a.id ? { ...e, ...a.patch } : e)) }, {}, a.coalesce);
    case 'remove': {
      const { kind, id } = a.target;
      return commit(s, kind === 'edge'
        ? { ...doc, edges: doc.edges.filter((e) => e.id !== id) }
        : { ...doc, nodes: doc.nodes.filter((n) => n.id !== id), edges: doc.edges.filter((e) => e.from !== id && e.to !== id) });
    }
    case 'select':
      return s.selection?.id === a.selection?.id && s.selection?.kind === a.selection?.kind ? s : { ...s, selection: a.selection };
    case 'undo': {
      const prev = s.past.at(-1);
      if (!prev) return s;
      return { ...s, doc: prev, past: s.past.slice(0, -1), future: [doc, ...s.future], selection: alive(prev, s.selection), load: s.load + (prev.name !== doc.name ? 1 : 0) };
    }
    case 'redo': {
      const next = s.future[0];
      if (!next) return s;
      return { ...s, doc: next, past: [...s.past, doc], future: s.future.slice(1), selection: alive(next, s.selection), load: s.load + (next.name !== doc.name ? 1 : 0) };
    }
  }
}

export const useAtlas = (initial: () => AtlasDoc) =>
  useReducer(reducer, null, (): State => ({ doc: initial(), past: [], future: [], selection: null, load: 0 }));
