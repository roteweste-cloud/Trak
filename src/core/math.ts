// Kleine Rechenhelfer, die mehrere Bereiche brauchen.

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export const lerp = (a: number, b: number, u: number): number => a + (b - a) * u;

/** Median; verändert die Eingabe nicht. Leere Eingabe ergibt 0. */
export function median(values: ArrayLike<number>): number {
  const n = values.length;
  if (n === 0) return 0;
  const s = Float64Array.from(values).sort();
  const m = n >> 1;
  return n & 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Quantil q (0…1) mit linearer Zwischenstufe. */
export function quantile(values: ArrayLike<number>, q: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const s = Float64Array.from(values).sort();
  const p = clamp(q, 0, 1) * (n - 1);
  const i = Math.floor(p);
  return i + 1 < n ? lerp(s[i]!, s[i + 1]!, p - i) : s[i]!;
}

/** Robuste Streuung: mittlere absolute Abweichung vom Median, auf σ umgerechnet. */
export function robustSigma(values: ArrayLike<number>, center = median(values)): number {
  const n = values.length;
  if (n === 0) return 0;
  const d = new Float64Array(n);
  for (let i = 0; i < n; i++) d[i] = Math.abs(values[i]! - center);
  return 1.4826 * median(d);
}

export const hypot2 = (x: number, y: number): number => x * x + y * y;

/** Größter Index i mit sorted[i] <= v, sonst -1. */
export function lastAtOrBefore(sorted: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m]! <= v) {
      hit = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return hit;
}

/** Index des Werts, der v am nächsten liegt; -1 bei leerer Liste. */
export function nearestIndex(sorted: ArrayLike<number>, v: number): number {
  const i = lastAtOrBefore(sorted, v);
  if (i < 0) return sorted.length ? 0 : -1;
  if (i + 1 >= sorted.length) return i;
  return v - sorted[i]! <= sorted[i + 1]! - v ? i : i + 1;
}

/** Löst A·x = b (n×n, zeilenweise) mit Spaltenpivot; null, wenn A praktisch singulär ist. */
export function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-12) return null;
    [m[c], m[p]] = [m[p]!, m[c]!];
    for (let r = c + 1; r < n; r++) {
      const f = m[r]![c]! / m[c]![c]!;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r]![n]!;
    for (let k = r + 1; k < n; k++) s -= m[r]![k]! * x[k]!;
    x[r] = s / m[r]![r]!;
  }
  return x;
}
