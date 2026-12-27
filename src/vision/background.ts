// Hintergrund ohne bewegte Dinge (halbe Auflösung, Koordinaten des Referenzbilds) und Ausgleich von
// Lichtflackern: Leuchten flackern mit 100 Hz, das gibt wandernde helle und dunkle Streifen.

import type { Frame } from './frame.ts';
import type { Similarity } from './similarity.ts';

/** Ein Streifen fasst so viele Bildzeilen halber Auflösung zusammen. */
const BAND = 4;

/** Helligkeitsfaktor je Streifen des gefilmten Bildes */
export type Gain = Float32Array;

export interface Planes {
  y: Uint8Array;
  cb: Uint8Array;
  cr: Uint8Array;
  /** 0 = Stelle war nicht im Bild; null = alles sichtbar */
  seen: Uint8Array | null;
}

export interface Background extends Planes {
  w: number;
  h: number;
  /** übliche Schwankung der Helligkeit je Bildpunkt */
  noise: Float32Array;
  noiseC: number;
}

export const flatGain = (hh: number): Gain => new Float32Array(Math.ceil(hh / BAND)).fill(1);

export function gainAt(g: Gain, row: number): number {
  const p = row / BAND - 0.5;
  const i = Math.max(0, Math.min(g.length - 2, Math.floor(p)));
  const f = Math.max(0, Math.min(1, p - i));
  return g[i]! * (1 - f) + g[i + 1]! * f;
}

/** Bild in Lage und Helligkeit des Referenzbilds bringen (halbe Auflösung). */
export function align(f: Frame, s: Similarity | null, g: Gain, out: Planes): void {
  const { hw: w, hh: h } = f;
  if (!s) {
    for (let j = 0, o = 0; j < h; j++) {
      const k = 1 / gainAt(g, j + 0.5);
      for (let i = 0; i < w; i++, o++) {
        const y = f.hy[o]! * k;
        out.y[o] = y > 255 ? 255 : y;
        out.cb[o] = 128 + (f.cb[o]! - 128) * k;
        out.cr[o] = 128 + (f.cr[o]! - 128) * k;
      }
    }
    return;
  }
  const seen = out.seen!;
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o++) {
      const X = 2 * i + 1;
      const Y = 2 * j + 1;
      const u = (s.a * X - s.b * Y + s.tx) / 2 - 0.5;
      const v = (s.b * X + s.a * Y + s.ty) / 2 - 0.5;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      if (iu < 0 || iv < 0 || iu >= w - 1 || iv >= h - 1) {
        seen[o] = 0;
        continue;
      }
      seen[o] = 1;
      const fu = u - iu;
      const fv = v - iv;
      const c0 = (1 - fu) * (1 - fv);
      const c1 = fu * (1 - fv);
      const c2 = (1 - fu) * fv;
      const c3 = fu * fv;
      const p = iv * w + iu;
      const k = 1 / gainAt(g, v + 0.5);
      const mix = (a: Uint8Array): number => c0 * a[p]! + c1 * a[p + 1]! + c2 * a[p + w]! + c3 * a[p + w + 1]!;
      const y = mix(f.hy) * k + 0.5;
      out.y[o] = y > 255 ? 255 : y;
      out.cb[o] = 128.5 + (mix(f.cb) - 128) * k;
      out.cr[o] = 128.5 + (mix(f.cr) - 128) * k;
    }
}

export const newPlanes = (n: number, moving: boolean): Planes => ({
  y: new Uint8Array(n),
  cb: new Uint8Array(n),
  cr: new Uint8Array(n),
  seen: moving ? new Uint8Array(n) : null,
});

/** Helligkeitsfaktoren eines Bildes gegenüber dem Hintergrund */
export function measureGain(f: Frame, inverse: Similarity | null, bg: Uint8Array): Gain {
  const { hw: w, hh: h } = f;
  const bands = Math.ceil(h / BAND);
  const raw = new Float32Array(bands);
  const hist = new Uint32Array(256);
  for (let b = 0; b < bands; b++) {
    hist.fill(0);
    let n = 0;
    for (let j = b * BAND; j < Math.min(h, (b + 1) * BAND); j += 2)
      for (let i = (j >> 1) & 1; i < w; i += 2) {
        let o = j * w + i;
        const v = f.hy[o]!;
        if (inverse) {
          const X = 2 * i + 1;
          const Y = 2 * j + 1;
          const u = Math.round((inverse.a * X - inverse.b * Y + inverse.tx) / 2 - 0.5);
          const q = Math.round((inverse.b * X + inverse.a * Y + inverse.ty) / 2 - 0.5);
          if (u < 0 || q < 0 || u >= w || q >= h) continue;
          o = q * w + u;
        }
        const base = bg[o]!;
        if (base < 25 || base > 245 || v > 250) continue;
        const r = Math.round((v / base) * 100);
        if (r > 0 && r < 256) {
          hist[r]!++;
          n++;
        }
      }
    if (n < 12) continue;
    // Median, zwischen den Klassen interpoliert
    let sum = 0;
    for (let r = 0; r < 256; r++) {
      if (sum + hist[r]! >= n / 2) {
        raw[b] = (r - 0.5 + (n / 2 - sum) / hist[r]!) / 100;
        break;
      }
      sum += hist[r]!;
    }
  }
  // Streifen ohne brauchbare Punkte füllen, dann glätten
  const known = raw.findIndex((x) => x > 0);
  if (known < 0) return raw.fill(1);
  for (let b = known - 1; b >= 0; b--) raw[b] = raw[b + 1]!;
  for (let b = known + 1; b < bands; b++) if (raw[b] === 0) raw[b] = raw[b - 1]!;
  const out = new Float32Array(bands);
  for (let b = 0; b < bands; b++) {
    const p = [raw[Math.max(0, b - 1)]!, raw[b]!, raw[Math.min(bands - 1, b + 1)]!];
    out[b] = p[0]! + p[1]! + p[2]! - Math.max(...p) - Math.min(...p); // Median aus drei
  }
  for (let b = 0; b < bands; b++)
    raw[b] = 0.25 * out[Math.max(0, b - 1)]! + 0.5 * out[b]! + 0.25 * out[Math.min(bands - 1, b + 1)]!;
  return raw;
}

/** Median je Bildpunkt */
export function medianOf(list: Planes[], w: number, h: number): Background {
  const n = w * h;
  const out: Background = { w, h, y: new Uint8Array(n), cb: new Uint8Array(n), cr: new Uint8Array(n), seen: null, noise: new Float32Array(n), noiseC: 2 };
  const buf = new Uint8Array(list.length);
  const med = (pick: (p: Planes) => Uint8Array, o: number): number => {
    let m = 0;
    for (const p of list) {
      if (p.seen && !p.seen[o]) continue;
      const v = pick(p)[o]!;
      let k = m++;
      while (k > 0 && buf[k - 1]! > v) {
        buf[k] = buf[k - 1]!;
        k--;
      }
      buf[k] = v;
    }
    count = m;
    return m ? buf[m >> 1]! : 0;
  };
  let count = 0;
  const Y = (p: Planes): Uint8Array => p.y;
  const B = (p: Planes): Uint8Array => p.cb;
  const R = (p: Planes): Uint8Array => p.cr;
  const chroma = new Uint32Array(256);
  for (let o = 0; o < n; o++) {
    out.y[o] = med(Y, o);
    // Abstand der Viertel ≈ 1,35 σ
    out.noise[o] = count > 3 ? (buf[(count * 3) >> 2]! - buf[count >> 2]!) / 1.35 : 3;
    out.cb[o] = med(B, o);
    if (count > 3) chroma[buf[(count * 3) >> 2]! - buf[count >> 2]!]!++;
    out.cr[o] = med(R, o);
  }
  let sum = 0;
  let q = 0;
  while (q < 40 && (sum += chroma[q]!) < n / 2) q++;
  out.noiseC = Math.max(1, (q + 0.5) / 1.35);
  return out;
}
