/** Bildhilfen für die Vision-Engine (DOM-frei, für Hauptthread, Web Worker und Vitest). */

export interface VisionFrame {
  w: number;
  h: number;
  cw: number;
  ch: number;
  y: Uint8Array;
  cb: Uint8Array;
  cr: Uint8Array;
  meanY: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function computeMeanY(y: Uint8Array): number {
  let sum = 0;
  const step = Math.max(1, y.length >> 12);
  let n = 0;
  for (let i = 0; i < y.length; i += step) {
    sum += y[i];
    n++;
  }
  return n > 0 ? sum / n : 128;
}

export function makeVisionFrame(
  w: number,
  h: number,
  cw: number,
  ch: number,
  y: Uint8Array,
  cb: Uint8Array,
  cr: Uint8Array,
): VisionFrame {
  return { w, h, cw, ch, y, cb, cr, meanY: computeMeanY(y) };
}

/** Bilineares Auslesen einer 8-Bit-Ebene. */
export function sampleBilinear(data: Uint8Array, w: number, h: number, x: number, y: number): number {
  const cx = clamp(x, 0, w - 1.0001);
  const cy = clamp(y, 0, h - 1.0001);
  const x0 = cx | 0;
  const y0 = cy | 0;
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = y0 * w + x0;
  const a = data[i00] + (data[i00 + 1] - data[i00]) * fx;
  const b = data[i00 + w] + (data[i00 + w + 1] - data[i00 + w]) * fx;
  return a + (b - a) * fy;
}

/** Schnelles 2×2-Herunterskalieren einer Helligkeitsebene auf halbe Auflösung (cw × ch). */
export function downsampleY2x(y: Uint8Array, w: number, h: number): Uint8Array {
  const cw = w >> 1;
  const ch = h >> 1;
  const out = new Uint8Array(cw * ch);
  for (let py = 0; py < ch; py++) {
    const r0 = py * 2 * w;
    const r1 = r0 + w;
    const dst = py * cw;
    for (let px = 0; px < cw; px++) {
      const a = r0 + px * 2;
      const b = r1 + px * 2;
      out[dst + px] = (y[a] + y[a + 1] + y[b] + y[b + 1] + 2) >> 2;
    }
  }
  return out;
}

/** Gradientenbetrag |∇Y| (zentrale Differenzen, normiert auf 0..255). */
export function computeGradMag(y: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let py = 1; py < h - 1; py++) {
    const row = py * w;
    for (let px = 1; px < w - 1; px++) {
      const idx = row + px;
      const gx = y[idx + 1] - y[idx - 1];
      const gy = y[idx + w] - y[idx - w];
      const mag = Math.abs(gx) + Math.abs(gy);
      out[idx] = mag > 255 ? 255 : mag;
    }
  }
  return out;
}

/** 2D-Integralbild für O(1)-Rechtecksummen über eine Float32-Karte. */
export function buildIntegral(map: Float32Array, w: number, h: number): Float64Array {
  const iw = w + 1;
  const out = new Float64Array(iw * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const srcRow = y * w;
    const dstRow = (y + 1) * iw;
    const prevRow = y * iw;
    for (let x = 0; x < w; x++) {
      rowSum += map[srcRow + x];
      out[dstRow + x + 1] = out[prevRow + x + 1] + rowSum;
    }
  }
  return out;
}

export function boxSum(integral: Float64Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  const iw = w + 1;
  return (
    integral[y1 * iw + x1] -
    integral[y0 * iw + x1] -
    integral[y1 * iw + x0] +
    integral[y0 * iw + x0]
  );
}
