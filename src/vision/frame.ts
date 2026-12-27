// Ein Bild, wie der Tracker es braucht: Helligkeit in voller, Farbe in halber Auflösung.

export interface Frame {
  /** Nummer des Bildes in der Datei */
  index: number;
  /** Echte Zeit (s) */
  time: number;
  w: number;
  h: number;
  /** Helligkeit, w×h */
  y: Uint8Array;
  /** halbe Auflösung: hw×hh */
  hw: number;
  hh: number;
  hy: Uint8Array;
  cb: Uint8Array;
  cr: Uint8Array;
}

/** RGBA-Bild (z. B. aus getImageData) in Helligkeit und Farbe zerlegen. */
export function frameFromRgba(rgba: ArrayLike<number>, w: number, h: number, index: number, time: number): Frame {
  const y = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < y.length; i++, p += 4) {
    y[i] = (19595 * rgba[p]! + 38470 * rgba[p + 1]! + 7471 * rgba[p + 2]! + 32768) >> 16;
  }
  const hw = w >> 1;
  const hh = h >> 1;
  const cb = new Uint8Array(hw * hh);
  const cr = new Uint8Array(hw * hh);
  for (let j = 0, o = 0; j < hh; j++) {
    let p = j * 2 * w * 4;
    const q = w * 4;
    for (let i = 0; i < hw; i++, o++, p += 8) {
      const r = rgba[p]! + rgba[p + 4]! + rgba[p + q]! + rgba[p + q + 4]!;
      const g = rgba[p + 1]! + rgba[p + 5]! + rgba[p + q + 1]! + rgba[p + q + 5]!;
      const b = rgba[p + 2]! + rgba[p + 6]! + rgba[p + q + 2]! + rgba[p + q + 6]!;
      cb[o] = 128 + ((-11059 * r - 21709 * g + 32768 * b + 131072) >> 18);
      cr[o] = 128 + ((32768 * r - 27439 * g - 5329 * b + 131072) >> 18);
    }
  }
  return { index, time, w, h, y, hw, hh, hy: halve(y, w, h), cb, cr };
}

/** Mittelwert je 2×2 Bildpunkte */
export function halve(src: Uint8Array, w: number, h: number): Uint8Array {
  const hw = w >> 1;
  const hh = h >> 1;
  const out = new Uint8Array(hw * hh);
  for (let j = 0, o = 0; j < hh; j++) {
    let p = j * 2 * w;
    for (let i = 0; i < hw; i++, o++, p += 2) out[o] = (src[p]! + src[p + 1]! + src[p + w]! + src[p + w + 1]! + 2) >> 2;
  }
  return out;
}

/** Größe, in der ein Video ausgewertet wird: lange Seite höchstens `long`, gerade Zahlen. */
export function analysisSize(width: number, height: number, long: number): { w: number; h: number } {
  const k = Math.min(1, long / Math.max(width, height));
  const even = (v: number): number => Math.max(16, Math.round((v * k) / 2) * 2);
  return { w: even(width), h: even(height) };
}
