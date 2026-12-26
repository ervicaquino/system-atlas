import { isCacheLike } from '../model/catalog';
import type { AtlasDoc, AtlasNode, FaultKind, StandingFault } from '../model/types';
import type { Snapshot } from '../sim/engine';
import type { Selection } from './Canvas';

const canTake = (n: AtlasNode, kind: FaultKind) => {
  if (n.type === 'dlq') return false;
  if (n.type === 'client') return kind === 'spike';
  if (n.type === 'queue') return kind !== 'flush';
  return true;
};

/** The selected node if the fault makes sense there, otherwise the usual suspect for that fault. */
export function chaosTarget(doc: AtlasDoc, selection: Selection, kind: FaultKind): AtlasNode | undefined {
  const chosen = selection?.kind === 'node' ? doc.nodes.find((n) => n.id === selection.id) : undefined;
  if (chosen && canTake(chosen, kind)) return chosen;
  const first = (test: (n: AtlasNode) => boolean) => doc.nodes.find((n) => canTake(n, kind) && test(n));
  if (kind === 'spike') return first((n) => n.type === 'client') ?? first(() => true);
  if (kind === 'kill') return first((n) => n.type === 'primary') ?? first(() => true);
  if (kind === 'flush') return first((n) => n.type === 'cache') ?? first((n) => isCacheLike(n.type)) ?? first(() => true);
  return doc.nodes.filter((n) => canTake(n, kind) && n.region).at(-1) ?? first((n) => n.type === 'primary') ?? first(() => true);
}

/** Latency covers a whole region, so two latency faults in one region are the same fault. */
export function sameFault(doc: AtlasDoc, a: StandingFault, b: StandingFault) {
  if (a.kind !== b.kind) return false;
  if (a.node === b.node) return true;
  const region = (id: string) => doc.nodes.find((n) => n.id === id)?.region;
  return a.kind === 'latency' && !!region(a.node) && region(a.node) === region(b.node);
}

const title = (kind: FaultKind, n: AtlasNode | undefined) => {
  if (kind === 'spike') return '10× Traffic Spike';
  if (kind === 'kill') return !n || n.type === 'primary' ? 'Kill Primary DB' : 'Kill Node';
  if (kind === 'flush') return !n || isCacheLike(n.type) ? 'Flush Cache' : 'Cold Start';
  return 'Inject 400 ms Latency';
};

type Props = {
  doc: AtlasDoc;
  snap: Snapshot | null;
  selection: Selection;
  faults: StandingFault[];
  onToggle: (kind: FaultKind, node: string) => void;
  onClear: () => void;
};

export function Chaos({ doc, snap, selection, faults, onToggle, onClear }: Props) {
  return (
    <section className="chaos" aria-label="Chaos controls">
      {(['spike', 'kill', 'flush', 'latency'] as const).map((kind) => {
        const n = chaosTarget(doc, selection, kind);
        const on = !!n && (kind === 'flush' ? (snap?.nodes[n.id]?.warmth ?? 1) < 0.95 : faults.some((f) => sameFault(doc, f, { node: n.id, kind })));
        const where = !n ? 'Nothing to target' : kind === 'latency' && n.region ? `into ${n.region}` : n.name;
        return (
          <button key={kind} type="button" className="fault" aria-pressed={on} disabled={!n} data-testid={`fault-${kind}`} onClick={() => n && onToggle(kind, n.id)}>
            <strong>{title(kind, n)}</strong>
            <span>{on && kind === 'flush' ? `${where} is warming up` : where}</span>
          </button>
        );
      })}
      <button type="button" className="clear" disabled={!faults.length} onClick={onClear}>
        {faults.length ? `Clear ${faults.length} fault${faults.length > 1 ? 's' : ''}` : 'No faults active'}
      </button>
    </section>
  );
}
