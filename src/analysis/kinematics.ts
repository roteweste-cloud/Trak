import type { Calibration, DataColumn, DataSeries, TimeBase, Track, VideoMeta } from '../core/types';
import { heightOf, metersPerPixel, pixelToWorld } from './coords';

export const G = 9.81;

/**
 * Lokale Polynomregression (Grad 2) über ein Zeitfenster. Liefert Wert, 1. und 2. Ableitung.
 * Das Fenster ist in Sekunden definiert und überbrückt keine Lücken. Einfache Differenzen
 * würden das Messrauschen mit der Bildrate verstärken (bei 240 Hz unbrauchbar).
 */
export function localPolynomial(
  t: ArrayLike<number>,
  y: ArrayLike<number>,
  windowSec: number,
): { value: Float64Array; d1: Float64Array; d2: Float64Array } {
  const n = t.length;
  const value = new Float64Array(n).fill(NaN);
  const d1 = new Float64Array(n).fill(NaN);
  const d2 = new Float64Array(n).fill(NaN);
  if (n < 3) return { value, d1, d2 };

  const dts: number[] = [];
  for (let i = 1; i < n; i++) dts.push(t[i] - t[i - 1]);
  dts.sort((a, b) => a - b);
  const medDt = dts[Math.floor(dts.length / 2)] || 1e-3;
  const breakDt = medDt * 2.5 + 1e-9;
  const run = new Int32Array(n);
  for (let i = 1; i < n; i++) run[i] = run[i - 1] + (t[i] - t[i - 1] > breakDt ? 1 : 0);

  const half = Math.max(windowSec / 2, medDt * 1.01);
  for (let i = 0; i < n; i++) {
    let lo = i;
    let hi = i;
    while (lo > 0 && run[lo - 1] === run[i] && t[i] - t[lo - 1] <= half) lo--;
    while (hi < n - 1 && run[hi + 1] === run[i] && t[hi + 1] - t[i] <= half) hi++;
    if (hi - lo + 1 < 3) continue;
    // y ≈ c0 + c1 u + c2 u², u = (t - ti) / h
    const h = half;
    let s1 = 0, s2 = 0, s3 = 0, s4 = 0, b0 = 0, b1 = 0, b2 = 0;
    const s0 = hi - lo + 1;
    for (let j = lo; j <= hi; j++) {
      const u = (t[j] - t[i]) / h;
      const u2 = u * u;
      s1 += u;
      s2 += u2;
      s3 += u2 * u;
      s4 += u2 * u2;
      b0 += y[j];
      b1 += u * y[j];
      b2 += u2 * y[j];
    }
    const c = solve3([s0, s1, s2, s1, s2, s3, s2, s3, s4], [b0, b1, b2]);
    if (!c) continue;
    value[i] = c[0];
    d1[i] = c[1] / h;
    d2[i] = (2 * c[2]) / (h * h);
  }
  return { value, d1, d2 };
}

function solve3(A: number[], b: number[]): number[] | null {
  const M = [
    [A[0], A[1], A[2], b[0]],
    [A[3], A[4], A[5], b[1]],
    [A[6], A[7], A[8], b[2]],
  ];
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < 3; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = M[r][3];
    for (let k = r + 1; k < 3; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** Zeit in Sekunden der Wirklichkeit für Bild f. */
export function frameTime(meta: VideoMeta, tb: TimeBase, f: number): number {
  return (meta.timestamps[f] - meta.timestamps[tb.zeroFrame]) / tb.timeScale;
}

/**
 * Vorschlag für das Glättungsfenster: etwa 11 Bilder, mindestens 80 ms, höchstens 250 ms.
 * Die Beschleunigung (2. Ableitung) verstärkt Positionsrauschen stark: Bei 7 Bildern und 120 Hz
 * schwankt a(t) um etwa ±2 m/s², bei 11 Bildern um etwa ±0,5 m/s².
 */
export function defaultSmoothing(meta: VideoMeta, tb: TimeBase): number {
  const dt = meta.durationSec / Math.max(1, meta.frameCount - 1) / tb.timeScale;
  return Math.min(0.25, Math.max(dt * 11, 0.08));
}

export interface SeriesOptions {
  smoothingSec: number;
  /** Nur sichere Punkte (ok/manual) statt auch unsichere. */
  onlyConfident: boolean;
}

function col(id: string, label: string, unit: string, n: number): DataColumn {
  return { id, label, unit, values: new Float64Array(n).fill(NaN) };
}

export function buildSeries(
  track: Track,
  meta: VideoMeta,
  tb: TimeBase,
  cal: Calibration | null,
  opts: SeriesOptions,
): DataSeries {
  const frames: number[] = [];
  for (let f = Math.max(0, tb.startFrame); f <= Math.min(meta.frameCount - 1, tb.endFrame); f++) {
    const p = track.points[f];
    if (!p || p.status === 'lost') continue;
    if (opts.onlyConfident && (p.status === 'uncertain' || p.status === 'predicted')) continue;
    frames.push(f);
  }
  const n = frames.length;
  const metric = !!cal && metersPerPixel(cal) !== 1;
  const lenUnit = metric ? 'm' : 'px';
  const C = {
    t: col('t', 't', 's', n),
    x: col('x', 'x', lenUnit, n),
    y: col('y', 'y', lenUnit, n),
    s: col('s', 's (Weg)', lenUnit, n),
    r: col('r', 'r (Abstand)', lenUnit, n),
    phi: col('phi', 'φ', '°', n),
    vx: col('vx', 'vₓ', `${lenUnit}/s`, n),
    vy: col('vy', 'v_y', `${lenUnit}/s`, n),
    v: col('v', 'v', `${lenUnit}/s`, n),
    ax: col('ax', 'aₓ', `${lenUnit}/s²`, n),
    ay: col('ay', 'a_y', `${lenUnit}/s²`, n),
    a: col('a', 'a', `${lenUnit}/s²`, n),
    ekin: col('ekin', 'E_kin', 'J', n),
    epot: col('epot', 'E_pot', 'J', n),
    eges: col('eges', 'E_ges', 'J', n),
    px: col('px', 'pₓ', 'kg·m/s', n),
    py: col('py', 'p_y', 'kg·m/s', n),
    p: col('p', 'p', 'kg·m/s', n),
  };
  const tt = new Float64Array(n);
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let path = 0;
  for (let i = 0; i < n; i++) {
    const p = track.points[frames[i]]!;
    const w = pixelToWorld(p, cal);
    tt[i] = frameTime(meta, tb, frames[i]);
    xs[i] = w.x;
    ys[i] = w.y;
    if (i > 0) path += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
    C.t.values[i] = tt[i];
    C.x.values[i] = w.x;
    C.y.values[i] = w.y;
    C.s.values[i] = path;
    C.r.values[i] = Math.hypot(w.x, w.y);
    C.phi.values[i] = (Math.atan2(w.y, w.x) * 180) / Math.PI;
  }
  const px = localPolynomial(tt, xs, opts.smoothingSec);
  const py = localPolynomial(tt, ys, opts.smoothingSec);
  const mass = track.massKg;
  for (let i = 0; i < n; i++) {
    const vx = px.d1[i];
    const vy = py.d1[i];
    C.vx.values[i] = vx;
    C.vy.values[i] = vy;
    C.v.values[i] = Math.hypot(vx, vy);
    C.ax.values[i] = px.d2[i];
    C.ay.values[i] = py.d2[i];
    C.a.values[i] = Math.hypot(px.d2[i], py.d2[i]);
    if (metric) {
      const h = heightOf(track.points[frames[i]]!, cal);
      C.ekin.values[i] = 0.5 * mass * (vx * vx + vy * vy);
      C.epot.values[i] = mass * G * h;
      C.eges.values[i] = C.ekin.values[i] + C.epot.values[i];
      C.px.values[i] = mass * vx;
      C.py.values[i] = mass * vy;
      C.p.values[i] = mass * C.v.values[i];
    }
  }
  const columns: Record<string, DataColumn> = {};
  for (const c of Object.values(C)) {
    if (!metric && ['ekin', 'epot', 'eges', 'px', 'py', 'p'].includes(c.id)) continue;
    columns[c.id] = c;
  }
  return {
    trackId: track.id,
    name: track.name,
    color: track.color,
    frames: Int32Array.from(frames),
    unsure: Uint8Array.from(frames, (f) => {
      const st = track.points[f]!.status;
      return st === 'uncertain' || st === 'predicted' ? 1 : 0;
    }),
    columns,
  };
}
