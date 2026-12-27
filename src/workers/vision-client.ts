// Seite → Rechenprozess, als gewöhnliche asynchrone Aufrufe.

import type { Answers, Ask, Reply, Request } from './protocol.ts';

export class VisionClient {
  private worker: Worker | null = null;
  private next = 1;
  private open = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();

  ask<K extends Ask['kind']>(ask: Extract<Ask, { kind: K }>, transfer: Transferable[] = []): Promise<Answers[K]> {
    const w = (this.worker ??= this.create());
    const id = this.next++;
    return new Promise((ok, fail) => {
      this.open.set(id, { ok: ok as (v: unknown) => void, fail });
      w.postMessage({ id, ask } satisfies Request, transfer);
    });
  }

  /** Bricht alles ab und gibt den Speicher der Bilder frei. */
  reset(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const o of this.open.values()) o.fail(new Error('abgebrochen'));
    this.open.clear();
  }

  private create(): Worker {
    const w = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Reply>) => {
      const r = e.data;
      const o = this.open.get(r.id);
      this.open.delete(r.id);
      if (r.ok) o?.ok(r.value);
      else o?.fail(new Error(r.error));
    };
    w.onerror = (e) => {
      const error = new Error(e.message || 'Der Rechenprozess ist abgebrochen.');
      for (const o of this.open.values()) o.fail(error);
      this.open.clear();
      w.terminate();
      if (this.worker === w) this.worker = null;
    };
    return w;
  }
}
