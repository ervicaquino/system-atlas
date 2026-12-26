import { useEffect, useState } from 'react';
import { CATALOG, FIELD_META, isRouter, type FieldKey } from '../model/catalog';
import { connectionProblem } from '../model/graph';
import type { AtlasDoc, AtlasEdge, AtlasNode, NodeConfig } from '../model/types';
import type { Snapshot } from '../sim/engine';
import { meanWaitMs, utilisation } from '../sim/queueing';
import type { Selection } from './Canvas';
import { fmtClock, fmtCount, fmtMs, fmtPct, STATUS_LABEL } from './theme';

type NumberFieldProps = { label: string; unit?: string; value: number; min: number; max: number; step: number; onCommit: (v: number) => void };

/** Edits as text and applies on blur or Enter, so half-typed numbers never reach the simulator. */
function NumberField({ label, unit, value, min, max, step, onCommit }: NumberFieldProps) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (!text.trim() || !Number.isFinite(v)) return setText(String(value));
    let next = Math.min(max, Math.max(min, v));
    if (step === 1) next = Math.round(next);
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <label className="field">
      <span>{label}</span>
      <span className="input">
        <input type="number" inputMode="decimal" value={text} min={min} max={max} step={step} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
        {unit && <em>{unit}</em>}
      </span>
    </label>
  );
}

function TextField({ label, value, max, placeholder, required, onCommit }: { label: string; value: string; max: number; placeholder?: string; required?: boolean; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const v = text.trim();
    if (required && !v) return setText(value);
    if (v !== value) onCommit(v);
  };
  return (
    <label className="field">
      <span>{label}</span>
      <span className="input"><input type="text" value={text} maxLength={max} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} /></span>
    </label>
  );
}

type Props = {
  doc: AtlasDoc;
  snap: Snapshot | null;
  selection: Selection;
  onNode: (id: string, patch: Partial<AtlasNode>) => void;
  onEdge: (id: string, patch: Partial<AtlasEdge>) => void;
  onConnect: (from: string, to: string) => void;
  onDelete: (s: NonNullable<Selection>) => void;
};

function NodePanel({ node, ...p }: Props & { node: AtlasNode }) {
  const { doc, snap } = p;
  const meta = CATALOG[node.type];
  const s = snap?.nodes[node.id];
  const c = node.config;
  const setCfg = (key: FieldKey, v: NodeConfig[FieldKey]) => p.onNode(node.id, { config: { ...c, [key]: v } });
  const targets = doc.nodes.filter((n) => !connectionProblem(doc, node.id, n.id));
  const leaf = node.type === 'primary' || node.type === 'replica';
  const rho = s ? utilisation(s.rate, c.serviceMs, c.servers) : 0;
  const wait = s ? meanWaitMs(s.rate, c.serviceMs, c.servers) : 0;
  return (
    <>
      <p className="blurb"><strong>{meta.label}.</strong> {meta.blurb}</p>
      {s && (
        <dl className="stats">
          <div><dt>State</dt><dd className={`is-${s.status}`}>{STATUS_LABEL[s.status]}</dd></div>
          <div><dt>Incoming</dt><dd>{fmtCount(s.rate)}/s</dd></div>
          <div><dt>{node.type === 'queue' ? 'Lag p95' : 'p95'}</dt><dd>{fmtMs(s.p95)}</dd></div>
          <div><dt>Errors</dt><dd>{fmtPct(s.errorRate)}</dd></div>
          {node.type !== 'client' && <div><dt>Waiting</dt><dd>{fmtCount(s.waiting)}</dd></div>}
          {s.hitRatio !== null && <div><dt>Hit ratio</dt><dd>{fmtPct(s.hitRatio)}</dd></div>}
          {meta.fields.includes('servers') && <div><dt>Busy</dt><dd>{fmtPct(s.utilisation)}</dd></div>}
          {leaf && <div><dt>Offered load</dt><dd>{fmtPct(rho)}</dd></div>}
        </dl>
      )}
      {leaf && s && s.rate > 0 && (
        <p className="theory">
          {rho >= 1
            ? `Queueing theory: at ${fmtCount(s.rate)}/s this needs ${Math.ceil((s.rate * c.serviceMs) / 1000 + 0.001)} connections and has ${c.servers}, so the backlog grows until requests are rejected.`
            : `Queueing theory (M/M/c) predicts a mean wait of ${fmtMs(wait)} at this load.`}
        </p>
      )}
      <TextField label="Name" value={node.name} max={40} required onCommit={(name) => p.onNode(node.id, { name })} />
      <TextField label="Region" value={node.region} max={24} placeholder="None" onCommit={(region) => p.onNode(node.id, { region })} />
      {meta.fields.map((key) => {
        const m = FIELD_META[key];
        if (key === 'breaker')
          return (
            <label className="field check" key={key}><span>{m.label}</span><input type="checkbox" checked={c.breaker} onChange={(e) => setCfg('breaker', e.target.checked)} /></label>
          );
        const f = m.percent ? 100 : 1;
        return <NumberField key={`${node.id}-${key}`} label={m.label} unit={m.unit} value={Math.round((c[key] as number) * f * 100) / 100} min={m.min * f} max={m.max * f} step={m.percent ? 1 : m.step} onCommit={(v) => setCfg(key, v / f)} />;
      })}
      {targets.length > 0 && (
        <label className="field">
          <span>Connect to</span>
          <span className="input">
            <select value="" onChange={(e) => e.target.value && p.onConnect(node.id, e.target.value)}>
              <option value="">Choose a node</option>
              {targets.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
            </select>
          </span>
        </label>
      )}
      <button type="button" className="danger" onClick={() => p.onDelete({ kind: 'node', id: node.id })}>Delete {node.name}</button>
    </>
  );
}

function EdgePanel({ edge, ...p }: Props & { edge: AtlasEdge }) {
  const from = p.doc.nodes.find((n) => n.id === edge.from)!;
  const to = p.doc.nodes.find((n) => n.id === edge.to)!;
  const s = p.snap?.edges[edge.id];
  const shared = from.type !== 'queue' && from.type !== 'primary';
  const breakerText = { closed: 'Closed', open: 'Open', 'half-open': 'Testing' }[s?.breaker ?? 'closed'];
  const usesBreaker = from.config.breaker && shared;
  return (
    <>
      <p className="blurb"><strong>{from.name} to {to.name}.</strong> {from.type === 'primary' ? 'Replicates every write.' : from.type === 'queue' ? 'Delivers messages.' : isRouter(from.type) ? 'Share is this route’s weight against the others.' : 'Share is how many requests make this call.'}</p>
      {s && (
        <dl className="stats">
          <div><dt>Calls</dt><dd>{fmtCount(s.rate)}/s</dd></div>
          <div><dt>p95</dt><dd>{fmtMs(s.p95)}</dd></div>
          <div><dt>Errors</dt><dd>{fmtPct(s.errorRate)}</dd></div>
          <div><dt>Breaker</dt><dd className={usesBreaker ? { closed: 'is-healthy', open: 'is-outage', 'half-open': 'is-degraded' }[s.breaker] : ''}>{usesBreaker ? breakerText : 'Off'}</dd></div>
        </dl>
      )}
      {shared && <NumberField key={`${edge.id}-share`} label="Share" unit="%" value={Math.round(edge.share * 100)} min={0} max={100} step={1} onCommit={(v) => p.onEdge(edge.id, { share: v / 100 })} />}
      <NumberField key={`${edge.id}-lat`} label="Round trip" unit="ms" value={edge.latencyMs} min={0} max={5000} step={0.5} onCommit={(v) => p.onEdge(edge.id, { latencyMs: v })} />
      <button type="button" className="danger" onClick={() => p.onDelete({ kind: 'edge', id: edge.id })}>Delete connection</button>
    </>
  );
}

export function Inspector(p: Props) {
  const node = p.selection?.kind === 'node' ? p.doc.nodes.find((n) => n.id === p.selection!.id) : undefined;
  const edge = p.selection?.kind === 'edge' ? p.doc.edges.find((e) => e.id === p.selection!.id) : undefined;
  const log = p.snap?.log ?? [];
  return (
    <aside className="inspector" aria-label="Inspector">
      {node || edge ? (
        <div className="panel" key={node?.id ?? edge?.id}>
          <h2>{node ? node.name : 'Connection'}</h2>
          {node ? <NodePanel {...p} node={node} /> : <EdgePanel {...p} edge={edge!} />}
        </div>
      ) : (
        <div className="panel">
          <h2>Timeline</h2>
          {log.length ? (
            <ol className="log" data-testid="log">
              {log.map((l) => <li key={l.id} className={`log-${l.tone}`}><time>{fmtClock(l.t)}</time><span>{l.text}</span></li>)}
            </ol>
          ) : (
            <p className="blurb">{p.snap ? 'Running normally. Trigger a fault and each knock-on failure appears here in order.' : 'Press Play, then trigger a fault. Each knock-on failure appears here in order.'} Select any node or connection to change its settings.</p>
          )}
        </div>
      )}
    </aside>
  );
}
