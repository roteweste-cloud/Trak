/**
 * Schreibt Prüfdaten für den Swift-Tracker (ios/TrakCore): gerenderte Bilder, das Ergebnis der
 * Erkennung und jeden Punkt des JS-Trackers. Die Swift-Tests müssen auf denselben Bildern
 * dieselben Punkte liefern.
 *
 * npm run fixtures:native   (die Dateien sind ~80 MB groß und stehen nicht im Git; die CI erzeugt sie)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { it } from 'vitest';
import { renderFrame, truth, throwScene, cartScene, twoCartScene, type Scene } from '../../src/sim/scene';
import { Background, Tracker, detectObject, prepareFrame, type Prepared } from '../../src/tracking';

const OUT = join(__dirname, '../../ios/TrakCore/Tests/TrakCoreTests/Fixtures');

interface Case {
  scene: Scene;
  object: number;
  /** nur die ersten n Bilder (Rauschen lässt sich schlecht packen) */
  frames?: number;
  useBackground?: boolean;
}

const CASES: (() => Case)[] = [
  () => ({ scene: throwScene('clean'), object: 0 }),
  () => ({ scene: throwScene('occlusion'), object: 0 }),
  () => ({ scene: throwScene('distractor'), object: 0 }),
  () => ({ scene: throwScene('noise'), object: 0, frames: 30 }),
  () => ({ scene: cartScene('normal'), object: 0, frames: 90 }),
];
void twoCartScene;

const r6 = (v: number): number => Math.round(v * 1e6) / 1e6;

it('exportiert Prüfdaten für TrakCore', () => {
  mkdirSync(OUT, { recursive: true });
  const index: string[] = [];
  for (const make of CASES) {
    const c = make();
    const { scene } = c;
    const obj = scene.objects[c.object];
    const n = Math.min(scene.frames, c.frames ?? scene.frames);
    const id = `${scene.id}-${obj.id}${c.useBackground === false ? '-nobg' : ''}${c.frames ? `-${n}` : ''}`;

    const W = scene.width;
    const H = scene.height;
    const frames: Prepared[] = [];
    const rgb = new Uint8Array(W * H * 3 * n);
    for (let i = 0; i < n; i++) {
      const f = renderFrame(scene, i);
      frames.push(prepareFrame(f));
      for (let p = 0, q = i * W * H * 3; p < f.data.length; p += 4, q += 3) {
        rgb[q] = f.data[p];
        rgb[q + 1] = f.data[p + 1];
        rgb[q + 2] = f.data[p + 2];
      }
    }

    const bgFrames: number[] = [];
    let bg: Background | null = null;
    if (c.useBackground !== false) {
      for (let k = 0; k < 9; k++) bgFrames.push(Math.floor((k * (n - 1)) / 8));
      bg = Background.build(bgFrames.map((i) => frames[i]));
    }

    const t0 = truth(scene, 0, obj);
    const tap = { x: t0.x + 3, y: t0.y - 2 };
    const det = detectObject(frames[0], tap, bg);
    if (!det) throw new Error(`${id}: nichts erkannt`);
    const tracker = new Tracker(frames[0], { box: det.box, kind: det.kind, color: det.color }, 0, bg);
    const points: ([number, number, string, number] | null)[] = [null];
    const truths: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const tr = truth(scene, i, obj);
      truths.push([r6(tr.x), r6(tr.y)]);
    }
    for (let i = 1; i < n; i++) {
      const r = tracker.step(frames[i], i / scene.fps);
      points.push([r.x, r.y, r.status, r.confidence]);
      if (r.lost) break;
    }

    writeFileSync(join(OUT, `${id}.rgb`), deflateRawSync(rgb, { level: 9 }));
    writeFileSync(
      join(OUT, `${id}.json`),
      JSON.stringify({
        id,
        width: W,
        height: H,
        frames: n,
        fps: scene.fps,
        tap,
        bgFrames,
        detection: { box: det.box, kind: det.kind, confidence: det.confidence, hint: det.hint, color: det.color },
        points,
        truth: truths,
      }),
    );
    index.push(id);
  }
  writeFileSync(join(OUT, 'index.json'), JSON.stringify(index));
}, 300000);
