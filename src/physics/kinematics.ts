/**
 * Kinematik-Engine: baut aus Track + Kalibrierung + Kamera-Stabilisierung alle physikalischen
 * Datenreihen (t, s, x, y, v, vx, vy, a, ax, ay sowie Oberstufe: E_kin, E_pot, E_ges, p).
 *
 * Ableitungen über nicht-äquidistante lokale quadratische Polynomregression (Savitzky-Golay),
 * wählbar in 3 klaren Schul-Stufen: Roh · Normal · Glatt.
 */
import type {
  Calibration,
  CameraShift,
  ClipFrames,
  DataSeries,
  MotionKind,
  SeriesColumn,
  SmoothingLevel,
  Track,
  TrackStatus,
} from '../core/types';
import { hasValidScale, pixelToWorld } from './calibration';

const G_EARTH = 9.81;

/** Löst ein 3×3-Gleichungssystem A * c = b per Gauß-Elimination mit Pivotisierung. */
function solve3x3(A: number[][], b: number[]): [number, number, number] | null {
  const m = [
    [A[0][0], A[0][1], A[0][2], b[0]],
    [A[1][0], A[1][1], A[1][2], b[1]],
    [A[2][0], A[2][1], A[2][2], b[2]],
  ];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    }
    if (Math.abs(m[piv][col]) < 1e-14) return null;
    if (piv !== col) {
      const tmp = m[col];
      m[col] = m[piv];
      m[piv] = tmp;
    }
    const diag = m[col][col];
    for (let r = col + 1; r < 3; r++) {
      const f = m[r][col] / diag;
      for (let c = col; c < 4; c++) m[r][c] -= f * m[col][c];
    }
  }
  const x2 = m[2][3] / m[2][2];
  const x1 = (m[1][3] - m[1][2] * x2) / m[1][1];
  const x0 = (m[0][3] - m[0][1] * x1 - m[0][2] * x2) / m[0][0];
  return [x0, x1, x2];
}

/**
 * Lokale gewichtete quadratische Regression um jeden Zeitpunkt t[i] (nicht-äquidistant!).
 * Liefert 1. Ableitung (d1) und 2. Ableitung (d2).
 */
export function localPolyDerivatives(
  t: Float64Array,
  u: Float64Array,
  halfWindowSec: number,
  minNeighbors: number,
): { d1: Float64Array; d2: Float64Array } {
  const n = t.length;
  const d1 = new Float64Array(n).fill(NaN);
  const d2 = new Float64Array(n).fill(NaN);
  if (n < 3) return { d1, d2 };

  for (let i = 0; i < n; i++) {
    const ti = t[i];
    // Fenster bestimmen: mindestens `minNeighbors` Punkte einbeziehen
    let lo = i;
    let hi = i;
    while (lo > 0 && ti - t[lo - 1] <= halfWindowSec) lo--;
    while (hi < n - 1 && t[hi + 1] - ti <= halfWindowSec) hi++;
    while (hi - lo + 1 < minNeighbors && (lo > 0 || hi < n - 1)) {
      const dLeft = lo > 0 ? ti - t[lo - 1] : Infinity;
      const dRight = hi < n - 1 ? t[hi + 1] - ti : Infinity;
      if (dLeft <= dRight) lo--;
      else hi++;
    }
    const count = hi - lo + 1;
    if (count < 3) continue;

    // Maximalen Zeitabstand im Fenster für Tricube-Gewichte bestimmen
    const span = Math.max(1e-6, ti - t[lo], t[hi] - ti) * 1.05;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
    let b0 = 0, b1 = 0, b2 = 0;

    for (let j = lo; j <= hi; j++) {
      const dt = t[j] - ti;
      const r = Math.min(0.999, Math.abs(dt) / span);
      const w = (1 - r * r * r) ** 3;
      const dt2 = dt * dt;
      s0 += w;
      s1 += w * dt;
      s2 += w * dt2;
      s3 += w * dt2 * dt;
      s4 += w * dt2 * dt2;
      const val = u[j];
      b0 += w * val;
      b1 += w * dt * val;
      b2 += w * dt2 * val;
    }

    const coef = solve3x3(
      [
        [s0, s1, s2],
        [s1, s2, s3],
        [s2, s3, s4],
      ],
      [b0, b1, b2],
    );
    if (coef) {
      d1[i] = coef[1];
      d2[i] = 2 * coef[2];
    }
  }
  return { d1, d2 };
}

function smoothingParams(level: SmoothingLevel, clip: ClipFrames): { halfWin: number; minPts: number } {
  const fps = Math.max(10, clip.effectiveFps || 30);
  const dt = 1 / fps;
  const dur = clip.count > 1 ? clip.timesSec[clip.count - 1] - clip.timesSec[0] : 1;
  if (level === 'raw') {
    return { halfWin: dt * 1.6, minPts: 3 };
  }
  if (level === 'smooth') {
    return { halfWin: Math.min(dur * 0.25, Math.max(dt * 4.5, 0.14)), minPts: 7 };
  }
  // 'normal' (Standard für Klasse 10: ausgewogen zwischen Präzision und ruhiger Kurve)
  return { halfWin: Math.min(dur * 0.16, Math.max(dt * 2.6, 0.085)), minPts: 5 };
}

function detectMotionKind(x: Float64Array, y: Float64Array): MotionKind {
  if (x.length < 3) return 'horizontal';
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < x.length; i++) {
    if (x[i] < minX) minX = x[i];
    if (x[i] > maxX) maxX = x[i];
    if (y[i] < minY) minY = y[i];
    if (y[i] > maxY) maxY = y[i];
  }
  const rx = maxX - minX;
  const ry = maxY - minY;
  const maxR = Math.max(rx, ry, 1e-6);
  if (ry / maxR < 0.22) return 'horizontal';
  if (rx / maxR < 0.22) return 'vertical';
  return 'planar2d';
}

export function buildDataSeries(
  track: Track,
  clip: ClipFrames,
  cal: Calibration,
  shift: CameraShift | null,
  smoothing: SmoothingLevel,
  onlyConfident = false,
): DataSeries {
  const framesArr: number[] = [];
  const statuses: TrackStatus[] = [];
  const tArr: number[] = [];
  const xArr: number[] = [];
  const yArr: number[] = [];

  for (let f = 0; f < Math.min(clip.count, track.points.length); f++) {
    const p = track.points[f];
    if (!p || p.status === 'lost') continue;
    if (onlyConfident && p.status !== 'ok' && p.status !== 'manual') continue;
    const w = pixelToWorld(p, f, cal, shift);
    framesArr.push(f);
    statuses.push(p.status);
    tArr.push(clip.timesSec[f]);
    xArr.push(w.x);
    yArr.push(w.y);
  }

  const n = framesArr.length;
  const frames = Int32Array.from(framesArr);
  const t = Float64Array.from(tArr);
  // Zeit bei 0 am ersten gemessenen Punkt beginnen lassen (t = 0 beim Bewegungsstart!)
  if (n > 0) {
    const t0 = t[0];
    for (let i = 0; i < n; i++) t[i] -= t0;
  }
  const x = Float64Array.from(xArr);
  const y = Float64Array.from(yArr);

  const motionKind = detectMotionKind(x, y);
  const scaled = hasValidScale(cal);
  const uLen = scaled ? 'm' : 'px';
  const uVel = scaled ? 'm/s' : 'px/s';
  const uAcc = scaled ? 'm/s²' : 'px/s²';

  // Primäre Weg-Koordinate `s` für das Klasse-10 t-s-Diagramm:
  // - horizontal: Weg entlang x (Vorzeichen so, dass Bewegung positiv ansteigt)
  // - vertical (z. B. freier Fall): Fall-/Steigstrecke ab Start (positiv in Hauptbewegungsrichtung)
  // - 2D: zurückgelegte Bogenlänge entlang der Bahn
  const s = new Float64Array(n);
  if (n > 0) {
    if (motionKind === 'horizontal') {
      const sign = x[n - 1] - x[0] >= 0 ? 1 : -1;
      for (let i = 0; i < n; i++) s[i] = (x[i] - x[0]) * sign;
    } else if (motionKind === 'vertical') {
      const sign = y[n - 1] - y[0] >= 0 ? 1 : -1;
      for (let i = 0; i < n; i++) s[i] = (y[i] - y[0]) * sign;
    } else {
      s[0] = 0;
      for (let i = 1; i < n; i++) {
        s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
      }
    }
  }

  const { halfWin, minPts } = smoothingParams(smoothing, clip);
  const dx = localPolyDerivatives(t, x, halfWin, minPts);
  const dy = localPolyDerivatives(t, y, halfWin, minPts);
  const ds = localPolyDerivatives(t, s, halfWin, minPts);

  const vx = dx.d1;
  const vy = dy.d1;
  const ax = dx.d2;
  const ay = dy.d2;
  const v = new Float64Array(n);
  const a = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    if (motionKind === 'planar2d') {
      v[i] = Number.isFinite(vx[i]) && Number.isFinite(vy[i]) ? Math.hypot(vx[i], vy[i]) : NaN;
      a[i] = Number.isFinite(ax[i]) && Number.isFinite(ay[i]) ? Math.hypot(ax[i], ay[i]) : NaN;
    } else {
      // Bei 1D-Bewegungen (Fall, Wagen, Pendel) sind v = ds/dt und a = d²s/dt² mit Vorzeichen viel lehrreicher!
      v[i] = ds.d1[i];
      a[i] = ds.d2[i];
    }
  }

  // Oberstufen-Größen (Energie & Impuls)
  const m = Math.max(0.001, track.massKg || 0.1);
  let yMin = Infinity;
  for (let i = 0; i < n; i++) if (y[i] < yMin) yMin = y[i];
  if (!Number.isFinite(yMin)) yMin = 0;

  const ekin = new Float64Array(n);
  const epot = new Float64Array(n);
  const eges = new Float64Array(n);
  const pMag = new Float64Array(n);
  const px = new Float64Array(n);
  const py = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const vAbs = Number.isFinite(vx[i]) && Number.isFinite(vy[i]) ? Math.hypot(vx[i], vy[i]) : NaN;
    ekin[i] = Number.isFinite(vAbs) ? 0.5 * m * vAbs * vAbs : NaN;
    epot[i] = scaled ? m * G_EARTH * (y[i] - yMin) : NaN;
    eges[i] = Number.isFinite(ekin[i]) && Number.isFinite(epot[i]) ? ekin[i] + epot[i] : NaN;
    pMag[i] = Number.isFinite(vAbs) ? m * vAbs : NaN;
    px[i] = Number.isFinite(vx[i]) ? m * vx[i] : NaN;
    py[i] = Number.isFinite(vy[i]) ? m * vy[i] : NaN;
  }

  const col = (id: string, label: string, shortLabel: string, unit: string, values: Float64Array): SeriesColumn => ({
    id,
    label,
    shortLabel,
    unit,
    values,
  });

  const columns: Record<string, SeriesColumn> = {
    t: col('t', 'Zeit t', 't', 's', t),
    s: col('s', motionKind === 'vertical' ? 'Strecke s' : 'Weg s', 's', uLen, s),
    x: col('x', 'Ort x', 'x', uLen, x),
    y: col('y', 'Höhe y', 'y', uLen, y),
    v: col('v', 'Geschwindigkeit v', 'v', uVel, v),
    vx: col('vx', 'Geschwindigkeit vₓ', 'vₓ', uVel, vx),
    vy: col('vy', 'Geschwindigkeit vᵧ', 'vᵧ', uVel, vy),
    a: col('a', 'Beschleunigung a', 'a', uAcc, a),
    ax: col('ax', 'Beschleunigung aₓ', 'aₓ', uAcc, ax),
    ay: col('ay', 'Beschleunigung aᵧ', 'aᵧ', uAcc, ay),
    ekin: col('ekin', 'Bewegungsenergie E_kin', 'E_kin', 'J', ekin),
    epot: col('epot', 'Lageenergie E_pot', 'E_pot', 'J', epot),
    eges: col('eges', 'Gesamtenergie E_ges', 'E_ges', 'J', eges),
    p: col('p', 'Impuls p', 'p', 'kg·m/s', pMag),
    px: col('px', 'Impuls pₓ', 'pₓ', 'kg·m/s', px),
    py: col('py', 'Impuls pᵧ', 'pᵧ', 'kg·m/s', py),
  };

  return {
    trackId: track.id,
    trackName: track.name,
    color: track.color,
    frames,
    statuses,
    motionKind,
    columns,
  };
}
