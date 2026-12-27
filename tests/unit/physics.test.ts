import { describe, expect, it } from 'vitest';
import { fitPolynomial } from '../../src/physics/fit.ts';
import { analyseMotion, rawVelocity, sample, type Spot } from '../../src/physics/motion.ts';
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
