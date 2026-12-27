// Misst den Tracker an einer Szene mit bekannter Wahrheit.

import { median } from '../../src/core/math.ts';
import type { Track } from '../../src/vision/follow.ts';
import { VisionSession } from '../../src/vision/session.ts';
import { loadClip, type ClipMeta } from './clips.ts';

export interface Outcome {
  id: string;
  /** richtiges Objekt ohne Tipp */
  right: boolean;
  /** ginge ohne Rückfrage weiter */
  sure: boolean;
  /** fester Versatz zwischen Markierung und Objektmitte (Bildpunkte) */
  offset: number;
  /** mittlerer Fehler nach Abzug des Versatzes */
  error: number;
  worst: number;
  /** Anteil gefundener Bilder während der Bewegung, ohne verdeckte */
  found: number;
  /** nach einem Tipp auf das Objekt */
  tapRight: boolean;
  tapMs: number;
  /** Rechenzeit: Bilder aufnehmen, entscheiden, genau verfolgen */
  addMs: number;
  decideMs: number;
  refineMs: number;
  /** nur bei zwei Objekten: beide nach je einem Tipp richtig und nie vertauscht */
  pair?: boolean;
}

/** Wahre Lage im Analysebild von Bild 0 */
export function seenAt(m: ClipMeta, x: number, y: number, i = 0): [number, number] {
  const s = m.shakes[i]!;
  const k = m.w / 1280;
  const px = (x - 640) * s.zoom;
  const py = (y - 360) * s.zoom;
  return [
    (640 + px * Math.cos(s.turn) - py * Math.sin(s.turn) + s.dx) * k,
    (360 + px * Math.sin(s.turn) + py * Math.cos(s.turn) + s.dy) * k,
  ];
}

const hidden = (m: ClipMeta, x: number, y: number, r: number): boolean =>
  (!!m.pole && x > m.pole.x - 0.7 * r && x < m.pole.x + m.pole.w + 0.7 * r && y > m.pole.y - 0.7 * r && y < m.pole.y + m.pole.h + 0.7 * r) ||
  x < r || y < r || x > 1280 - r || y > 720 - r;

export function compare(m: ClipMeta, t: Track, who: number): { offset: number; mx: number; my: number; error: number; worst: number; found: number; right: boolean } {
  const dx: number[] = [];
  const dy: number[] = [];
  let need = 0;
  let got = 0;
  for (let i = 0; i < m.frames; i++) {
    const [sx, sy] = m.truth[who]![i]!;
    const [x, y] = seenAt(m, sx, sy);
    const p = t.points[i];
    const time = m.times[i]!;
    if (time >= m.start && time <= m.stop && !hidden(m, sx, sy, m.actors[who]!.r)) {
      need++;
      if (p) got++;
    }
    if (p) {
      dx.push(p.x - x);
      dy.push(p.y - y);
    }
  }
  const mx = median(dx);
  const my = median(dy);
  const e = dx.map((d, k) => Math.hypot(d - mx, dy[k]! - my));
  const size = (m.actors[who]!.r * m.w) / 1280;
  const offset = Math.hypot(mx, my);
  const error = e.reduce((a, b) => a + b, 0) / Math.max(1, e.length);
  return { offset, mx, my, error, worst: Math.max(0, ...e), found: got / Math.max(1, need), right: offset < Math.max(3, 1.2 * size) && median(e) < 1.5 && got > 0.4 * need };
}

function strayAt(m: ClipMeta, t: Track, i: number, c: { mx: number; my: number }): number {
  const p = t.points[i];
  if (!p) return 0;
  const [x, y] = seenAt(m, ...m.truth[0]![i]!);
  return Math.hypot(p.x - x - c.mx, p.y - y - c.my);
}

export function measure(id: string): Outcome {
  const { meta, frames } = loadClip(id);
  const s = new VisionSession();
  let t0 = performance.now();
  const lap = (): number => {
    const d = performance.now() - t0;
    t0 = performance.now();
    return d;
  };
  for (const f of frames) s.add(f);
  s.prepare();
  const addMs = lap();
  const best = s.decide()[0];
  const decideMs = lap();
  const track = best ? s.refine(best) : null;
  const refineMs = lap();
  const all = track ? meta.truth.map((_, k) => compare(meta, track, k)) : [];
  const r = all.sort((a, b) => a.offset + a.error - b.offset - b.error)[0];
  // Tipp wie mit dem Finger, deutlich neben der Mitte, mitten in der Bewegung
  const tapAt = (who: number, u: number): { i: number; x: number; y: number } => {
    let i = Math.round((meta.start + u * (meta.stop - meta.start)) * meta.fps);
    while (i > 1 && hidden(meta, ...meta.truth[who]![i]!, 1.5 * meta.actors[who]!.r)) i--;
    const [x, y] = seenAt(meta, ...meta.truth[who]![i]!);
    const off = Math.max(2, (0.35 * meta.actors[who]!.r * meta.w) / 1280);
    return { i, x: x + off, y: y - off };
  };
  t0 = performance.now();
  const tap = tapAt(0, 0.45);
  const tapped = s.pick([tap]);
  const tapMs = lap();
  // Der angetippte Messpunkt muss am Objekt liegen, nicht am Finger
  const hit = tapped && compare(meta, tapped, 0);
  const spike = tapped && hit ? strayAt(meta, tapped, tap.i, hit) : 0;
  const out: Outcome = {
    id,
    right: !!r?.right,
    sure: s.sure(),
    offset: r?.offset ?? NaN,
    error: r?.error ?? NaN,
    worst: r?.worst ?? NaN,
    found: r?.found ?? 0,
    tapRight: !!hit?.right && spike < 2.5,
    tapMs,
    addMs,
    decideMs,
    refineMs,
  };
  if (meta.truth.length > 1) {
    const a = s.pick([tapAt(0, 0.3)]);
    const b = a && s.pick([tapAt(1, 0.3)], [a]);
    out.pair = !!a && !!b && compare(meta, a, 0).right && compare(meta, b, 1).right && compare(meta, a, 0).worst < 4 && compare(meta, b, 1).worst < 4;
  }
  return out;
}
