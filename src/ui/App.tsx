import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CATALOG, makeNode } from '../model/catalog';
import { connectionProblem, defaultLatency, ImportError, MAX_NODES, newId, NODE_H, NODE_W, parseDoc, serializeDoc, snap as snapTo } from '../model/graph';
import { PRESETS } from '../model/presets';
import type { AtlasDoc, FaultKind, NodeType, StandingFault } from '../model/types';
import { Engine, type Snapshot } from '../sim/engine';
import { Canvas, type CanvasApi, type Selection } from './Canvas';
import { Chaos, sameFault } from './Chaos';
import { exportJson, exportPng, exportSvg } from './exporters';
import { edgeCurve } from './geometry';
import { regionKey } from './Diagram';
import { Inspector } from './Inspector';
import { Metrics } from './Metrics';
import { PacketLayer } from './packets';
import { Parts } from './Parts';
import { fmtClock } from './theme';
import { useAtlas } from './useAtlas';

const STORE = 'system-atlas:diagram';
const SPEEDS = [0.25, 1, 4];
const TABS = ['Metrics', 'Chaos', 'Parts', 'Inspect'] as const;
type Tab = (typeof TABS)[number];

function initialDoc(): AtlasDoc {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved) return parseDoc(saved);
  } catch {
    // Storage blocked or the saved diagram is unreadable: start from the first preset.
  }
  return PRESETS[0].build();
}

export function App() {
  const [state, dispatch] = useAtlas(initialDoc);
  const { doc, selection, load } = state;
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [faults, setFaults] = useState<StandingFault[]>([]);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [lagging, setLagging] = useState(false);
  const [notice, setNotice] = useState<{ text: string; id: number } | null>(null);
  const [tab, setTab] = useState<Tab>('Metrics');
  const [menu, setMenu] = useState(false);
  const canvasApi = useRef<CanvasApi | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const [packets] = useState(() => new PacketLayer());
  const engine = useRef<Engine | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;

  const say = useCallback((text: string) => setNotice({ text, id: Date.now() }), []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // A new engine for each loaded diagram or restart. Declared before the setDoc effect so it runs first.
  useEffect(() => {
    const e = new Engine(docRef.current);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    e.onHop = (edge, kind) => {
      if (!still.matches) packets.emit(edge, kind);
    };
    engine.current = e;
    packets.clear();
    setSnap(null);
    setFaults([]);
    setLagging(false);
  }, [load, epoch, packets]);

  useEffect(() => {
    engine.current?.setDoc(doc);
    packets.curves = new Map(doc.edges.map((e) => [e.id, edgeCurve(doc.nodes.find((n) => n.id === e.from)!, doc.nodes.find((n) => n.id === e.to)!)]));
    setFaults((f) => (f.every((x) => doc.nodes.some((n) => n.id === x.node)) ? f : f.filter((x) => doc.nodes.some((n) => n.id === x.node))));
    const t = setTimeout(() => {
      try {
        localStorage.setItem(STORE, serializeDoc(doc));
      } catch {
        // Private browsing or full storage: the diagram just won't be remembered.
      }
    }, 400);
    return () => clearTimeout(t);
  }, [doc, packets]);

  const publish = useCallback(() => {
    const s = engine.current!.snapshot();
    const target = new Map(docRef.current.edges.map((e) => [e.id, e.to]));
    packets.rate = (id) => s.edges[id]?.rate ?? 0;
    packets.slow = (id) => s.nodes[target.get(id) ?? '']?.status === 'degraded';
    setSnap(s);
  }, [packets]);

  useEffect(() => {
    engine.current?.setFaults(faults);
    if (engine.current && engine.current.now > 0) publish();
  }, [faults, publish]);

  useEffect(() => {
    if (!running) return;
    let raf = 0;
    let prev = performance.now();
    let shown = 0;
    let asked = 0, got = 0;
    const frame = (t: number) => {
      const wall = Math.min(60, Math.max(0, t - prev));
      prev = t;
      packets.wall += wall;
      const want = wall * speed;
      asked += want;
      got += engine.current!.advance(want, 9);
      if (t - shown > 200) {
        shown = t;
        setLagging(asked > 0 && got / asked < 0.9);
        asked = got = 0;
        publish();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [running, speed, publish, packets]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      } else if (e.key === ' ' && !el.closest('button, a, [role="button"]')) {
        e.preventDefault();
        setRunning((r) => !r);
      } else if (e.key === 'Escape') {
        setMenu(false);
        dispatch({ type: 'select', selection: null });
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selection && !el.closest('button, a')) {
        e.preventDefault();
        dispatch({ type: 'remove', target: selection });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [selection, dispatch]);

  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => {
      if (!menuBox.current?.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [menu]);

  const select = (s: Selection) => {
    dispatch({ type: 'select', selection: s });
  };

  const connect = (from: string, to: string) => {
    const problem = connectionProblem(doc, from, to);
    if (problem) return say(problem);
    const a = doc.nodes.find((n) => n.id === from)!, b = doc.nodes.find((n) => n.id === to)!;
    dispatch({ type: 'addEdge', edge: { id: newId('edge', doc.edges.map((e) => e.id)), from, to, share: 1, latencyMs: defaultLatency(a, b) } });
  };

  const add = (type: NodeType, at?: { x: number; y: number }) => {
    if (doc.nodes.length >= MAX_NODES) return say(`Diagrams are limited to ${MAX_NODES} nodes.`);
    const p = at ? canvasApi.current?.toWorld(at.x, at.y) : canvasApi.current?.center();
    if (!p) return; // dropped outside the canvas
    let x = snapTo(p.x - NODE_W / 2);
    let y = snapTo(p.y - NODE_H / 2);
    if (!at) {
      const clash = () => doc.nodes.some((n) => Math.abs(n.x - x) < NODE_W + 10 && Math.abs(n.y - y) < NODE_H + 10);
      for (let i = 0; i < 40 && clash(); i++) y += 20;
    }
    const label = CATALOG[type].label;
    const same = doc.nodes.filter((n) => n.type === type).length;
    dispatch({ type: 'addNode', node: makeNode(type, newId(type, doc.nodes.map((n) => n.id)), same ? `${CATALOG[type].short} ${same + 1}` : label, x, y) });
  };

  const toggleFault = (kind: FaultKind, node: string) => {
    if (kind === 'flush') {
      engine.current!.flush(node);
      if (engine.current!.now > 0) publish();
    } else setFaults((f) => {
        const rest = f.filter((x) => !sameFault(doc, x, { node, kind }));
        return rest.length < f.length ? rest : [...f, { node, kind }];
      });
    setRunning(true);
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2_000_000) return say('That file is too large to be a SystemAtlas diagram.');
    try {
      const next = parseDoc(await file.text());
      dispatch({ type: 'load', doc: next });
      say(`Imported ${next.name}.`);
    } catch (e) {
      say(e instanceof ImportError ? e.message : 'That file couldn’t be read.');
    }
  };

  const badges = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const f of faults) {
      const region = f.kind === 'latency' && doc.nodes.find((n) => n.id === f.node)?.region;
      (out[region ? regionKey(region) : f.node] ??= []).push(f.kind === 'spike' ? '10× traffic' : f.kind === 'kill' ? 'Killed' : '+400 ms');
    }
    for (const [id, n] of Object.entries(snap?.nodes ?? {})) if (n.warmth < 0.6) (out[id] ??= []).push('Cold');
    return out;
  }, [faults, snap, doc]);

  const exportImage = async (kind: 'svg' | 'png') => {
    setMenu(false);
    try {
      await (kind === 'svg' ? exportSvg : exportPng)({ doc, snap, faults: badges });
    } catch {
      say(`The ${kind.toUpperCase()} couldn’t be created. Try a smaller diagram or export JSON.`);
    }
  };

  const preset = PRESETS.find((p) => p.title === doc.name);

  return (
    <div className="app" data-tab={tab}>
      <header className="top">
        <a className="home" href="https://erviclabs.com">← Ervic Labs</a>
        <h1>SystemAtlas</h1>
        <label className="preset">
          <span className="sr">Architecture</span>
          <select
            value={preset?.id ?? 'custom'} data-testid="preset"
            onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value);
              if (p) dispatch({ type: 'load', doc: p.build() });
              else if (e.target.value === 'blank')
                dispatch({ type: 'load', doc: { version: 1, name: 'Untitled architecture', seed: 1, nodes: [], edges: [] } });
            }}
          >
            {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            {!preset && <option value="custom">{doc.name}</option>}
            <option value="blank">New blank diagram</option>
          </select>
        </label>
        <div className="transport">
          <button type="button" className="play" onClick={() => setRunning((r) => !r)} aria-label={running ? 'Pause' : 'Play'} data-testid="play">
            <svg viewBox="0 0 16 16" aria-hidden="true">{running ? <path d="M3 2H7V14H3ZM9 2H13V14H9Z" /> : <path d="M3 1.5L14 8L3 14.5Z" />}</svg>
            <span>{running ? 'Pause' : 'Play'}</span>
          </button>
          <div className="speed" role="group" aria-label="Simulation speed">
            {SPEEDS.map((s) => <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)}>{s}×</button>)}
          </div>
          <output className={lagging ? 'clock lag' : 'clock'} title={lagging ? 'There is more traffic than this device can simulate in real time, so the clock is running slow.' : 'Simulated time'}>
            {fmtClock(snap?.now ?? 0)}
          </output>
        </div>
        <div className="edit">
          <button type="button" className="restart" onClick={() => setEpoch((n) => n + 1)}>Restart</button>
          <button type="button" className="undo" disabled={!state.past.length} onClick={() => dispatch({ type: 'undo' })}>Undo</button>
          <button type="button" className="redo" disabled={!state.future.length} onClick={() => dispatch({ type: 'redo' })}>Redo</button>
          <div className="menu" ref={menuBox}>
            <button type="button" aria-expanded={menu} onClick={() => setMenu((m) => !m)} data-testid="file-menu">File</button>
            {menu && (
              <div className="menu-list">
                <button type="button" onClick={() => { setMenu(false); fileInput.current?.click(); }}>Import JSON</button>
                <button type="button" onClick={() => { setMenu(false); exportJson(doc); }}>Export JSON</button>
                <button type="button" onClick={() => exportImage('svg')}>Export SVG</button>
                <button type="button" onClick={() => exportImage('png')}>Export PNG</button>
              </div>
            )}
          </div>
          <input
            ref={fileInput} type="file" accept=".json,application/json" hidden data-testid="import"
            onChange={(e) => {
              void importFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <Parts onAdd={add} />
      <main>
        <Canvas
          doc={doc} snap={snap} faults={badges} selection={selection} packets={packets} api={canvasApi} fitKey={load}
          onSelect={select} onConnect={connect}
          onMove={(id, x, y, first) => dispatch({ type: 'patchNode', id, patch: { x, y }, coalesce: !first })}
          onDelete={(target) => dispatch({ type: 'remove', target })}
        />
      </main>
      <Chaos doc={doc} snap={snap} selection={selection} faults={faults} onToggle={toggleFault} onClear={() => setFaults([])} />
      <Metrics history={snap?.history ?? []} />
      <Inspector
        doc={doc} snap={snap} selection={selection} onConnect={connect}
        onNode={(id, patch) => dispatch({ type: 'patchNode', id, patch })}
        onEdge={(id, patch) => dispatch({ type: 'patchEdge', id, patch })}
        onDelete={(target) => dispatch({ type: 'remove', target })}
      />
      <nav className="tabs" aria-label="Panels">
        {TABS.map((t) => <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>{t === 'Inspect' && !selection ? 'Timeline' : t}</button>)}
      </nav>
      <div className="notice" role="status" aria-live="polite">{notice && <p key={notice.id}>{notice.text}</p>}</div>
    </div>
  );
}
