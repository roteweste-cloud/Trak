// Welcher Teil eines langen Videos wird ausgewertet? Höchstens so viele Bilder, wie das iPad gut verkraftet.

import { median } from '../core/math.ts';
import type { RealTime } from './real-time.ts';

export const MAX_FRAMES = 360;
/** Rand vor und nach der Bewegung (s) */
const MARGIN = 0.3;
/** So lange darf es zwischendurch ruhig sein (s): Umkehrpunkte eines Pendels gehören zur Bewegung */
const PAUSE = 0.7;
/** So viele Bilder je Sekunde sollen beim Ausdünnen übrig bleiben. */
const ENOUGH_FPS = 24;

/** Unterschied kleiner Bilder: mittlere Abweichung der am stärksten veränderten Felder */
export class ActivityMeter {
  private last: Float32Array | null = null;
  readonly index: number[] = [];
  readonly level: number[] = [];

  add(index: number, img: { data: ArrayLike<number>; width: number; height: number }): void {
    const cols = 16;
    const rows = 9;
    const sum = new Float32Array(cols * rows);
    const n = new Float32Array(cols * rows);
    for (let y = 0; y < img.height; y++)
      for (let x = 0; x < img.width; x++) {
        const c = Math.min(rows - 1, Math.floor((y * rows) / img.height)) * cols + Math.min(cols - 1, Math.floor((x * cols) / img.width));
        const p = (y * img.width + x) * 4;
        sum[c]! += img.data[p]! + 2 * img.data[p + 1]! + img.data[p + 2]!;
        n[c]!++;
      }
    for (let c = 0; c < sum.length; c++) sum[c]! /= 4 * Math.max(1, n[c]!);
    if (this.last) {
      const d = Array.from(sum, (v, c) => v - this.last![c]!);
      // Lichtflackern ändert alle Felder gleich und zählt nicht
      const all = median(d);
      const off = d.map((v) => Math.abs(v - all)).sort((a, b) => b - a);
      this.index.push(index);
      this.level.push((off[0]! + off[1]! + off[2]!) / 3);
    }
    this.last = sum;
  }

  /** Aktivster Abschnitt als Bildnummern; `times`: echte Zeit je Bildnummer */
  range(times: ArrayLike<number>): [number, number] | null {
    const n = this.level.length;
    if (n < 6) return null;
    const sorted = [...this.level].sort((a, b) => a - b);
    const calm = sorted[Math.floor(n * 0.3)]!;
    const peak = sorted[Math.floor(n * 0.98)]!;
    const limit = calm + Math.max(0.25 * (peak - calm), 0.15);
    let best: { a: number; b: number; sum: number } | null = null;
    let now: { a: number; b: number; sum: number } | null = null;
    for (let i = 0; i < n; i++) {
      if (this.level[i]! > limit) {
        now ??= { a: i, b: i, sum: 0 };
        now.b = i;
        now.sum += this.level[i]! - limit;
      } else if (now && times[this.index[i]!]! - times[this.index[now.b]!]! > PAUSE) {
        if (!best || now.sum > best.sum) best = now;
        now = null;
      }
    }
    if (now && (!best || now.sum > best.sum)) best = now;
    return best ? [this.index[Math.max(0, best.a - 1)]!, this.index[best.b]!] : null;
  }
}

/** Auswahl der Bilder: ganzer Clip, wenn er kurz genug ist, sonst der bewegte Teil, notfalls ausgedünnt */
export function chooseFrames(rt: RealTime, active: [number, number] | null): number[] {
  let list = rt.usable;
  if (list.length <= MAX_FRAMES) return list;
  if (active) {
    const from = rt.times[active[0]]! - MARGIN;
    const to = rt.times[active[1]]! + MARGIN;
    const part = list.filter((i) => rt.times[i]! >= from && rt.times[i]! <= to);
    if (part.length >= 8) list = part;
  }
  const stride = Math.max(1, Math.min(Math.ceil(list.length / MAX_FRAMES), Math.floor(rt.fps / ENOUGH_FPS)));
  list = list.filter((_, k) => k % stride === 0);
  if (list.length <= MAX_FRAMES) return list;
  // Immer noch zu lang: Mitte behalten
  const skip = (list.length - MAX_FRAMES) >> 1;
  return list.slice(skip, skip + MAX_FRAMES);
}
