// Wackeln der Kamera: Feste Punkte im Raum werden in jedem Bild wiedergefunden, immer gegen dasselbe
// Referenzbild. So summieren sich kleine Fehler nicht auf.

import type { Frame } from './frame.ts';
import { IDENTITY, type Similarity } from './similarity.ts';

const R = 5; // halbe Kantenlänge des Suchflecks (halbe Auflösung)
const N = (2 * R + 1) ** 2;

interface Mark {
  x: number;
  y: number;
  /** Helligkeit des Flecks ohne Mittelwert, dazu Ableitungen */
  t: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
  /** Kehrwert der 2×2-Matrix */
  ixx: number;
  ixy: number;
  iyy: number;
  contrast: number;
}

export class CameraMotion {
  private marks: Mark[] = [];
  private last: Similarity = IDENTITY;
  private readonly w: number;
  private readonly h: number;

  constructor(ref: Frame) {
    const w = (this.w = ref.hw);
    const h = (this.h = ref.hh);
    const im = ref.hy;
    const cols = 16;
    const rows = Math.max(4, Math.round((cols * h) / w));
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x0 = Math.max(R + 2, Math.round((c * w) / cols));
        const x1 = Math.min(w - R - 3, Math.round(((c + 1) * w) / cols));
        const y0 = Math.max(R + 2, Math.round((r * h) / rows));
        const y1 = Math.min(h - R - 3, Math.round(((r + 1) * h) / rows));
        let best = 0;
        let bx = -1;
        let by = -1;
        for (let y = y0; y < y1; y += 2)
          for (let x = x0; x < x1; x += 2) {
            let xx = 0;
            let yy = 0;
            let xy = 0;
            for (let j = -3; j <= 3; j += 1)
              for (let i = -3; i <= 3; i += 1) {
                const p = (y + j) * w + x + i;
                const gx = im[p + 1]! - im[p - 1]!;
                const gy = im[p + w]! - im[p - w]!;
                xx += gx * gx;
                yy += gy * gy;
                xy += gx * gy;
              }
            const e = (xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
            if (e > best) {
              best = e;
              bx = x;
              by = y;
            }
          }
        if (best > 49 * 60) this.marks.push(mark(im, w, bx, by));
      }
  }

  /** Lage des Bildes gegenüber dem Referenzbild; bei zu wenig Struktur null. */
  locate(f: Frame): Similarity | null {
    if (this.marks.length < 8) return null;
    const { w, h } = this;
    const im = f.hy;
    const pts: number[] = [];
    // Vorhersage in halber Auflösung
    const s = this.last;
    for (const m of this.marks) {
      let x = s.a * m.x - s.b * m.y + s.tx / 2;
      let y = s.b * m.x + s.a * m.y + s.ty / 2;
      let ok = false;
      const buf = new Float32Array(N);
      for (let it = 0; it < 10; it++) {
        const fx = Math.floor(x);
        const fy = Math.floor(y);
        if (fx < R + 1 || fy < R + 1 || fx > w - R - 3 || fy > h - R - 3) break;
        const ax = x - fx;
        const ay = y - fy;
        const c0 = (1 - ax) * (1 - ay);
        const c1 = ax * (1 - ay);
        const c2 = (1 - ax) * ay;
        const c3 = ax * ay;
        let mean = 0;
        for (let j = -R, k = 0; j <= R; j++) {
          let p = (fy + j) * w + fx - R;
          for (let i = -R; i <= R; i++, k++, p++) {
            const v = c0 * im[p]! + c1 * im[p + 1]! + c2 * im[p + w]! + c3 * im[p + w + 1]!;
            buf[k] = v;
            mean += v;
          }
        }
        mean /= N;
        let ex = 0;
        let ey = 0;
        let cross = 0;
        let own = 0;
        for (let k = 0; k < N; k++) {
          const v = buf[k]! - mean;
          cross += v * m.t[k]!;
          own += v * v;
        }
        const gain = own > 1 ? Math.min(2, Math.max(0.5, cross / own)) : 1;
        let err = 0;
        for (let k = 0; k < N; k++) {
          const d = m.t[k]! - (buf[k]! - mean) * gain;
          ex += d * m.gx[k]!;
          ey += d * m.gy[k]!;
          err += d * d;
        }
        const dx = m.ixx * ex + m.ixy * ey;
        const dy = m.ixy * ex + m.iyy * ey;
        x += Math.max(-2, Math.min(2, dx));
        y += Math.max(-2, Math.min(2, dy));
        if (Math.abs(dx) + Math.abs(dy) < 0.01) {
          ok = err < 0.35 * m.contrast;
          break;
        }
      }
      if (ok) pts.push(m.x, m.y, x, y);
    }
    const fit = fitSimilarity(pts);
    if (!fit) return null;
    this.last = fit;
    return fit;
  }

  /** Nach einem Sprung in der Bildfolge wieder von vorn vorhersagen */
  restart(from: Similarity = IDENTITY): void {
    this.last = from;
  }
}

function mark(im: Uint8Array, w: number, x: number, y: number): Mark {
  const t = new Float32Array(N);
  const gx = new Float32Array(N);
  const gy = new Float32Array(N);
  let mean = 0;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let j = -R, k = 0; j <= R; j++)
    for (let i = -R; i <= R; i++, k++) {
      const p = (y + j) * w + x + i;
      t[k] = im[p]!;
      mean += im[p]!;
      gx[k] = (im[p + 1]! - im[p - 1]!) / 2;
      gy[k] = (im[p + w]! - im[p - w]!) / 2;
      xx += gx[k]! ** 2;
      yy += gy[k]! ** 2;
      xy += gx[k]! * gy[k]!;
    }
  mean /= N;
  let contrast = 0;
  for (let k = 0; k < N; k++) {
    t[k]! -= mean;
    contrast += t[k]! ** 2;
  }
  const d = xx * yy - xy * xy;
  return { x, y, t, gx, gy, ixx: yy / d, ixy: -xy / d, iyy: xx / d, contrast };
}

/** Punkte in halber Auflösung (Bildpunkt-Nummern) → Ähnlichkeitsabbildung im vollen Analysebild */
function fitSimilarity(p: number[]): Similarity | null {
  const n = p.length / 4;
  if (n < 6) return null;
  const at = (k: number): [number, number, number, number] => [
    2 * p[4 * k]! + 1,
    2 * p[4 * k + 1]! + 1,
    2 * p[4 * k + 2]! + 1,
    2 * p[4 * k + 3]! + 1,
  ];
  // Start: häufigste Verschiebung, damit bewegte Dinge nicht stören
  const dx: number[] = [];
  const dy: number[] = [];
  for (let k = 0; k < n; k++) {
    const [x, y, u, v] = at(k);
    dx.push(u - x);
    dy.push(v - y);
  }
  const mid = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1]!;
  let s: Similarity = { a: 1, b: 0, tx: mid(dx), ty: mid(dy) };
  let good = 0;
  for (const limit of [6, 4, 2.5, 1.5, 1, 1]) {
    let sw = 0;
    let mx = 0;
    let my = 0;
    let mu = 0;
    let mv = 0;
    const ws: number[] = [];
    good = 0;
    for (let k = 0; k < n; k++) {
      const [x, y, u, v] = at(k);
      const r = Math.hypot(s.a * x - s.b * y + s.tx - u, s.b * x + s.a * y + s.ty - v) / limit;
      const w = r < 1 ? (1 - r * r) ** 2 : 0;
      if (w > 0) good++;
      ws.push(w);
      sw += w;
      mx += w * x;
      my += w * y;
      mu += w * u;
      mv += w * v;
    }
    if (good < 5) return null;
    mx /= sw;
    my /= sw;
    mu /= sw;
    mv /= sw;
    let sa = 0;
    let sb = 0;
    let ss = 1e-9;
    for (let k = 0; k < n; k++) {
      const [x, y, u, v] = at(k);
      const w = ws[k]!;
      sa += w * ((x - mx) * (u - mu) + (y - my) * (v - mv));
      sb += w * ((x - mx) * (v - mv) - (y - my) * (u - mu));
      ss += w * ((x - mx) ** 2 + (y - my) ** 2);
    }
    const a = sa / ss;
    const b = sb / ss;
    if (Math.abs(a - 1) > 0.15 || Math.abs(b) > 0.2) return null;
    s = { a, b, tx: mu - a * mx + b * my, ty: mv - b * mx - a * my };
  }
  return good >= Math.max(6, 0.3 * n) ? s : null;
}
