// Prüfstand des Trackers: npm run bench:vision [-- Suchmuster]

import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLIP_DIR, clipIds } from './clips.ts';
import { measure, type Outcome } from './measure.ts';

if (!isMainThread) {
  parentPort!.on('message', (id: string) => {
    let r: Outcome | { id: string; crash: string };
    try {
      r = measure(id);
    } catch (e) {
      r = { id, crash: String((e as Error).stack) };
    }
    parentPort!.postMessage(r);
  });
} else {
  const pattern = new RegExp(process.argv[2] ?? '.');
  const all = clipIds().filter((i) => pattern.test(i));
  if (all.length === 0) {
    console.log('Keine Videos: zuerst „npm run bench:clips“ starten.');
    process.exit(1);
  }
  const list = [...all];
  const out: Outcome[] = [];
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(4, all.length) }, async () => {
      const w = new Worker(new URL(import.meta.url), { workerData });
      w.setMaxListeners(200);
      for (let id = list.shift(); id; id = list.shift()) {
        const r = await new Promise<Outcome | { id: string; crash: string }>((ok, no) => {
          w.once('message', ok);
          w.once('error', no);
          w.postMessage(id);
        });
        if ('crash' in r) console.log(r.id, r.crash);
        else out.push(r);
      }
      await w.terminate();
    }),
  );
  out.sort((a, b) => a.id.localeCompare(b.id));
  const f = (v: number, n = 2): string => v.toFixed(n).padStart(6);
  const odd = out.filter((o) => !o.right || !o.tapRight || o.pair === false || o.error > 0.5 || o.found < 0.9);
  const show = process.argv.includes('--alle') ? out : odd;
  if (show.length) console.log('Szene'.padEnd(28), 'richtig sicher Tipp Paar | Versatz Fehler größter gefunden | ms Aufnahme Wahl genau Tipp');
  for (const o of show)
    console.log(
      o.id.padEnd(28),
      `${o.right ? '  ja  ' : ' NEIN '} ${o.sure ? '  ja  ' : '  -   '} ${o.tapRight ? ' ja ' : 'NEIN'} ${o.pair === undefined ? '  - ' : o.pair ? ' ja ' : 'NEIN'} |`,
      f(o.offset), f(o.error), f(o.worst), f(100 * o.found, 0) + '% |', f(o.addMs, 0), f(o.decideMs, 0), f(o.refineMs, 0), f(o.tapMs, 0),
    );
  const main = out.filter((o) => o.pair === undefined);
  const part = (g: Outcome[], p: (o: Outcome) => boolean): string => `${g.filter(p).length}/${g.length}`;
  const mean = (g: Outcome[], p: (o: Outcome) => number): number => g.reduce((a, o) => a + p(o), 0) / Math.max(1, g.length);
  const right = main.filter((o) => o.right);
  console.log(`\nRichtiges Objekt ohne Tipp:      ${part(main, (o) => o.right)}`);
  console.log(`Ohne Rückfrage weiter:           ${part(main, (o) => o.sure)}, davon falsch: ${main.filter((o) => o.sure && !o.right).length}`);
  console.log(`Nach einem Tipp richtig:         ${part(main, (o) => o.tapRight)}, im Mittel ${mean(main, (o) => o.tapMs).toFixed(0)} ms`);
  console.log(`Mittlerer Fehler:                ${mean(right, (o) => o.error).toFixed(2)} Pixel, gefunden ${(100 * mean(right, (o) => o.found)).toFixed(0)} % der Bilder`);
  console.log(`Zwei Objekte nie vertauscht:     ${part(out.filter((o) => o.pair !== undefined), (o) => !!o.pair)}`);
  console.log(`Rechenzeit je Szene:             ${mean(out, (o) => o.addMs + o.decideMs + o.refineMs).toFixed(0)} ms; Prüfstand ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  writeFileSync(join(CLIP_DIR, 'ergebnis.txt'), JSON.stringify(out));
}
