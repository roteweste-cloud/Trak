/**
 * Kurven-Anpassungen (Klasse 10: Gerade, Parabel, Konstant; Oberstufe: Prop, Sinus,
 * gedämpfter Sinus, Exp, Potenz, Eigene Formel) + Steigungsdreieck + Klartext-Physik.
 */
import type { FitError, FitModelId, FitResult, SeriesColumn, SlopeTriangle } from '../core/types';
import { parseExpression } from './expression';
import { formatSmart } from './format';

export interface FitModelMeta {
  id: FitModelId;
  label: string;
  formulaHint: string;
  oberstufeOnly: boolean;
}

export const FIT_MODELS: Record<FitModelId, FitModelMeta> = {
  line: { id: 'line', label: 'Gerade', formulaHint: 'y = m·x + c', oberstufeOnly: false },
  quad: { id: 'quad', label: 'Parabel', formulaHint: 'y = c₂·x² + c₁·x + c₀', oberstufeOnly: false },
  const: { id: 'const', label: 'Konstant', formulaHint: 'y = c', oberstufeOnly: false },
  prop: { id: 'prop', label: 'Ursprungsgerade', formulaHint: 'y = m·x', oberstufeOnly: true },
  sine: { id: 'sine', label: 'Sinus', formulaHint: 'y = A·sin(ω·x + φ) + d', oberstufeOnly: true },
  dsine: { id: 'dsine', label: 'Ged. Schwingung', formulaHint: 'y = A·e^(−δx)·sin(ωx+φ)+d', oberstufeOnly: true },
  exp: { id: 'exp', label: 'Exponential', formulaHint: 'y = a·e^(b·x)', oberstufeOnly: true },
  power: { id: 'power', label: 'Potenz', formulaHint: 'y = a·x^b', oberstufeOnly: true },
  custom: { id: 'custom', label: 'Eigene Formel', formulaHint: 'frei', oberstufeOnly: true },
};

/** Löst lineares System A * x = b (kleine Dimension <= 8) mit Pivotisierung. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    }
    if (Math.abs(m[piv][col]) < 1e-13) return null;
    if (piv !== col) {
      const tmp = m[col];
      m[col] = m[piv];
      m[piv] = tmp;
    }
    const diag = m[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / diag;
      for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
    }
  }
  const out = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = m[r][n];
    for (let c = r + 1; c < n; c++) sum -= m[r][c] * out[c];
    out[r] = sum / m[r][r];
  }
  return out;
}

/** Invertiert eine kleine positiv-definite Matrix (für Parameter-Standardfehler). */
function invertDiag(A: number[][]): number[] {
  const n = A.length;
  const out = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) {
    const e = new Array<number>(n).fill(0);
    e[k] = 1;
    const col = solveLinear(A, e);
    out[k] = col ? Math.max(0, col[k]) : 0;
  }
  return out;
}

/** Lineare Regression für beliebige Basisfunktionen phi_k(x). */
function linearLeastSquares(
  xs: number[],
  ys: number[],
  basis: ((x: number) => number)[],
): { vals: number[]; errs: number[]; r2: number; rmse: number } | null {
  const p = basis.length;
  const n = xs.length;
  if (n <= p) return null;
  const ata = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const atb = new Array<number>(p).fill(0);
  const row = new Array<number>(p);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < p; j++) row[j] = basis[j](xs[i]);
    for (let j = 0; j < p; j++) {
      atb[j] += row[j] * ys[i];
      for (let k = 0; k < p; k++) ata[j][k] += row[j] * row[k];
    }
  }

  const vals = solveLinear(ata, atb);
  if (!vals) return null;

  let yMean = 0;
  for (let i = 0; i < n; i++) yMean += ys[i];
  yMean /= n;
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    let pred = 0;
    for (let j = 0; j < p; j++) pred += vals[j] * basis[j](xs[i]);
    const e = ys[i] - pred;
    ssRes += e * e;
    const d = ys[i] - yMean;
    ssTot += d * d;
  }
  const rmse = Math.sqrt(ssRes / n);
  const r2 = ssTot > 1e-14 ? Math.max(0, 1 - ssRes / ssTot) : 1;
  const dof = Math.max(1, n - p);
  const s2 = ssRes / dof;
  const invD = invertDiag(ata);
  const errs = invD.map((d) => Math.sqrt(s2 * d));
  return { vals, errs, r2, rmse };
}

/** Levenberg-Marquardt für nichtlineare Oberstufen-Fits (Sinus, Exp, Potenz, Eigene Formel). */
function levenbergMarquardt(
  xs: number[],
  ys: number[],
  evalFn: (x: number, p: number[]) => number,
  init: number[],
): { vals: number[]; errs: number[]; r2: number; rmse: number } | null {
  const n = xs.length;
  const m = init.length;
  if (n <= m) return null;
  let p = init.slice();
  let lambda = 1e-2;

  const cost = (params: number[]): number => {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const r = ys[i] - evalFn(xs[i], params);
      if (!Number.isFinite(r)) return Infinity;
      s += r * r;
    }
    return s;
  };

  let bestCost = cost(p);
  if (!Number.isFinite(bestCost)) return null;

  for (let iter = 0; iter < 60; iter++) {
    const jtj = Array.from({ length: m }, () => new Array<number>(m).fill(0));
    const jtr = new Array<number>(m).fill(0);
    const jac = new Array<number>(m);

    for (let i = 0; i < n; i++) {
      const f0 = evalFn(xs[i], p);
      const r = ys[i] - f0;
      for (let j = 0; j < m; j++) {
        const eps = Math.max(1e-6, Math.abs(p[j]) * 1e-5);
        const p2 = p.slice();
        p2[j] += eps;
        const df = (evalFn(xs[i], p2) - f0) / eps;
        jac[j] = Number.isFinite(df) ? df : 0;
      }
      for (let j = 0; j < m; j++) {
        jtr[j] += jac[j] * r;
        for (let k = 0; k < m; k++) jtj[j][k] += jac[j] * jac[k];
      }
    }

    const damped = jtj.map((row, i) =>
      row.map((v, j) => (i === j ? v + lambda * Math.max(1, v) : v)),
    );
    const step = solveLinear(damped, jtr);
    if (!step) {
      lambda *= 10;
      continue;
    }
    const next = p.map((v, i) => v + step[i]);
    const nextCost = cost(next);
    if (nextCost < bestCost) {
      const imp = (bestCost - nextCost) / Math.max(1e-12, bestCost);
      p = next;
      bestCost = nextCost;
      lambda = Math.max(1e-6, lambda * 0.35);
      if (imp < 1e-8) break;
    } else {
      lambda = Math.min(1e6, lambda * 4);
    }
  }

  let yMean = 0;
  for (let i = 0; i < n; i++) yMean += ys[i];
  yMean /= n;
  let ssTot = 0;
  for (let i = 0; i < n; i++) ssTot += (ys[i] - yMean) ** 2;

  const rmse = Math.sqrt(bestCost / n);
  const r2 = ssTot > 1e-14 ? Math.max(0, 1 - bestCost / ssTot) : 1;

  // Finale Jacobi-Matrix für Standardfehler
  const jtj = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const jac = new Array<number>(m);
  for (let i = 0; i < n; i++) {
    const f0 = evalFn(xs[i], p);
    for (let j = 0; j < m; j++) {
      const eps = Math.max(1e-6, Math.abs(p[j]) * 1e-5);
      const p2 = p.slice();
      p2[j] += eps;
      const df = (evalFn(xs[i], p2) - f0) / eps;
      jac[j] = Number.isFinite(df) ? df : 0;
    }
    for (let j = 0; j < m; j++) {
      for (let k = 0; k < m; k++) jtj[j][k] += jac[j] * jac[k];
    }
  }
  const s2 = bestCost / Math.max(1, n - m);
  const errs = invertDiag(jtj).map((d) => Math.sqrt(s2 * d));
  return { vals: p, errs, r2, rmse };
}

function signJoin(a: string, b: number, suffix: string): string {
  const absStr = formatSmart(Math.abs(b), 3);
  return b >= 0 ? `${a} + ${absStr}${suffix}` : `${a} − ${absStr}${suffix}`;
}

/** Schülerfreundliche physikalische Klartext-Interpretation für Klasse 10 & Oberstufe. */
function buildPhysicsHint(
  model: FitModelId,
  vals: number[],
  xCol: SeriesColumn,
  yCol: SeriesColumn,
): string[] {
  const hints: string[] = [];
  const xId = xCol.id;
  const yId = yCol.id;
  const lenUnit = yCol.unit === 'm' ? 'm' : yCol.unit;

  if (xId === 't' && (yId === 's' || yId === 'x' || yId === 'y')) {
    if (model === 'line' || model === 'prop') {
      const v = vals[0];
      hints.push(`Gleichförmige Bewegung: Geschwindigkeit v = ${formatSmart(v, 3)} ${lenUnit}/s`);
    } else if (model === 'quad') {
      const a = 2 * vals[0];
      const v0 = vals[1];
      hints.push(`Gleichmäßig beschleunigt: Beschleunigung a = 2·c₂ = ${formatSmart(a, 3)} ${lenUnit}/s²`);
      hints.push(`Anfangsgeschwindigkeit v₀ = ${formatSmart(v0, 3)} ${lenUnit}/s`);
    } else if (model === 'sine' || model === 'dsine') {
      const omega = Math.abs(vals[model === 'sine' ? 1 : 2]);
      if (omega > 1e-6) {
        const T = (2 * Math.PI) / omega;
        const f = 1 / T;
        hints.push(`Schwingungsdauer T = ${formatSmart(T, 3)} s (Frequenz f = ${formatSmart(f, 3)} Hz)`);
      }
    }
  } else if (xId === 't' && (yId === 'v' || yId === 'vx' || yId === 'vy')) {
    if (model === 'line' || model === 'prop') {
      const a = vals[0];
      const accUnit = yCol.unit.includes('m/s') ? 'm/s²' : `${yCol.unit}/s`;
      hints.push(`Gleichmäßig beschleunigt: Beschleunigung a = ${formatSmart(a, 3)} ${accUnit}`);
      if (model === 'line') {
        hints.push(`Anfangsgeschwindigkeit v₀ = ${formatSmart(vals[1], 3)} ${yCol.unit}`);
      }
    } else if (model === 'const') {
      hints.push(`Gleichförmige Bewegung: konstante Geschwindigkeit v = ${formatSmart(vals[0], 3)} ${yCol.unit}`);
    }
  } else if (xId === 't' && (yId === 'a' || yId === 'ax' || yId === 'ay') && model === 'const') {
    hints.push(`Mittlere konstante Beschleunigung a = ${formatSmart(vals[0], 3)} ${yCol.unit}`);
  }
  return hints;
}

export function fitCurve(opts: {
  model: FitModelId;
  xCol: SeriesColumn;
  yCol: SeriesColumn;
  range?: { x0: number; x1: number } | null;
  customFormula?: string;
}): FitResult | FitError {
  const { model, xCol, yCol, range, customFormula } = opts;
  const xs: number[] = [];
  const ys: number[] = [];
  const lo = range ? Math.min(range.x0, range.x1) : -Infinity;
  const hi = range ? Math.max(range.x0, range.x1) : Infinity;

  for (let i = 0; i < Math.min(xCol.values.length, yCol.values.length); i++) {
    const xv = xCol.values[i];
    const yv = yCol.values[i];
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    if (xv < lo - 1e-9 || xv > hi + 1e-9) continue;
    xs.push(xv);
    ys.push(yv);
  }

  if (xs.length < 3) {
    return { ok: false, error: 'Zu wenige Messpunkte im gewählten Bereich (mindestens 3 nötig).' };
  }

  const xn = xCol.shortLabel;
  const yn = yCol.shortLabel;

  if (model === 'const') {
    const res = linearLeastSquares(xs, ys, [() => 1]);
    if (!res) return { ok: false, error: 'Anpassung nicht möglich.' };
    const [c] = res.vals;
    return {
      ok: true,
      model,
      params: ['c'],
      values: res.vals,
      errors: res.errs,
      r2: res.r2,
      rmse: res.rmse,
      n: xs.length,
      evalAt: () => c,
      formulaText: `${yn} = ${formatSmart(c, 3)}`,
      physicsHint: buildPhysicsHint(model, res.vals, xCol, yCol),
    };
  }

  if (model === 'prop') {
    const res = linearLeastSquares(xs, ys, [(x) => x]);
    if (!res) return { ok: false, error: 'Anpassung nicht möglich.' };
    const [m] = res.vals;
    return {
      ok: true,
      model,
      params: ['m'],
      values: res.vals,
      errors: res.errs,
      r2: res.r2,
      rmse: res.rmse,
      n: xs.length,
      evalAt: (x) => m * x,
      formulaText: `${yn} = ${formatSmart(m, 3)}·${xn}`,
      physicsHint: buildPhysicsHint(model, res.vals, xCol, yCol),
    };
  }

  if (model === 'line') {
    const res = linearLeastSquares(xs, ys, [(x) => x, () => 1]);
    if (!res) return { ok: false, error: 'Geraden-Anpassung nicht möglich.' };
    const [m, c] = res.vals;
    return {
      ok: true,
      model,
      params: ['m', 'c'],
      values: res.vals,
      errors: res.errs,
      r2: res.r2,
      rmse: res.rmse,
      n: xs.length,
      evalAt: (x) => m * x + c,
      formulaText: signJoin(`${yn} = ${formatSmart(m, 3)}·${xn}`, c, ''),
      physicsHint: buildPhysicsHint(model, res.vals, xCol, yCol),
    };
  }

  if (model === 'quad') {
    if (xs.length < 4) return { ok: false, error: 'Für eine Parabel werden mindestens 4 Punkte benötigt.' };
    const res = linearLeastSquares(xs, ys, [(x) => x * x, (x) => x, () => 1]);
    if (!res) return { ok: false, error: 'Parabel-Anpassung nicht möglich.' };
    const [c2, c1, c0] = res.vals;
    let formula = `${yn} = ${formatSmart(c2, 3)}·${xn}²`;
    formula = signJoin(formula, c1, `·${xn}`);
    formula = signJoin(formula, c0, '');
    return {
      ok: true,
      model,
      params: ['c₂', 'c₁', 'c₀'],
      values: res.vals,
      errors: res.errs,
      r2: res.r2,
      rmse: res.rmse,
      n: xs.length,
      evalAt: (x) => c2 * x * x + c1 * x + c0,
      formulaText: formula,
      physicsHint: buildPhysicsHint(model, res.vals, xCol, yCol),
    };
  }

  if (model === 'exp') {
    const y0 = ys[0] || 1;
    const res = levenbergMarquardt(xs, ys, (x, p) => p[0] * Math.exp(p[1] * x), [y0, 0.1]);
    if (!res) return { ok: false, error: 'Exponential-Anpassung konvergierte nicht.' };
    const [a, b] = res.vals;
    return {
      ok: true,
      model,
      params: ['a', 'b'],
      values: res.vals,
      errors: res.errs,
      r2: res.r2,
      rmse: res.rmse,
      n: xs.length,
      evalAt: (x) => a * Math.exp(b * x),
      formulaText: `${yn} = ${formatSmart(a, 3)}·e^(${formatSmart(b, 3)}·${xn})`,
      physicsHint: [],
    };
  }

  if (model === 'power') {
    const posX = xs.every((x) => x > 0);
    if (!posX) return { ok: false, error: 'Potenz-Anpassung braucht positive x-Werte.' };
    const res = levenbergMarquardt(xs, ys, (x, p) => p[0] * Math.pow(Math.max(1e-9, x), p[1]), [1, 2]);
    if (!res) return { ok: false, error: 'Potenz-Anpassung konvergierte nicht.' };
    const [a, b] = res.vals;
    return {
      ok: true,
      model,
      params: ['a', 'b'],
      values: res.vals,
      errors: res.errs,
      r2: res.r2,
      rmse: res.rmse,
      n: xs.length,
      evalAt: (x) => a * Math.pow(Math.max(1e-9, x), b),
      formulaText: `${yn} = ${formatSmart(a, 3)}·${xn}^(${formatSmart(b, 3)})`,
      physicsHint: [],
    };
  }

  if (model === 'sine' || model === 'dsine') {
    let minY = Infinity, maxY = -Infinity;
    for (const v of ys) {
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
    }
    const amp = Math.max(1e-4, (maxY - minY) * 0.5);
    const mid = (maxY + minY) * 0.5;
    const spanX = Math.max(1e-3, xs[xs.length - 1] - xs[0]);
    // Nulldurchgänge schätzen Frequenz
    let crossings = 0;
    for (let i = 1; i < ys.length; i++) {
      if ((ys[i - 1] - mid) * (ys[i] - mid) < 0) crossings++;
    }
    const omega0 = Math.max(0.5, (Math.max(1, crossings) * Math.PI) / spanX);
    if (model === 'sine') {
      const res = levenbergMarquardt(
        xs,
        ys,
        (x, p) => p[0] * Math.sin(p[1] * x + p[2]) + p[3],
        [amp, omega0, 0, mid],
      );
      if (!res) return { ok: false, error: 'Sinus-Anpassung konvergierte nicht.' };
      const [A, om, phi, d] = res.vals;
      return {
        ok: true,
        model,
        params: ['A', 'ω', 'φ', 'd'],
        values: res.vals,
        errors: res.errs,
        r2: res.r2,
        rmse: res.rmse,
        n: xs.length,
        evalAt: (x) => A * Math.sin(om * x + phi) + d,
        formulaText: signJoin(`${yn} = ${formatSmart(A, 3)}·sin(${formatSmart(om, 3)}·${xn} + ${formatSmart(phi, 2)})`, d, ''),
        physicsHint: buildPhysicsHint(model, res.vals, xCol, yCol),
      };
    } else {
      const res = levenbergMarquardt(
        xs,
        ys,
        (x, p) => p[0] * Math.exp(-p[1] * x) * Math.sin(p[2] * x + p[3]) + p[4],
        [amp, 0.1, omega0, 0, mid],
      );
      if (!res) return { ok: false, error: 'Schwingungs-Anpassung konvergierte nicht.' };
      const [A, del, om, phi, d] = res.vals;
      return {
        ok: true,
        model,
        params: ['A', 'δ', 'ω', 'φ', 'd'],
        values: res.vals,
        errors: res.errs,
        r2: res.r2,
        rmse: res.rmse,
        n: xs.length,
        evalAt: (x) => A * Math.exp(-del * x) * Math.sin(om * x + phi) + d,
        formulaText: `${yn} = ${formatSmart(A, 3)}·e^(−${formatSmart(del, 2)}·${xn})·sin(${formatSmart(om, 3)}·${xn} + ${formatSmart(phi, 2)}) + ${formatSmart(d, 3)}`,
        physicsHint: buildPhysicsHint(model, res.vals, xCol, yCol),
      };
    }
  }

  // Eigene Formel (Oberstufe)
  const parsed = parseExpression(customFormula || 'a*x^2 + b');
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const xVar = parsed.variables.includes('t') && !parsed.variables.includes('x') ? 't' : 'x';
  const paramNames = parsed.variables.filter((v) => v !== xVar);
  if (!paramNames.length) return { ok: false, error: 'Die Formel braucht mindestens einen freien Parameter (z. B. a, b).' };
  const evalCustom = (x: number, p: number[]): number => {
    const env: Record<string, number> = { [xVar]: x };
    for (let i = 0; i < paramNames.length; i++) env[paramNames[i]] = p[i];
    return parsed.eval(env);
  };
  const res = levenbergMarquardt(xs, ys, evalCustom, paramNames.map(() => 1));
  if (!res) return { ok: false, error: 'Eigene Formel konnte nicht angepasst werden.' };
  return {
    ok: true,
    model: 'custom',
    params: paramNames,
    values: res.vals,
    errors: res.errs,
    r2: res.r2,
    rmse: res.rmse,
    n: xs.length,
    evalAt: (x) => evalCustom(x, res.vals),
    formulaText: paramNames.map((p, i) => `${p} = ${formatSmart(res.vals[i], 3)}`).join(', '),
    physicsHint: [],
  };
}

export interface SlopeReadout {
  dx: number;
  dy: number;
  slope: number;
  symbol: string;
  unit: string;
  label: string;
}

/** Berechnet das Steigungsdreieck zwischen zwei Punkten für das aktuelle Diagramm. */
export function computeSlopeReadout(
  tri: SlopeTriangle,
  xCol: SeriesColumn,
  yCol: SeriesColumn,
): SlopeReadout {
  const dx = tri.x2 - tri.x1;
  const dy = tri.y2 - tri.y1;
  const slope = Math.abs(dx) > 1e-9 ? dy / dx : NaN;
  let symbol = 'm';
  let unit = xCol.unit && yCol.unit ? `${yCol.unit}/${xCol.unit}` : '';
  let label = 'Steigung';

  if (xCol.id === 't' && (yCol.id === 's' || yCol.id === 'x' || yCol.id === 'y')) {
    symbol = 'v̄';
    unit = yCol.unit === 'm' ? 'm/s' : `${yCol.unit}/s`;
    label = 'Mittlere Geschwindigkeit';
  } else if (xCol.id === 't' && (yCol.id === 'v' || yCol.id === 'vx' || yCol.id === 'vy')) {
    symbol = 'ā';
    unit = yCol.unit === 'm/s' ? 'm/s²' : `${yCol.unit}/s`;
    label = 'Mittlere Beschleunigung';
  }

  return { dx, dy, slope, symbol, unit, label };
}
