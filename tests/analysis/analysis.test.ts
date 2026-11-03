import { describe, expect, it } from 'vitest';
import {
  buildSeries,
  compileExpression,
  defaultCalibration,
  fit,
  localPolynomial,
  parseExpression,
  parseNumber,
  pixelToWorld,
  toCsv,
  worldToPixel,
  areaUnder,
  slopeAt,
} from '../../src/analysis';
import type { Calibration, TimeBase, Track, VideoMeta } from '../../src/core/types';

function evalExpr(src: string, vars: Record<string, number> = {}): number {
  const p = parseExpression(src);
  if (!p.ok) throw new Error(p.error);
  const names = Object.keys(vars);
  return compileExpression(p.ast, names)(names.map((n) => vars[n]));
}

// Reproduzierbares Rauschen
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
}

describe('Formelparser', () => {
  it('rechnet mit Dezimalkomma und Vorrang', () => {
    expect(evalExpr('2+3*4')).toBe(14);
    expect(evalExpr('0,5*4')).toBe(2);
    expect(evalExpr('-2^2')).toBe(-4);
    expect(evalExpr('2^3^2')).toBe(512);
    expect(evalExpr('(1+2)*(3+4)')).toBe(21);
  });
  it('erlaubt ausgelassenes Mal', () => {
    expect(evalExpr('2t', { t: 3 })).toBe(6);
    expect(evalExpr('3(t+1)', { t: 1 })).toBe(6);
    expect(evalExpr('0,5 a t^2', { a: 2, t: 3 })).toBeCloseTo(9);
  });
  it('kennt Funktionen und Konstanten', () => {
    expect(evalExpr('sin(pi/2)')).toBeCloseTo(1);
    expect(evalExpr('max(2;7)')).toBe(7);
    expect(evalExpr('sqrt(16)')).toBe(4);
    expect(evalExpr('t^-2', { t: 2 })).toBeCloseTo(0.25);
    expect(evalExpr('1e-3')).toBeCloseTo(0.001);
  });
  it('meldet Fehler auf Deutsch', () => {
    const r = parseExpression('2*(3+');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(5);
    expect(parseExpression('sin').ok).toBe(false);
    expect(parseExpression('').ok).toBe(false);
    expect(parseExpression('3 $ 4').ok).toBe(false);
  });
  it('liest Zahlen', () => {
    expect(parseNumber('1,25')).toBe(1.25);
    expect(parseNumber(' -3.5 ')).toBe(-3.5);
    expect(parseNumber('abc')).toBeNaN();
  });
});

describe('Koordinaten', () => {
  it('Pixel ↔ Welt ist umkehrbar', () => {
    const cal: Calibration = {
      ...defaultCalibration(1000, 600),
      p1: { x: 100, y: 500 },
      p2: { x: 500, y: 500 },
      lengthM: 2,
      angleRad: 0.3,
      flipY: true,
    };
    for (const p of [{ x: 10, y: 20 }, { x: 800, y: 123 }, { x: 500, y: 500 }]) {
      const back = worldToPixel(pixelToWorld(p, cal), cal);
      expect(back.x).toBeCloseTo(p.x, 8);
      expect(back.y).toBeCloseTo(p.y, 8);
    }
  });
  it('Maßstab: 400 px = 2 m → 0,005 m/px', () => {
    const cal: Calibration = { ...defaultCalibration(1000, 600), p1: { x: 100, y: 500 }, p2: { x: 500, y: 500 }, lengthM: 2 };
    const w = pixelToWorld({ x: cal.origin.x + 200, y: cal.origin.y }, cal);
    expect(w.x).toBeCloseTo(1, 10);
    expect(w.y).toBeCloseTo(0, 10);
  });
});

describe('Lokale Regression', () => {
  it('liefert v und a einer Parabel exakt, auch bei ungleichen Zeiten', () => {
    const t: number[] = [];
    const y: number[] = [];
    let tt = 0;
    const r = rng(3);
    for (let i = 0; i < 80; i++) {
      tt += 0.008 + 0.001 * r();
      t.push(tt);
      y.push(1 + 2 * tt + 0.5 * -9.81 * tt * tt);
    }
    const d = localPolynomial(t, y, 0.1);
    for (let i = 10; i < 70; i++) {
      expect(d.d1[i]).toBeCloseTo(2 - 9.81 * t[i], 6);
      expect(d.d2[i]).toBeCloseTo(-9.81, 5);
    }
  });
  it('überbrückt keine Lücken', () => {
    const t = [0, 0.01, 0.02, 0.03, 1.0, 1.01, 1.02, 1.03];
    const y = t.map((v) => v);
    const d = localPolynomial(t, y, 0.5);
    expect(d.d1[2]).toBeCloseTo(1, 6);
    expect(d.d1[5]).toBeCloseTo(1, 6);
  });
  it('Rauschen: Beschleunigung bei 240 Hz bleibt brauchbar', () => {
    const r = rng(11);
    const t: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < 240; i++) {
      const tt = i / 240;
      t.push(tt);
      y.push(0.5 * 9.81 * tt * tt + 0.0005 * gauss(r)); // 0,5 mm Rauschen
    }
    const d = localPolynomial(t, y, 0.12);
    let worst = 0;
    for (let i = 20; i < 220; i++) worst = Math.max(worst, Math.abs(d.d2[i] - 9.81));
    expect(worst).toBeLessThan(1.5);
  });
});

describe('Anpassung', () => {
  it('Gerade und Ursprungsgerade', () => {
    const x = Array.from({ length: 30 }, (_, i) => i * 0.1);
    const y = x.map((v) => 3 * v + 1);
    const l = fit({ model: 'line', x, y });
    expect(l.ok && l.values[0]).toBeCloseTo(3, 8);
    expect(l.ok && l.values[1]).toBeCloseTo(1, 8);
    const p = fit({ model: 'prop', x, y: x.map((v) => 2.5 * v) });
    expect(p.ok && p.values[0]).toBeCloseTo(2.5, 8);
  });
  it('Freier Fall: g auf 1 % genau, Fehlerbalken plausibel (Monte Carlo)', () => {
    const r = rng(5);
    const gs: number[] = [];
    let errMean = 0;
    for (let run = 0; run < 200; run++) {
      const x: number[] = [];
      const y: number[] = [];
      for (let i = 0; i < 60; i++) {
        const t = i / 120;
        x.push(t);
        y.push(1.5 - 0.5 * 9.81 * t * t + 0.002 * gauss(r));
      }
      const res = fit({ model: 'quad', x, y });
      if (!res.ok) throw new Error(res.error);
      gs.push(-2 * res.values[0]);
      errMean += 2 * res.errors[0];
    }
    const mean = gs.reduce((a, b) => a + b, 0) / gs.length;
    const sd = Math.sqrt(gs.reduce((a, b) => a + (b - mean) ** 2, 0) / (gs.length - 1));
    expect(Math.abs(mean - 9.81) / 9.81).toBeLessThan(0.01);
    expect(errMean / 200 / sd).toBeGreaterThan(0.8);
    expect(errMean / 200 / sd).toBeLessThan(1.25);
  });
  it('Exponentiell, Abklingen, Potenz', () => {
    const x = Array.from({ length: 40 }, (_, i) => 0.1 + i * 0.1);
    const e = fit({ model: 'exp', x, y: x.map((v) => 2 * Math.exp(0.7 * v)) });
    expect(e.ok && e.values[0]).toBeCloseTo(2, 5);
    expect(e.ok && e.values[1]).toBeCloseTo(0.7, 5);
    const d = fit({ model: 'decay', x, y: x.map((v) => 5 * Math.exp(-v / 1.5) + 0.5) });
    expect(d.ok && d.values[1]).toBeCloseTo(1.5, 4);
    const pw = fit({ model: 'power', x, y: x.map((v) => 3 * v ** 1.5) });
    expect(pw.ok && pw.values[1]).toBeCloseTo(1.5, 5);
  });
  it('Sinus und gedämpfter Sinus finden die Frequenz selbst', () => {
    const x = Array.from({ length: 200 }, (_, i) => i * 0.02);
    const w = 2 * Math.PI * 1.3;
    const s = fit({ model: 'sine', x, y: x.map((v) => 0.8 * Math.sin(w * v + 0.4) + 0.1) });
    expect(s.ok && s.values[1]).toBeCloseTo(w, 3);
    expect(s.ok && s.values[0]).toBeCloseTo(0.8, 3);
    const ds = fit({ model: 'dsine', x, y: x.map((v) => 0.8 * Math.exp(-0.4 * v) * Math.sin(w * v + 0.4)) });
    expect(ds.ok && ds.values[1]).toBeCloseTo(0.4, 2);
    expect(ds.ok && ds.r2).toBeGreaterThan(0.999);
  });
  it('Eigene Formel', () => {
    const x = Array.from({ length: 30 }, (_, i) => i * 0.2);
    const res = fit({ model: 'custom', x, y: x.map((v) => 0.5 * 4 * v * v + 2), formula: '0,5*a*x^2 + c' });
    expect(res.ok && res.values[0]).toBeCloseTo(4, 4);
    expect(res.ok && res.values[1]).toBeCloseTo(2, 4);
  });
  it('Bereich begrenzt die Daten, zu wenige Punkte melden Fehler', () => {
    const x = [0, 1, 2, 3, 4, 5];
    const y = [0, 1, 4, 9, 16, 25];
    const r = fit({ model: 'quad', x, y, range: { x0: 0, x1: 1.5 } });
    expect(r.ok).toBe(false);
  });
});

describe('Serie und Export', () => {
  const n = 60;
  const ts = new Float64Array(n).map((_, i) => i / 120);
  const meta = {
    name: 't',
    width: 1000,
    height: 600,
    frameCount: n,
    timestamps: ts,
    nominalFps: 120,
    isVariableFrameRate: false,
    durationSec: ts[n - 1],
    timestampSource: 'synthetic',
    origin: 'demo',
  } as VideoMeta;
  const tb: TimeBase = { timeScale: 1, zeroFrame: 0, startFrame: 0, endFrame: n - 1 };
  const cal: Calibration = { ...defaultCalibration(1000, 600), p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, lengthM: 1, origin: { x: 0, y: 600 } };

  it('Wurf: v, a, Energie stimmen', () => {
    const track: Track = {
      id: 'a',
      name: 'Ball',
      color: '#f00',
      kind: 'ball',
      massKg: 0.2,
      size: null,
      points: Array.from(ts).map((t) => {
        const xm = 3 * t;
        const ym = 1 + 4 * t - 0.5 * 9.81 * t * t;
        return { x: xm * 100, y: 600 - ym * 100, status: 'ok' as const, confidence: 1 };
      }),
    };
    const s = buildSeries(track, meta, tb, cal, { smoothingSec: 0.06, onlyConfident: false });
    const i = 30;
    const t = ts[i];
    expect(s.columns.vx.values[i]).toBeCloseTo(3, 4);
    expect(s.columns.vy.values[i]).toBeCloseTo(4 - 9.81 * t, 4);
    expect(s.columns.a.values[i]).toBeCloseTo(9.81, 3);
    const eges = s.columns.eges.values;
    expect(Math.abs(eges[40] - eges[15])).toBeLessThan(0.002);
    expect(s.columns.x.unit).toBe('m');
  });
  it('zeitlupe: timeScale rechnet Echtzeit', () => {
    const slow: TimeBase = { ...tb, timeScale: 4 };
    const track: Track = {
      id: 'a', name: 'x', color: '#000', kind: 'point', massKg: 1, size: null,
      points: Array.from(ts).map((t) => ({ x: t * 100, y: 0, status: 'ok' as const, confidence: 1 })),
    };
    const s = buildSeries(track, meta, slow, cal, { smoothingSec: 0.06, onlyConfident: false });
    expect(s.columns.t.values[n - 1]).toBeCloseTo(ts[n - 1] / 4, 10);
  });
  it('CSV: Semikolon, Dezimalkomma, BOM, Lücken leer', () => {
    const track: Track = {
      id: 'a', name: 'Ball', color: '#000', kind: 'ball', massKg: 1, size: null,
      points: Array.from(ts).map((t, i) => (i === 5 ? null : { x: t * 100, y: 0, status: 'ok' as const, confidence: 1 })),
    };
    const s = buildSeries(track, meta, tb, cal, { smoothingSec: 0.06, onlyConfident: false });
    const csv = toCsv([s], ['t', 'x']);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv).toContain('Bild;t in s;x in m');
    expect(csv).toMatch(/\n6;0,05;0,05/);
    expect(csv).not.toContain('\n5;');
  });
  it('Fläche und Tangente', () => {
    const x = Array.from({ length: 101 }, (_, i) => i / 100);
    expect(areaUnder(x, x.map((v) => 2 * v), 0, 1)).toBeCloseTo(1, 8);
    expect(areaUnder(x, x.map((v) => 2 * v), 0.25, 0.75)).toBeCloseTo(0.5, 8);
    const s = slopeAt(x, x.map((v) => 3 * v + 1), 0.5, 0.1);
    expect(s?.slope).toBeCloseTo(3, 8);
    expect(s?.y).toBeCloseTo(2.5, 8);
  });
});
