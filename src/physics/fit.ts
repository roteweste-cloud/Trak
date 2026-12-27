// Ausgleichskurven, die im Unterricht vorkommen: Gerade und Parabel.

import { solveLinear } from '../core/math.ts';

export interface Polynomial {
  /** y = c0 + c1·t + c2·t² */
  c: number[];
  /** Standardabweichung der Punkte um die Kurve */
  sigma: number;
  r2: number;
  at(t: number): number;
}

export function fitPolynomial(t: ArrayLike<number>, y: ArrayLike<number>, degree: number, w?: ArrayLike<number>): Polynomial | null {
  const n = t.length;
  const m = degree + 1;
  if (n < m) return null;
  let mid = 0;
  for (let i = 0; i < n; i++) mid += t[i]! / n;
  let span = 1e-9;
  for (let i = 0; i < n; i++) span = Math.max(span, Math.abs(t[i]! - mid));
  const a = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const b = new Array<number>(m).fill(0);
  for (let i = 0; i < n; i++) {
    const g = w?.[i] ?? 1;
    const u = (t[i]! - mid) / span;
    for (let p = 0; p < m; p++) {
      b[p]! += g * u ** p * y[i]!;
      for (let q = 0; q < m; q++) a[p]![q]! += g * u ** (p + q);
    }
  }
  const s = solveLinear(a, b);
  if (!s) return null;
  // Zurück auf die unverschobene Zeit
  const k = s.map((v, p) => v / span ** p);
  const c =
    degree === 0 ? [k[0]!] : degree === 1 ? [k[0]! - k[1]! * mid, k[1]!] : [k[0]! - k[1]! * mid + k[2]! * mid * mid, k[1]! - 2 * k[2]! * mid, k[2]!];
  const at = (x: number): number => c.reduceRight((sum, v) => sum * x + v, 0);
  let sse = 0;
  let all = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += y[i]! / n;
  for (let i = 0; i < n; i++) {
    sse += (y[i]! - at(t[i]!)) ** 2;
    all += (y[i]! - mean) ** 2;
  }
  return { c, sigma: Math.sqrt(sse / Math.max(1, n - m)), r2: all > 0 ? 1 - sse / all : 1, at };
}
