// Prüft die ganze Rechenkette am Prüfstand: Video → Bahn → g, Beschleunigung, Schwingungsdauer.
//   node tests/bench/physics.ts [Suchmuster]

import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { fitPolynomial } from '../../src/physics/fit.ts';
import { analyseMotion } from '../../src/physics/motion.ts';
import { VisionSession } from '../../src/vision/session.ts';
import { clipIds, loadClip } from './clips.ts';

interface Value {
  id: string;
  what: string;
  got: number;
  want: number;
  kind: string;
}

function evaluate(id: string): Value | null {
  const { meta, frames } = loadClip(id);
  const s = new VisionSession();
  for (const f of frames) s.add(f);
  const best = s.decide()[0];
  const track = best && s.refine(best);
  if (!track) return null;
  const spots = track.points.flatMap((p, i) => (p ? [{ t: meta.times[i]!, x: p.x, y: p.y, q: p.q }] : []));
  // Maßstab der Szene: `ppm` Bildpunkte je Meter bei 1280 Bildpunkten Breite
  const m = analyseMotion(spots, { scale: 1280 / (meta.w * meta.ppm) });
  if (!m) return null;
  const first = m.phases.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
  const inside = m.t.map((t, i) => ({ t, i })).filter((q) => q.t >= first.from && q.t < first.to);
  const fit = (c: number): number => 2 * (fitPolynomial(inside.map((q) => q.t), inside.map((q) => m.channels[c]!.raw[q.i]!), 2)?.c[2] ?? 0);
  if (meta.measures.g) {
    // Beim Fall zählt die längste freie Strecke; nach dem Aufprall zeigt s zurück
    const got = m.kind === 'gerade' ? Math.abs(fit(0)) : m.channels[1] ? -fit(1) : 0;
    return { id, what: 'g', got, want: meta.measures.g, kind: m.kind };
  }
  if (meta.measures.a) return { id, what: 'a', got: Math.abs(fit(0)), want: meta.measures.a, kind: m.kind };
  if (meta.measures.period) {
    // Nulldurchgänge der Kurve
    const c = m.channels[0]!;
    if (m.circle && c.raw[c.raw.length - 1]! > 4 * m.circle.r * (1280 / (meta.w * meta.ppm))) {
      // Kreis: Umfang durch Geschwindigkeit
      // Die Scheibe läuft erst an, deshalb zählt die zweite Hälfte
      const half = m.t.length >> 1;
      const line = fitPolynomial(m.t.slice(half), c.raw.slice(half), 1)!;
      return { id, what: 'T', got: (2 * Math.PI * m.circle.r * (1280 / (meta.w * meta.ppm))) / line.c[1]!, want: meta.measures.period, kind: m.kind };
    }
    const zero: number[] = [];
    let last = c.at(m.from + 1e-6)!;
    for (let t = m.from + 0.002; t < m.to; t += 0.002) {
      const v = c.at(t)!;
      if (v * last < 0) zero.push(t);
      last = v;
    }
    const got = zero.length > 1 ? (2 * (zero[zero.length - 1]! - zero[0]!)) / (zero.length - 1) : 0;
    return { id, what: 'T', got, want: meta.measures.period, kind: m.kind };
  }
  return null;
}

if (!isMainThread) parentPort!.on('message', (id: string) => parentPort!.postMessage({ id, v: evaluate(id) }));
else {
  const list = clipIds().filter((i) => new RegExp(process.argv[2] ?? '.').test(i) && !/stoss|kreuz|zweifall/.test(i));
  const out: Value[] = [];
  const none: string[] = [];
  await Promise.all(
    [0, 1, 2, 3].map(async () => {
      const w = new Worker(new URL(import.meta.url));
      for (let id = list.shift(); id; id = list.shift()) {
        const r = await new Promise<{ id: string; v: Value | null }>((ok) => {
          w.once('message', ok);
          w.postMessage(id);
        });
        if (r.v) out.push(r.v);
        else none.push(r.id);
      }
      await w.terminate();
    }),
  );
  const limit: Record<string, number> = { g: 0.02, a: 0.03, T: 0.01 };
  for (const what of ['g', 'a', 'T']) {
    const g = out.filter((v) => v.what === what);
    if (!g.length) continue;
    const off = (v: Value): number => v.got / v.want - 1;
    const ok = g.filter((v) => Math.abs(off(v)) <= limit[what]!);
    const mid = g.map((v) => Math.abs(off(v))).sort((a, b) => a - b)[g.length >> 1]!;
    console.log(`${what}: ${ok.length}/${g.length} innerhalb ±${100 * limit[what]!} %, übliche Abweichung ${(100 * mid).toFixed(2)} %`);
    for (const v of g.filter((q) => !ok.includes(q)).sort((a, b) => a.id.localeCompare(b.id)))
      console.log(`   ${v.id.padEnd(28)} ${v.got.toFixed(3)} statt ${v.want.toFixed(3)} (${(100 * off(v)).toFixed(1)} %) ${v.kind}`);
  }
  if (none.length) console.log('ohne Ergebnis:', none.join(' '));
}
