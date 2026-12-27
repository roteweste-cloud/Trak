import { describe, expect, it } from 'vitest';
import { fitPolynomial } from '../../src/physics/fit.ts';
import { analyseMotion, rawVelocity, sample, type Spot } from '../../src/physics/motion.ts';
import { energiesAt } from '../../src/physics/energy.ts';
import { fitFormula } from '../../src/physics/fit-custom.ts';
import { parseFormula, writeOut, type Formula } from '../../src/physics/formula.ts';
import { rng } from '../scenes/scenes.ts';

const PX = 160; // Bildpunkte je Meter
const G = 9.81;

function film(fps: number, seconds: number, noise: number, at: (t: number) => [number, number], seed = 1): Spot[] {
  const r = rng(seed);
  const gauss = (): number => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
  return Array.from({ length: Math.round(fps * seconds) }, (_, i) => {
    const t = 0.0137 + i / fps;
    const [x, y] = at(t);
    return { t, x: 200 + x * PX + noise * gauss(), y: 40 - y * PX + noise * gauss(), q: 0.9 };
  });
}

for (const fps of [30, 120])
  describe(`${fps} Bilder/s`, () => {
    it('freier Fall aus der Ruhe mit Aufprall', () => {
      const t0 = 0.4;
      const hit = t0 + Math.sqrt((2 * 1.2) / G);
      const v = Math.sqrt(2 * G * 1.2);
      for (let seed = 1; seed <= 12; seed++) {
        const p = film(fps, 1.15, 0.15, (t) => {
          if (t < t0) return [0, 0];
          if (t < hit) return [0, -0.5 * G * (t - t0) ** 2];
          const u = t - hit;
          return [0, -1.2 + 0.6 * v * u - 0.5 * G * u * u];
        }, seed);
        const m = analyseMotion(p, { scale: 1 / PX })!;
        expect(m.kind).toBe('gerade');
        expect(Math.abs(m.start - t0)).toBeLessThan(0.02);
        expect(m.phases.length).toBe(2);
        expect(Math.abs(m.phases[0]!.to + m.start - hit)).toBeLessThan(0.006);
        const s = m.channels[0]!;
        const inside = m.t.map((t, i) => [t, s.raw[i]!] as const).filter(([t]) => t < m.phases[0]!.to);
        const fit = fitPolynomial(inside.map((q) => q[0]), inside.map((q) => q[1]), 2)!;
        expect(Math.abs(2 * fit.c[2]! / G - 1)).toBeLessThan(0.02);
        // Beschleunigung der glatten Kurve mitten im Fall
        expect(Math.abs(s.at(0.25, 2)! / G - 1)).toBeLessThan(0.05);
        expect(Math.abs(s.at(0.3, 1)! / (G * (m.start + 0.3 - t0)) - 1)).toBeLessThan(0.03);
      }
    });

    it('Wagen auf der schiefen Ebene', () => {
      const a = 0.7;
      const u = Math.PI / 15;
      const p = film(fps, 2.2, 0.15, (t) => {
        const s = t < 0.3 ? 0 : 0.5 * a * (t - 0.3) ** 2;
        return [s * Math.cos(u), -s * Math.sin(u)];
      });
      const m = analyseMotion(p, { scale: 1 / PX })!;
      expect(m.kind).toBe('gerade');
      expect(m.phases.length).toBe(1);
      const fit = fitPolynomial(m.t, m.channels[0]!.raw, 2)!;
      expect(Math.abs(2 * fit.c[2]! / a - 1)).toBeLessThan(0.03);
      const v = sample(m, m.channels[0]!, 1).flat();
      const line = fitPolynomial(v.map((q) => q.t), v.map((q) => q.v), 1)!;
      expect(Math.abs(line.c[1]! / a - 1)).toBeLessThan(0.03);
    });

    it('schiefer Wurf, vorher von der Hand geführt', () => {
      const p = film(fps, 1.1, 0.15, (t) => {
        const u = t - 0.2;
        if (u < 0) return [2 * u + 6 * u * u, 2.6 * u + 9 * u * u];
        return [2 * u, 2.6 * u - 0.5 * G * u * u];
      });
      const m = analyseMotion(p, { scale: 1 / PX })!;
      expect(m.kind).toBe('wurf');
      expect(Math.abs(m.start - 0.2)).toBeLessThan(0.07);
      const [x, y] = m.channels;
      expect(Math.abs(x!.at(0.4, 1)! / 2 - 1)).toBeLessThan(0.03);
      expect(Math.abs(y!.at(0.4, 2)! / -G - 1)).toBeLessThan(0.06);
    });

    it('Pendel', () => {
      const L = 0.9;
      const w = Math.sqrt(G / L);
      const p = film(fps, 2.9, 0.15, (t) => {
        const a = 0.35 * Math.cos(w * t);
        return [L * Math.sin(a), -L * Math.cos(a)];
      });
      const m = analyseMotion(p, { scale: 1 / PX })!;
      expect(m.kind).toBe('bogen');
      expect(Math.abs(m.circle!.r / PX / L - 1)).toBeLessThan(0.03);
      expect(m.phases.length).toBe(1);
      expect(Math.max(...m.channels[0]!.raw)).toBeCloseTo(0.35 * L, 1);
      const raw = rawVelocity(m, m.channels[0]!);
      expect(raw.length).toBeGreaterThan(20);
    });

    it('Wagen stößt gegen einen anderen und bleibt stehen', () => {
      const p = film(fps, 1.6, 0.12, (t) => [t < 0.8 ? 0.9 * t : 0.72, 0]);
      const m = analyseMotion(p, { scale: 1 / PX })!;
      expect(m.kind).toBe('gerade');
      expect(m.channels[0]!.at(0.4, 1)!).toBeCloseTo(0.9, 1);
    });
  });

describe('Energie', () => {
  for (const fps of [30, 120]) {
    it(`E_ges bleibt bei Fall und Pendel gleich (${fps}/s)`, () => {
      const L = 0.9;
      const w = Math.sqrt(G / L);
      // Pendel mit großer Auslenkung, exakt gerechnet
      const path: [number, number][] = [];
      let a = 0.6;
      let da = 0;
      const h = 1e-4;
      for (let t = 0; t < 2.9; t += h) {
        path.push([L * Math.sin(a), -L * Math.cos(a)]);
        da -= w * w * Math.sin(a) * h;
        a += da * h;
      }
      const swing = film(fps, 2.8, 0.15, (t) => path[Math.round(t / h)]!);
      const drop = film(fps, 0.5, 0.15, (t) => [0, -0.5 * G * t * t]);
      const upthrow = film(fps, 0.9, 0.15, (t) => [2 * t, 4 * t - 0.5 * G * t * t]);
      for (const p of [swing, drop, upthrow]) {
        const m = analyseMotion(p, { scale: 1 / PX })!;
        // Nullhöhe: tiefster Punkt
        const ys = Array.from({ length: 200 }, (_, i) => m.place((m.to * i) / 199)!.y);
        const zero = Math.min(...ys);
        const e = Array.from({ length: 41 }, (_, i) => energiesAt(m, m.to * (0.04 + (0.92 * i) / 40), 0.2, zero)!);
        const total = e.reduce((s, q) => s + q.sum, 0) / e.length;
        for (const q of e) expect(Math.abs(q.sum / total - 1)).toBeLessThan(0.05);
      }
    });
  }
});

describe('Eigene Funktion', () => {
  const f = (s: string): Formula => {
    const r = parseFormula(s);
    if (typeof r === 'string') throw new Error(r);
    return r;
  };
  it('liest Formeln wie im Heft', () => {
    expect(f('2 + 3 · 4^2').at(0, [])).toBe(50);
    expect(f('-t^2').at(3, [])).toBe(-9);
    expect(f('A t² + B t + C').at(2, [1.5, -1, 0.5])).toBe(4.5);
    expect(f('0,5·A·t^2').at(2, [9.81])).toBeCloseTo(19.62);
    expect(f('A sin(2π t / B)').at(0.25, [2, 1])).toBeCloseTo(2);
    expect(f('2(t+1').at(1, [])).toBe(4);
    expect(f('A·exp(-B·t)').uses).toEqual(['A', 'B']);
  });
  it('schreibt Malpunkte aus', () => {
    expect(writeOut('Acos(Bt)+C')).toBe('A·cos(B·t) + C');
    expect(writeOut('0,5At²-2t')).toBe('0,5·A·t² − 2·t');
    expect(writeOut('A·exp(-Bt)')).toBe('A·exp(−B·t)');
    for (const s of ['Acos(Bt)+C', '0,5At²-2t', 'A·exp(-Bt)']) expect(f(writeOut(s)).at(0.7, [1.2, 2, 0.3])).toBeCloseTo(f(s).at(0.7, [1.2, 2, 0.3]));
  });
  it('sagt, was nicht stimmt', () => {
    for (const s of ['', '2 +', 't)', '* t', 'x + 1', 'sin()']) expect(typeof parseFormula(s)).toBe('string');
  });
  it('findet bekannte Parameter auf 1 %', () => {
    const cases: [string, number[]][] = [
      ['A·t^2 + B·t + C', [4.905, 0.4, 0.1]],
      ['A·sin(B·t + C)', [0.31, 3.3, 0.8]],
      ['A·sin(B·t + C) + D', [0.2, 9.5, 1.2, 0.5]],
      ['A·cos(B·t)', [0.4, 5.1]],
      ['A·exp(-B·t)', [1.4, 1.9]],
      ['A·t + B', [1.7, -0.3]],
      ['A·exp(-B·t)·cos(C·t)', [0.5, 0.3, 6.1]],
    ];
    const r = rng(5);
    for (const [s, p] of cases) {
      const g = f(s);
      const t = Array.from({ length: 70 }, (_, i) => i * 0.028);
      const y = t.map((x) => g.at(x, p) + 0.001 * (r() - 0.5));
      const t0 = performance.now();
      const got = fitFormula(g, t, y)!;
      expect(performance.now() - t0).toBeLessThan(400);
      p.forEach((v, k) => expect(Math.abs(got.p[k]! - v), `${s}: ${got.p.map((q) => q.toFixed(3))}`).toBeLessThan(0.01 * Math.max(Math.abs(v), 0.1) + 0.001));
    }
  });
});
