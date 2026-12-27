// Stellt den Takt der Kamera wieder her.
//
// Safari 15 vermerkt beim Aufnehmen im Browser, wann ein Bild ankam, nicht wann es entstand. Diese Zeiten
// zittern und kommen nach einem Stocken in Schüben. Die Kamera selbst taktet aber gleichmäßig: Gesucht sind
// Taktlänge und Beginn, dazu für jedes Bild seine Nummer im Takt. Ausgelassene Bilder fallen dabei als
// fehlende Nummern auf.

import { median } from '../core/math.ts';

export interface CameraClock {
  /** Bildzeiten im Takt der Kamera (s), Abstände exakt Vielfache von `period`. */
  times: Float64Array;
  period: number;
  /** Zahl der Bilder, die im Browser verloren gingen. */
  dropped: number;
  /** Übliche Abweichung der gespeicherten Zeiten vom Takt (s). */
  jitter: number;
  /**
   * 1 = Zeit unsicher: Ging in einem Schub ein Bild verloren, ist nicht erkennbar, welches.
   * Solche Bilder darf die Auswertung nicht für Geschwindigkeiten verwenden.
   */
  unsure: Uint8Array;
}

/** Wie gut passen die Zeiten zu einem Takt? 1 = perfekt, 0 = gar nicht; dazu die übliche Phase (0…1). */
function rhythm(times: ArrayLike<number>, period: number): { strength: number; phase: number } {
  let c = 0;
  let s = 0;
  const t0 = times[0]!;
  for (let i = 0; i < times.length; i++) {
    const a = (2 * Math.PI * (times[i]! - t0)) / period;
    c += Math.cos(a);
    s += Math.sin(a);
  }
  return { strength: Math.hypot(c, s) / times.length, phase: Math.atan2(s, c) / (2 * Math.PI) };
}

/** Kosten einer Verspätung in Takten. Zu früh kann ein Bild nicht ankommen, zu spät jederzeit. */
const lateness = (x: number): number => (x < 0 ? 12 * x * x : x < 0.3 ? 1.3 * x * x : 0.4 * x);

/** Beste streng steigende Bildnummern zu gegebenem Takt (dynamische Programmierung). */
function assign(times: ArrayLike<number>, start: number, period: number): Int32Array {
  const n = times.length;
  const back = Math.min(24, Math.ceil(0.15 / period)); // größte Verspätung: 0,15 s
  const width = back + 2;
  const base = new Int32Array(n);
  for (let i = 0; i < n; i++) base[i] = Math.round((times[i]! - start) / period) - back;
  const from = new Int8Array(n * width);
  let cost = new Float64Array(width);
  const at = (i: number, k: number): number => lateness((times[i]! - start) / period - base[i]! - k);
  for (let k = 0; k < width; k++) cost[k] = at(0, k);
  for (let i = 1; i < n; i++) {
    const next = new Float64Array(width).fill(Infinity);
    for (let k = 0; k < width; k++) {
      const here = at(i, k);
      for (let j = 0; j < width; j++) {
        const step = base[i]! + k - base[i - 1]! - j;
        if (step < 1) break;
        const c = cost[j]! + here + 0.1 * (step - 1);
        if (c < next[k]!) {
          next[k] = c;
          from[i * width + k] = j;
        }
      }
    }
    cost = next;
  }
  let k = 0;
  for (let j = 1; j < width; j++) if (cost[j]! < cost[k]!) k = j;
  const num = new Int32Array(n);
  for (let i = n - 1; i >= 0; i--) {
    num[i] = base[i]! + k;
    k = from[i * width + k]!;
  }
  return num;
}

/** Ausgleichsgerade t = start + num·period nur über pünktliche Bilder, robust gewichtet. */
function refit(times: ArrayLike<number>, num: Int32Array, start: number, period: number): [number, number] {
  let a = start;
  let p = period;
  for (let round = 0; round < 8; round++) {
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < times.length; i++) {
      const x = (times[i]! - a) / p - num[i]!;
      if (Math.abs(x) > 0.5) continue;
      const w = 1 / (0.02 + Math.abs(x));
      sw += w;
      sx += w * num[i]!;
      sy += w * times[i]!;
      sxx += w * num[i]! * num[i]!;
      sxy += w * num[i]! * times[i]!;
    }
    const det = sw * sxx - sx * sx;
    if (!(det > 1e-9)) break;
    p = (sw * sxy - sx * sy) / det;
    a = (sy - p * sx) / sw;
  }
  return [a, p];
}

/**
 * Takt zu gespeicherten Bildzeiten. null, wenn kein gleichmäßiger Takt erkennbar ist
 * (z. B. eine Kamera, die im Dunkeln ihre Bildrate ständig ändert); dann gelten die Dateizeiten.
 */
export function restoreClock(stamped: ArrayLike<number>): CameraClock | null {
  const n = stamped.length;
  if (n < 8) return null;
  const gaps = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) gaps[i - 1] = stamped[i]! - stamped[i - 1]!;
  const typical = median(gaps);
  if (!(typical > 1e-4)) return null;

  // Grob: Welche Taktlänge in der Nähe des üblichen Abstands passt am besten?
  const ticks = (stamped[n - 1]! - stamped[0]!) / typical;
  let period = typical;
  let best = rhythm(stamped, period);
  // Fehlen viele Bilder, ist der übliche Abstand schon zwei oder drei Takte lang. Kürzere Takte passen aber auch
  // zu mehr Zufällen: Sie müssen deutlich besser sein.
  for (const part of [1, 2, 3]) {
    if (part > 1 && best.strength > 0.6) break;
    const step = 0.2 / (part * Math.max(ticks, 20));
    let top = best;
    let at = period;
    for (let f = 0.85; f <= 1.15; f += step) {
      const r = rhythm(stamped, (typical * f) / part);
      if (r.strength > top.strength) {
        top = r;
        at = (typical * f) / part;
      }
    }
    if (part === 1 || top.strength > best.strength + 0.2) {
      best = top;
      period = at;
    }
  }
  // Zu einem halbierten Takt passen die Bilder genauso: Passt auch der doppelte, gilt der doppelte
  for (let f = 1.99; period < 0.8 * typical && f <= 2.01; f += 0.001) {
    const r = rhythm(stamped, period * f);
    if (r.strength > 0.6) {
      best = r;
      period *= f;
    }
  }
  if (best.strength < 0.5) return null;

  // Fein: Bildnummern und Taktgerade abwechselnd verbessern
  let start = stamped[0]! + best.phase * period;
  let num = assign(stamped, start, period);
  for (let round = 0; round < 6; round++) {
    [start, period] = refit(stamped, num, start, period);
    const again = assign(stamped, start, period);
    const same = again.every((v, i) => v === num[i]);
    num = again;
    if (same) break;
  }

  const times = new Float64Array(n);
  const late = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    times[i] = start + num[i]! * period;
    late[i] = (stamped[i]! - times[i]!) / period;
  }
  const unsure = new Uint8Array(n);
  for (let i = 1; i < n; i++) {
    if (num[i]! - num[i - 1]! < 2) continue;
    for (let k = i - 1; k >= 0 && late[k]! > 0.3; k--) unsure[k] = 1;
    for (let k = i; k < n && late[k]! > 0.3; k++) unsure[k] = 1;
  }
  return {
    times,
    period,
    dropped: num[n - 1]! - num[0]! - (n - 1),
    jitter: 1.4826 * median(late.map((x) => Math.abs(x) * period)),
    unsure,
  };
}
