import { fit } from '../../src/analysis';
import type { TrackPoint } from '../../src/core/types';
import { renderFrame, truth, type Scene, type SceneObject } from '../../src/sim/scene';
import { Background, DEFAULT_CONFIG, Tracker, detectObject, prepareFrame, type Prepared } from '../../src/tracking';

export interface Metrics {
  id: string;
  object: string;
  rms: number;
  maxErr: number;
  over5: number;
  silentRate: number;
  flagged: number;
  msPerFrame: number;
  gError: number | null;
  lostAt: number | null;
  detectKind: string;
  predictedFrames: number;
  /** größter Fehler unter allen als 'ok' gemeldeten Bildern */
  maxOkErr: number;
}

export interface RunOptions {
  /** Hintergrundmodell verwenden */
  useBackground?: boolean;
  /** Verdeckungs-Bilder (zählen nicht in RMS, aber der Tracker muss danach wieder da sein) */
  skipFrames?: [number, number];
}

export function runObject(scene: Scene, obj: SceneObject, opts: RunOptions = {}): Metrics & { points: (TrackPoint | null)[]; errs: number[] } {
  const frames: Prepared[] = [];
  for (let i = 0; i < scene.frames; i++) frames.push(prepareFrame(renderFrame(scene, i)));

  let bg: Background | null = null;
  if (opts.useBackground !== false) {
    const samples: Prepared[] = [];
    for (let k = 0; k < 9; k++) samples.push(frames[Math.floor((k * (scene.frames - 1)) / 8)]);
    bg = Background.build(samples);
  }

  const t0 = truth(scene, 0, obj);
  const tap = { x: t0.x + 3, y: t0.y - 2 };
  const det = detectObject(frames[0], tap, bg);
  if (!det) throw new Error(`${scene.id}/${obj.id}: nichts erkannt`);

  const tracker = new Tracker(frames[0], { box: det.box, kind: det.kind, color: det.color }, 0, bg, DEFAULT_CONFIG);
  const points: (TrackPoint | null)[] = new Array(scene.frames).fill(null);
  const errs: number[] = new Array(scene.frames).fill(NaN);
  const start = performance.now();
  let lostAt: number | null = null;
  // Bild 0 selbst: Mitte des Rahmens. Verfolgt wird per Definition dieser Punkt des Objekts;
  // die Messung ist die Verschiebung gegenüber Bild 0 (ein fester Versatz zur Szenenmitte ist belanglos).
  const p0 = { x: det.box.x + det.box.width / 2, y: det.box.y + det.box.height / 2 };
  points[0] = { ...p0, status: 'manual', confidence: 1 };
  for (let i = 1; i < scene.frames; i++) {
    const r = tracker.step(frames[i], i / scene.fps);
    points[i] = { x: r.x, y: r.y, status: r.status, confidence: r.confidence };
    const tr = truth(scene, i, obj);
    errs[i] = Math.hypot(r.x - p0.x - (tr.x - t0.x), r.y - p0.y - (tr.y - t0.y));
    if (r.lost) {
      lostAt = i;
      break;
    }
  }
  const ms = (performance.now() - start) / Math.max(1, scene.frames - 1);

  let ss = 0;
  let n = 0;
  let maxErr = 0;
  let over5 = 0;
  let silent = 0;
  let flagged = 0;
  let predicted = 0;
  let maxOk = 0;
  for (let i = 1; i < scene.frames; i++) {
    const p = points[i];
    if (!p || Number.isNaN(errs[i])) continue;
    if (p.status === 'predicted' || p.status === 'lost') {
      predicted++;
      continue;
    }
    ss += errs[i] ** 2;
    n++;
    maxErr = Math.max(maxErr, errs[i]);
    if (p.status === 'ok') maxOk = Math.max(maxOk, errs[i]);
    if (p.status !== 'ok') flagged++;
    if (errs[i] > 5) {
      over5++;
      if (p.status === 'ok') silent++;
    }
  }
  // Frames ohne Messpunkt (nach Verlust) zählen als Fehler > 5
  let gError: number | null = null;
  if (obj.kind === 'ball') {
    const tt: number[] = [];
    const yy: number[] = [];
    for (let i = 1; i < scene.frames; i++) {
      const p = points[i];
      if (p && p.status === 'ok') {
        tt.push(i / scene.fps);
        yy.push(-p.y / scene.pxPerMeter);
      }
    }
    const res = fit({ model: 'quad', x: tt, y: yy });
    if (res.ok) gError = Math.abs(-2 * res.values[0] - 9.81) / 9.81;
  }
  return {
    id: scene.id,
    object: obj.id,
    rms: n ? Math.sqrt(ss / n) : NaN,
    maxErr,
    over5,
    silentRate: over5 ? silent / over5 : 0,
    flagged,
    msPerFrame: ms,
    gError,
    lostAt,
    detectKind: det.kind,
    predictedFrames: predicted,
    maxOkErr: maxOk,
    points,
    errs,
  };
}

export function formatTable(rows: Metrics[]): string {
  const head = ['Szene', 'Objekt', 'Art', 'RMS px', 'max px', 'ok max', '>5px', 'still', 'markiert', 'vorh.', 'ms/Bild', 'g-Fehler', 'verloren'];
  const lines = [head.join(' | ')];
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.object,
        r.detectKind,
        r.rms.toFixed(3),
        r.maxErr.toFixed(2),
        r.maxOkErr.toFixed(2),
        String(r.over5),
        (r.silentRate * 100).toFixed(0) + ' %',
        String(r.flagged),
        String(r.predictedFrames),
        r.msPerFrame.toFixed(2),
        r.gError === null ? '–' : (r.gError * 100).toFixed(2) + ' %',
        r.lostAt === null ? '–' : String(r.lostAt),
      ].join(' | '),
    );
  }
  return lines.join('\n');
}
