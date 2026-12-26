import { describe, expect, it } from 'vitest';
import type { Calibration, CameraShift, ClipFrames, Track } from '../../src/core/types';
import { buildCsv } from '../../src/export/csv';
import {
  buildDataSeries,
  computeSlopeReadout,
  defaultCalibration,
  estimateTrackAxisAngle,
  fitCurve,
  localPolyDerivatives,
  parseExpression,
} from '../../src/physics';

function makeDummyClip(timesSec: Float64Array, w = 640, h = 480): ClipFrames {
  return {
    count: timesSec.length,
    width: w,
    height: h,
    analysisW: 320,
    analysisH: 240,
    chromaW: 160,
    chromaH: 120,
    analysisScale: 2,
    timesSec,
    effectiveFps: 30,
    jpegs: [],
    yPlanes: [],
    cbPlanes: [],
    crPlanes: [],
  };
}

describe('Physik-Engine: Kalibrierung, Ableitungen, Fits & CSV', () => {
  it('berechnet nicht-äquidistante Ableitungen exakt auf freiem Fall (g = 9,81 m/s²)', () => {
    const n = 25;
    const t = new Float64Array(n);
    const s = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      // Leicht unregelmäßige Zeitabstände (VFR)
      t[i] = i * 0.033 + (i % 2 === 1 ? 0.004 : 0);
      s[i] = 0.5 * 9.81 * t[i] * t[i];
    }
    const { d1, d2 } = localPolyDerivatives(t, s, 0.09, 5);
    expect(d1[12]).toBeCloseTo(9.81 * t[12], 2);
    expect(d2[12]).toBeCloseTo(9.81, 2);
  });

  it('rechnet Handwackeln heraus und erkennt schiefe Ebene + Parabel-Fit korrekt', () => {
    const n = 30;
    const times = Float64Array.from({ length: n }, (_, i) => i / 30);
    const clip = makeDummyClip(times, 640, 480);
    const pxPerM = 200;
    const alpha = (15 * Math.PI) / 180;
    const aTrue = 2.4;

    // Simuliertes starkes Handwackeln
    const dx = Float32Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) * 9);
    const dy = Float32Array.from({ length: n }, (_, i) => Math.cos(i * 0.5) * 7);
    const shift: CameraShift = { dx, dy, maxPanFraction: 0.02, panWarning: false };

    const track: Track = {
      id: 't1',
      name: 'Wagen',
      color: '#ff6b1a',
      massKg: 0.5,
      sizePx: { x: 40, y: 24 },
      points: Array.from({ length: n }, (_, i) => {
        const sPx = 0.5 * aTrue * times[i] * times[i] * pxPerM;
        return {
          x: 80 + sPx * Math.cos(alpha) + dx[i],
          y: 120 + sPx * Math.sin(alpha) + dy[i],
          status: 'ok' as const,
          confidence: 0.95,
        };
      }),
    };

    const estAngle = estimateTrackAxisAngle(track, shift);
    expect(estAngle).not.toBeNull();
    expect(estAngle!).toBeCloseTo(-alpha, 2);

    const cal: Calibration = {
      ...defaultCalibration(640, 480),
      p1: { x: 100, y: 400 },
      p2: { x: 100 + pxPerM, y: 400 },
      lengthM: 1,
      origin: { x: 80, y: 120 },
      angleRad: estAngle!,
      isSet: true,
      customOrigin: true,
    };

    const series = buildDataSeries(track, clip, cal, shift, 'normal');
    expect(series.motionKind).toBe('horizontal');

    const fit = fitCurve({ model: 'quad', xCol: series.columns.t, yCol: series.columns.s });
    expect(fit.ok).toBe(true);
    if (fit.ok) {
      expect(2 * fit.values[0]).toBeCloseTo(aTrue, 2);
      expect(fit.r2).toBeGreaterThan(0.9999);
      expect(fit.physicsHint.join(' ')).toContain('Beschleunigung');
    }

    // Steigungsdreieck-Prüfung auf t-v
    const slope = computeSlopeReadout(
      { x1: 0.2, y1: aTrue * 0.2, x2: 0.8, y2: aTrue * 0.8 },
      series.columns.t,
      series.columns.v,
    );
    expect(slope.symbol).toBe('ā');
    expect(slope.slope).toBeCloseTo(aTrue, 2);

    // Deutsches CSV-Format prüfen
    const csv = buildCsv([series], false);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('t [s];s [m];x [m];y [m];v [m/s];a [m/s²]');
    expect(csv).toContain(',');
  });

  it('parst sichere Oberstufen-Formeln mit Dezimalkomma und fittet Sinus', () => {
    const parsed = parseExpression('0,5*a*t^2 + 2t');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.eval({ a: 10, t: 3 })).toBeCloseTo(51, 6);
    }

    const n = 40;
    const t = Float64Array.from({ length: n }, (_, i) => i * 0.05);
    const y = Float64Array.from({ length: n }, (_, i) => 0.4 * Math.sin(4.2 * t[i] + 0.3) + 0.1);
    const fit = fitCurve({
      model: 'sine',
      xCol: { id: 't', label: 'Zeit t', shortLabel: 't', unit: 's', values: t },
      yCol: { id: 's', label: 'Weg s', shortLabel: 's', unit: 'm', values: y },
    });
    expect(fit.ok).toBe(true);
    if (fit.ok) {
      expect(Math.abs(fit.values[0])).toBeCloseTo(0.4, 2);
      expect(Math.abs(fit.values[1])).toBeCloseTo(4.2, 1);
      expect(fit.r2).toBeGreaterThan(0.99);
    }
  });
});
