export interface Summary {
  n: number;
  mean: number;
  min: number;
  max: number;
  sd: number;
}

export function summarize(values: ArrayLike<number>, from = 0, to = values.length - 1): Summary {
  const lo = Math.max(0, from);
  const hi = Math.min(values.length - 1, to);
  let n = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = lo; i <= hi; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    n++;
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (n === 0) return { n, mean: NaN, min: NaN, max: NaN, sd: NaN };
  const mean = sum / n;
  let ss = 0;
  for (let i = lo; i <= hi; i++) {
    const v = values[i];
    if (Number.isFinite(v)) ss += (v - mean) * (v - mean);
  }
  return { n, mean, min, max, sd: n > 1 ? Math.sqrt(ss / (n - 1)) : 0 };
}

/** Fläche unter der Kurve (Trapezregel) zwischen x0 und x1; Lücken werden übersprungen. */
export function areaUnder(x: ArrayLike<number>, y: ArrayLike<number>, x0: number, x1: number): number {
  let area = 0;
  for (let i = 1; i < x.length; i++) {
    const xa = x[i - 1];
    const xb = x[i];
    const ya = y[i - 1];
    const yb = y[i];
    if (![xa, xb, ya, yb].every(Number.isFinite)) continue;
    const lo = Math.max(xa, x0);
    const hi = Math.min(xb, x1);
    if (hi <= lo || xb === xa) continue;
    const fa = ya + ((yb - ya) * (lo - xa)) / (xb - xa);
    const fb = ya + ((yb - ya) * (hi - xa)) / (xb - xa);
    area += ((fa + fb) / 2) * (hi - lo);
  }
  return area;
}

/** Steigung der Ausgleichsgeraden durch die Punkte um `at` (für die Tangente). */
export function slopeAt(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  at: number,
  halfWidth: number,
): { slope: number; y: number } | null {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(x[i]) || !Number.isFinite(y[i]) || Math.abs(x[i] - at) > halfWidth) continue;
    const u = x[i] - at;
    n++;
    sx += u;
    sy += y[i];
    sxx += u * u;
    sxy += u * y[i];
  }
  if (n < 3) return null;
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < 1e-300) return null;
  const slope = (n * sxy - sx * sy) / den;
  return { slope, y: (sy - slope * sx) / n };
}
