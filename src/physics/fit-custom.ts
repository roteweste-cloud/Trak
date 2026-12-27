// Passt die Parameter einer eigenen Funktion an die Messpunkte an (Levenberg-Marquardt, mehrere Startwerte).

import { solveLinear } from '../core/math.ts';
import { PARAMETERS, type Formula } from './formula.ts';

export interface CustomFit {
  /** Werte für A bis D; nicht vorkommende sind 0 */
  p: number[];
  r2: number;
}

export function fitFormula(f: Formula, t: readonly number[], y: readonly number[]): CustomFit | null {
  const ids = f.uses.map((u) => PARAMETERS.indexOf(u));
  const n = t.length;
  const m = ids.length;
  if (n < Math.max(2, m)) return null;
  const mean = y.reduce((s, v) => s + v, 0) / n;
  const all = y.reduce((s, v) => s + (v - mean) ** 2, 0);
  const done = (p: number[], e: number): CustomFit => ({ p, r2: all > 0 ? 1 - e / all : 1 });
  const error = (p: readonly number[]): number => {
    let e = 0;
    for (let i = 0; i < n; i++) e += (y[i]! - f.at(t[i]!, p)) ** 2;
    return Number.isFinite(e) ? e : Infinity;
  };
  if (m === 0) return done([0, 0, 0, 0], error([0, 0, 0, 0]));

  const span = Math.max(1e-6, t[n - 1]! - t[0]!);
  const size = Math.max(...y.map(Math.abs), 1e-6);
  const spread = Math.sqrt(all / n) * Math.SQRT2 || size;

  const improve = (start: number[], steps: number): { p: number[]; e: number } => {
    let p = start;
    let e = error(p);
    if (e === Infinity) return { p, e };
    let damp = 1e-2;
    for (let it = 0; it < steps; it++) {
      const j: number[][] = ids.map((k) => {
        const h = 1e-5 * Math.max(1e-2, Math.abs(p[k]!));
        const up = [...p];
        const down = [...p];
        up[k]! += h;
        down[k]! -= h;
        return t.map((x) => (f.at(x, up) - f.at(x, down)) / (2 * h));
      });
      const a = ids.map((_, r) => ids.map((_, c) => j[r]!.reduce((s, v, i) => s + v * j[c]![i]!, 0)));
      const b = ids.map((_, r) => j[r]!.reduce((s, v, i) => s + v * (y[i]! - f.at(t[i]!, p)), 0));
      let better = false;
      for (let tries = 0; tries < 8 && !better; tries++) {
        const d = solveLinear(a.map((row, r) => row.map((v, c) => (r === c ? v * (1 + damp) + 1e-12 : v))), [...b]);
        if (!d || !d.every(Number.isFinite)) {
          damp *= 10;
          continue;
        }
        const q = [...p];
        ids.forEach((k, r) => (q[k]! += d[r]!));
        const e2 = error(q);
        if (e2 < e) {
          const small = e - e2 < 1e-12 * e;
          p = q;
          e = e2;
          damp = Math.max(1e-9, damp / 6);
          better = true;
          if (small) return { p, e };
        } else damp *= 6;
      }
      if (!better) break;
    }
    return { p, e };
  };

  // Startwerte: Größenordnung der Messwerte, Steigungen und mögliche Kreisfrequenzen
  const turns = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6].map((k) => (2 * Math.PI * k) / span);
  const levels = [spread, -spread, size / span, size / span ** 2, 1, 0];
  const rates = [...turns, 1 / span, -1 / span, 1, -3 / span];
  const phases = [0, Math.PI / 2, Math.PI, -Math.PI / 2, mean];
  const rest = [mean, 0, y[0]!];
  const starts: number[][] = [];
  for (const A of levels) for (const B of rates) for (const C of phases) for (const D of rest) starts.push([A, B, C, D]);
  // Erst grob vergleichen, dann nur die aussichtsreichsten genau anpassen
  const seen = new Set<string>();
  const rough = starts
    .map((s) => s.map((v, k) => (ids.includes(k) ? v : 0)))
    .filter((s) => {
      const key = s.join();
      return !seen.has(key) && !!seen.add(key);
    })
    .map((p) => ({ p, e: error(p) }))
    .sort((a, b) => a.e - b.e);
  const picks = [...rough.slice(0, 10), ...rough.filter((_, i) => i >= 10 && i % Math.ceil(rough.length / 14) === 0)];
  let best = { p: [0, 0, 0, 0], e: Infinity };
  for (const s of picks.map((q) => improve(q.p, 12)).sort((a, b) => a.e - b.e).slice(0, 3)) {
    const r = improve(s.p, 80);
    if (r.e < best.e) best = r;
  }
  if (!Number.isFinite(best.e)) return null;
  return done(tidy(f, best.p, error, best.e), best.e);
}

/** Bei Schwingungen gibt es gleichwertige Lösungen; gezeigt wird die mit A > 0, B > 0 und kleinem C. */
function tidy(f: Formula, p: number[], error: (p: readonly number[]) => number, e: number): number[] {
  if (!/sin|cos/.test(f.text)) return p;
  let best = p;
  const cost = (q: number[]): number => (q[0]! < 0 ? 100 : 0) + (q[1]! < 0 ? 50 : 0) + Math.abs(q[2]!);
  for (const a of [1, -1])
    for (const b of [1, -1])
      for (let k = -4; k <= 4; k++)
        for (const c of [1, -1]) {
          const q = [p[0]! * a, p[1]! * b, p[2]! * c + k * Math.PI, p[3]!];
          if (cost(q) < cost(best) - 1e-9 && error(q) <= e * (1 + 1e-6) + 1e-15) best = q;
        }
  return best;
}
