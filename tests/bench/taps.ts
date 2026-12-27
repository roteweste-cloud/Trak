// Mehrere Objekte: Jedes wird zu verschiedenen Zeiten angetippt, auch solange es noch ruht.
//   node tests/bench/taps.ts [Muster]

import { VisionSession } from '../../src/vision/session.ts';
import { clipIds, loadClip } from './clips.ts';
import { compare, seenAt } from './measure.ts';

const pattern = new RegExp(process.argv[2] ?? '^(stoss|kreuz|zweifall)');
const ids = clipIds().filter((f) => pattern.test(f));
let good = 0;
let all = 0;
for (const id of ids) {
  const { meta, frames } = loadClip(id);
  const s = new VisionSession();
  for (const f of frames) s.add(f);
  s.prepare();
  const first = s.decide()[0];
  const main = first && s.refine(first);
  if (!main) {
    console.log(`${id}: keine Bahn`);
    all++;
    continue;
  }
  const who = compare(meta, main, 0).offset < compare(meta, main, 1).offset ? 0 : 1;
  const other = 1 - who;
  const line: string[] = [];
  for (const u of [0.02, 0.15, 0.4, 0.7, 0.95]) {
    const i = Math.round((meta.start + u * (meta.stop - meta.start)) * meta.fps);
    const [x, y] = seenAt(meta, ...meta.truth[other]![i]!);
    const r = (meta.actors[other]!.r * meta.w) / 1280;
    if (x < r || y < r || x > meta.w - r || y > (meta.w * 9) / 16 - r) continue;
    const t = s.pick([{ i, x: x + 0.3 * r, y: y - 0.3 * r }], [main]);
    const c = t && compare(meta, t, other);
    const ok = !!c?.right && c.worst < 4;
    all++;
    if (ok) good++;
    line.push(`${u}: ${ok ? 'ok' : c ? `FALSCH (Versatz ${c.offset.toFixed(1)}, max ${c.worst.toFixed(1)}, ${Math.round(100 * c.found)} %)` : 'nichts'}`);
  }
  console.log(`${id}: ${line.join(' · ')}`);
}
console.log(`${good} von ${all} richtig`);
