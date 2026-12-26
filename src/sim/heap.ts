type Entry = { t: number; seq: number; fn: () => void };

/** Binary min-heap of timed events. Ties run in the order they were scheduled. */
export class EventHeap {
  private a: Entry[] = [];
  private seq = 0;

  get size() {
    return this.a.length;
  }

  peek() {
    return this.a.length ? this.a[0].t : Infinity;
  }

  push(t: number, fn: () => void) {
    const a = this.a;
    const e = { t, seq: this.seq++, fn };
    let i = a.length;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].t <= t) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = e;
  }

  pop(): Entry | undefined {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (!last || a.length === 0) return top;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= a.length) break;
      if (c + 1 < a.length && before(a[c + 1], a[c])) c++;
      if (!before(a[c], last)) break;
      a[i] = a[c];
      i = c;
    }
    a[i] = last;
    return top;
  }
}

const before = (x: Entry, y: Entry) => x.t < y.t || (x.t === y.t && x.seq < y.seq);
