/**
 * Gewichtete normierte Kreuzkorrelation (NCC). Unempfindlich gegen Helligkeit und Kontrast,
 * also auch gegen Lampenflackern. Das Gewicht betont die Objektmitte.
 */
export interface Tpl {
  w: number;
  h: number;
  gray: Float32Array;
  wgt: Float32Array;
  /** wgt · (gray − gewichteter Mittelwert) */
  wt: Float32Array;
  W: number;
  tn: number;
}

export function makeTpl(gray: Float32Array, w: number, h: number, wgt: Float32Array): Tpl {
  const n = w * h;
  let W = 0;
  let m = 0;
  for (let i = 0; i < n; i++) {
    W += wgt[i];
    m += wgt[i] * gray[i];
  }
  m /= W || 1;
  const wt = new Float32Array(n);
  let tn2 = 0;
  for (let i = 0; i < n; i++) {
    const t = gray[i] - m;
    wt[i] = wgt[i] * t;
    tn2 += wgt[i] * t * t;
  }
  return { w, h, gray, wgt, wt, W, tn: Math.sqrt(tn2) };
}

/** Ausgangsgewicht: weiche Ellipse, Rand etwa 0,2. */
export function ellipseWeights(w: number, h: number, sigma = 0.55): Float32Array {
  const out = new Float32Array(w * h);
  const hw = (w - 1) / 2 || 1;
  const hh = (h - 1) / 2 || 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = (x - (w - 1) / 2) / (hw + 0.5);
      const ny = (y - (h - 1) / 2) / (hh + 0.5);
      out[y * w + x] = Math.exp(-(nx * nx + ny * ny) / (2 * sigma * sigma));
    }
  }
  return out;
}

/** Halbe Auflösung (2×2-Mittel), für die Grobsuche. */
export function halve(t: Tpl): Tpl {
  const w2 = Math.max(2, t.w >> 1);
  const h2 = Math.max(2, t.h >> 1);
  const gray = new Float32Array(w2 * h2);
  const wgt = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const x0 = Math.min(t.w - 1, x * 2);
      const y0 = Math.min(t.h - 1, y * 2);
      const x1 = Math.min(t.w - 1, x0 + 1);
      const y1 = Math.min(t.h - 1, y0 + 1);
      const i = y * w2 + x;
      gray[i] = (t.gray[y0 * t.w + x0] + t.gray[y0 * t.w + x1] + t.gray[y1 * t.w + x0] + t.gray[y1 * t.w + x1]) / 4;
      wgt[i] = (t.wgt[y0 * t.w + x0] + t.wgt[y0 * t.w + x1] + t.wgt[y1 * t.w + x0] + t.wgt[y1 * t.w + x1]) / 4;
    }
  }
  return makeTpl(gray, w2, h2, wgt);
}

/**
 * NCC der Schablone mit der linken oberen Ecke (x0, y0) im Bild. −2, wenn sie nicht ganz hineinpasst.
 */
export function nccAt(img: Float32Array, stride: number, imgH: number, x0: number, y0: number, t: Tpl): number {
  if (x0 < 0 || y0 < 0 || x0 + t.w > stride || y0 + t.h > imgH) return -2;
  let sp = 0;
  let spp = 0;
  let spt = 0;
  let i = 0;
  const { w, h, wgt, wt } = t;
  for (let y = 0; y < h; y++) {
    const base = (y0 + y) * stride + x0;
    for (let x = 0; x < w; x++, i++) {
      const p = img[base + x];
      const g = wgt[i];
      sp += g * p;
      spp += g * p * p;
      spt += wt[i] * p;
    }
  }
  const v = spp - (sp * sp) / t.W;
  if (v < 1e-3 * t.W) return 0;
  const den = Math.sqrt(v) * t.tn;
  return den < 1e-9 ? 0 : spt / den;
}

/** Subpixel-Versatz aus drei Werten (Parabel durch die Spitze), begrenzt auf ±0,5. */
export function parabolaOffset(l: number, c: number, r: number): number {
  const d = l - 2 * c + r;
  if (d >= -1e-9) return 0;
  const o = (0.5 * (l - r)) / d;
  return o < -0.5 ? -0.5 : o > 0.5 ? 0.5 : o;
}
