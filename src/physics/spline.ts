// Glatte Kurve durch Messpunkte: kubische B-Splines, die gleichmäßige Beschleunigung nicht bestrafen.
// Wie stark geglättet wird, bestimmen die Daten selbst (verallgemeinerte Kreuzvalidierung).

import { clamp } from '../core/math.ts';

export interface Spline {
  t0: number;
  t1: number;
  /** Wert (0), Geschwindigkeit (1) oder Beschleunigung (2) */
  at(t: number, order?: 0 | 1 | 2): number;
}

/** Feste Vorgabe: Wert oder Ableitung an einer Stelle */
export interface Pin {
  t: number;
  order: 0 | 1;
  value: number;
  weight: number;
}

/** Werte der vier Basisfunktionen im Intervall, u = 0…1 */
function basis(u: number, order: number, h: number): [number, number, number, number] {
  const w = 1 - u;
  if (order === 0) return [(w * w * w) / 6, (3 * u * u * u - 6 * u * u + 4) / 6, (3 * w * w * w - 6 * w * w + 4) / 6, (u * u * u) / 6];
  if (order === 1) return [(-w * w) / 2 / h, (3 * u * u - 4 * u) / 2 / h, (-3 * w * w + 4 * w) / 2 / h, (u * u) / 2 / h];
  return [w / (h * h), (3 * u - 2) / (h * h), (3 * w - 2) / (h * h), u / (h * h)];
}

/** Cholesky-Zerlegung am Ort; false, wenn die Matrix nicht positiv ist */
function cholesky(a: Float64Array, n: number): boolean {
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) {
      let s = a[i * n + j]!;
      for (let k = 0; k < j; k++) s -= a[i * n + k]! * a[j * n + k]!;
      if (i === j) {
        if (!(s > 0)) return false;
        a[j * n + j] = Math.sqrt(s);
      } else a[i * n + j] = s / a[j * n + j]!;
    }
  }
  return true;
}

function solveWith(l: Float64Array, n: number, b: Float64Array): Float64Array {
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < i; k++) x[i]! -= l[i * n + k]! * x[k]!;
    x[i]! /= l[i * n + i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) x[i]! -= l[k * n + i]! * x[k]!;
    x[i]! /= l[i * n + i]!;
  }
  return x;
}

/** Kürzester Abstand der Stützstellen (s): Schneller ändert sich eine Beschleunigung im Schulversuch nicht. */
const FINEST = 0.06;

/** So viel besser muss eine rauere Kurve sein. */
const ROUGHER = 0.8;

export interface SplineOptions {
  weights?: ArrayLike<number>;
  pins?: Pin[];
  /** Bereich der Kurve, falls er über die Messpunkte hinausgeht */
  from?: number;
  to?: number;
}

export function fitSpline(t: ArrayLike<number>, v: ArrayLike<number>, o: SplineOptions = {}): Spline {
  const n = t.length;
  const t0 = o.from ?? t[0]!;
  const t1 = Math.max(t0 + 1e-6, o.to ?? t[n - 1]!);
  const parts = clamp(Math.ceil(Math.min(n / 2.5, (t1 - t0) / FINEST)), 1, 48);
  const h = (t1 - t0) / parts;
  const m = parts + 3;
  const pins = o.pins ?? [];
  const place = (x: number): [number, number] => {
    const k = clamp(Math.floor((x - t0) / h), 0, parts - 1);
    return [k, (x - t0) / h - k];
  };
  let mean = 0;
  for (let i = 0; i < n; i++) mean += v[i]! / n;

  const gram = new Float64Array(m * m);
  const rhs = new Float64Array(m);
  const add = (x: number, order: 0 | 1, value: number, w: number, into: Float64Array, to: Float64Array): void => {
    const [k, u] = place(x);
    const b = basis(u, order, h);
    for (let p = 0; p < 4; p++) {
      to[k + p]! += w * b[p]! * value;
      for (let q = 0; q < 4; q++) into[(k + p) * m + k + q]! += w * b[p]! * b[q]!;
    }
  };
  const w = Float64Array.from({ length: n }, (_, i) => o.weights?.[i] ?? 1);
  const solve = (lambda: number): { c: Float64Array; gcv: number } | null => {
    const a = Float64Array.from(gram);
    for (const p of pins) {
      const dummy = new Float64Array(m);
      add(p.t, p.order, 0, p.weight * (p.order === 1 ? h * h : 1), a, dummy);
    }
    // Strafe auf die dritte Differenz: Parabeln bleiben unverändert
    const d = [-1, 3, -3, 1];
    for (let k = 0; k + 3 < m; k++) for (let p = 0; p < 4; p++) for (let q = 0; q < 4; q++) a[(k + p) * m + k + q]! += lambda * d[p]! * d[q]!;
    for (let k = 0; k < m; k++) a[k * m + k]! += 1e-9;
    if (!cholesky(a, m)) return null;
    const c = solveWith(a, m, rhs);
    // Spur der Glättungsmatrix = genutzte Freiheitsgrade
    let used = 0;
    for (let k = 0; k < m; k++) {
      const x = solveWith(a, m, gram.subarray(k * m, k * m + m) as Float64Array);
      used += x[k]!;
    }
    let sse = 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const [k, u] = place(t[i]!);
      const b = basis(u, 0, h);
      let y = 0;
      for (let p = 0; p < 4; p++) y += b[p]! * c[k + p]!;
      sse += w[i]! * (v[i]! - mean - y) ** 2;
      sum += w[i]!;
    }
    const left = 1 - (1.4 * used) / Math.max(1, sum);
    return { c, gcv: left > 0.05 ? sse / sum / (left * left) : Infinity };
  };

  let coef = new Float64Array(m);
  // Zwei Durchgänge: Im zweiten zählen Ausreißer weniger
  for (let round = 0; round < 2; round++) {
    gram.fill(0);
    rhs.fill(0);
    for (let i = 0; i < n; i++) add(t[i]!, 0, v[i]! - mean, w[i]!, gram, rhs);
    for (const p of pins) {
      const scale = p.weight * (p.order === 1 ? h * h : 1);
      const [k, u] = place(p.t);
      const b = basis(u, p.order, h);
      for (let q = 0; q < 4; q++) rhs[k + q]! += scale * b[q]! * (p.order === 0 ? p.value - mean : p.value);
    }
    let best = Infinity;
    for (let e = 8; e >= -4; e -= 0.75) {
      const r = solve(10 ** e);
      if (!r) continue;
      // Rauer nur, wenn es deutlich besser passt: Reste des Bildrauschens hängen von Bild zu Bild zusammen
      if (r.gcv < best * ROUGHER) {
        best = r.gcv;
        coef = Float64Array.from(r.c);
      }
    }
    if (round === 0) {
      const off = Array.from({ length: n }, (_, i) => {
        const [k, u] = place(t[i]!);
        const b = basis(u, 0, h);
        return Math.abs(v[i]! - mean - (b[0] * coef[k]! + b[1] * coef[k + 1]! + b[2] * coef[k + 2]! + b[3] * coef[k + 3]!));
      });
      const sigma = 1.4826 * [...off].sort((a, b) => a - b)[n >> 1]! + 1e-9;
      if (n < 6 || Math.max(...off) < 4 * sigma) break;
      for (let i = 0; i < n; i++) w[i]! *= Math.min(1, (2.5 * sigma) / Math.max(1e-12, off[i]!)) ** 1.5;
    }
  }
  return {
    t0,
    t1,
    at(x, order = 0) {
      const [k, u] = place(clamp(x, t0, t1));
      const b = basis(u, order, h);
      return (order === 0 ? mean : 0) + b[0] * coef[k]! + b[1] * coef[k + 1]! + b[2] * coef[k + 2]! + b[3] * coef[k + 3]!;
    },
  };
}
