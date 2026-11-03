import type { PixelFrame } from '../core/types';

/** Bild für den Tracker: Helligkeit als Float32 plus Originalpixel für Farbvergleiche. */
export interface Prepared {
  width: number;
  height: number;
  gray: Float32Array;
  rgba: Uint8ClampedArray;
  /** Original-Pixel je Arbeits-Pixel. */
  scale: number;
  /** Mittlere Helligkeit, zum Ausgleich von Lampenflackern. */
  meanLum: number;
}

export function prepareFrame(frame: PixelFrame): Prepared {
  const n = frame.width * frame.height;
  const gray = new Float32Array(n);
  const d = frame.data;
  let sum = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const g = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    gray[i] = g;
    sum += g;
  }
  return {
    width: frame.width,
    height: frame.height,
    gray,
    rgba: d,
    scale: frame.scale,
    meanLum: sum / Math.max(1, n),
  };
}

/** Bilinear abgetastete Helligkeit; (x, y) in Pixelindex-Koordinaten (Pixelmitte = ganzzahlig). */
export function sampleGray(img: Prepared, x: number, y: number): number {
  const w = img.width;
  const h = img.height;
  const cx = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  const cy = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = cx - x0;
  const fy = cy - y0;
  const g = img.gray;
  const a = g[y0 * w + x0] * (1 - fx) + g[y0 * w + x1] * fx;
  const b = g[y1 * w + x0] * (1 - fx) + g[y1 * w + x1] * fx;
  return a * (1 - fy) + b * fy;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
