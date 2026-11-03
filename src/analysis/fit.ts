/**
 * Ausgleichsrechnung: lineare Modelle exakt (kleinste Quadrate), nichtlineare per
 * Levenberg-Marquardt. Standardfehler aus der Kovarianzmatrix, skaliert mit der Restvarianz.
 */
import { compileExpression, parseExpression } from './expression';

export type FitModelId =
  | 'prop'
  | 'line'
  | 'quad'
  | 'cubic'
  | 'exp'
  | 'decay'
  | 'power'
  | 'hyper'
  | 'sine'
  | 'dsine'
  | 'gauss'
  | 'custom';

export interface ModelDef {
  id: FitModelId;
  label: string;
  /** Lesbare Formel mit Parameterbuchstaben. */
  formula: string;
  params: string[];
  /** Linear in den Parametern: Basisfunktionen. */
  basis?: (x: number) => number[];
  f?: (p: ArrayLike<number>, x: number) => number;
  init?: (x: Float64Array, y: Float64Array) => number[];
}

const sq = (v: number) => v * v;

function range(a: ArrayLike<number>): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < a.length; i++) {
    if (a[i] < lo) lo = a[i];
    if (a[i] > hi) hi = a[i];
  }
  return [lo, hi];
}

/** Startwerte für Sinus: Frequenzraster, je Frequenz lineare Anpassung von a·sin + b·cos + c. */
function sineInit(x: Float64Array, y: Float64Array): number[] {
  const [x0, x1] = range(x);
  const span = Math.max(x1 - x0, 1e-9);
  let best = { err: Infinity, w: 1, a: 0, b: 0, c: 0 };
  const steps = 400;
  for (let k = 1; k <= steps; k++) {
    const w = (2 * Math.PI * (0.5 + (k / steps) * 20)) / span;
    const coef = linearLS(x, y, (xv) => [Math.sin(w * xv), Math.cos(w * xv), 1]);
    if (!coef) continue;
    let err = 0;
    for (let i = 0; i < x.length; i++) {
      err += sq(y[i] - (coef[0] * Math.sin(w * x[i]) + coef[1] * Math.cos(w * x[i]) + coef[2]));
    }
    if (err < best.err) best = { err, w, a: coef[0], b: coef[1], c: coef[2] };
  }
  return [Math.hypot(best.a, best.b), best.w, Math.atan2(best.b, best.a), best.c];
}

export const MODELS: Record<FitModelId, ModelDef> = {
  prop: { id: 'prop', label: 'Ursprungsgerade', formula: 'y = a·x', params: ['a'], basis: (x) => [x] },
  line: { id: 'line', label: 'Gerade', formula: 'y = a·x + b', params: ['a', 'b'], basis: (x) => [x, 1] },
  quad: { id: 'quad', label: 'Parabel', formula: 'y = a·x² + b·x + c', params: ['a', 'b', 'c'], basis: (x) => [x * x, x, 1] },
  cubic: {
    id: 'cubic',
    label: 'Kubisch',
    formula: 'y = a·x³ + b·x² + c·x + d',
    params: ['a', 'b', 'c', 'd'],
    basis: (x) => [x * x * x, x * x, x, 1],
  },
  exp: {
    id: 'exp',
    label: 'Exponentiell',
    formula: 'y = A·e^(k·x)',
    params: ['A', 'k'],
    f: (p, x) => p[0] * Math.exp(p[1] * x),
    init: (x, y) => {
      const pts: [number, number][] = [];
      for (let i = 0; i < x.length; i++) if (y[i] > 0) pts.push([x[i], Math.log(y[i])]);
      if (pts.length < 2) return [1, 0.1];
      const c = linearLS(
        Float64Array.from(pts.map((p) => p[0])),
        Float64Array.from(pts.map((p) => p[1])),
        (xv) => [xv, 1],
      );
      return c ? [Math.exp(c[1]), c[0]] : [1, 0.1];
    },
  },
  decay: {
    id: 'decay',
    label: 'Abklingen',
    formula: 'y = A·e^(−x/τ) + C',
    params: ['A', 'τ', 'C'],
    f: (p, x) => p[0] * Math.exp(-x / p[1]) + p[2],
    init: (x, y) => {
      const [x0, x1] = range(x);
      const tail = y[y.length - 1];
      return [y[0] - tail, Math.max((x1 - x0) / 3, 1e-6), tail];
    },
  },
  power: {
    id: 'power',
    label: 'Potenz',
    formula: 'y = A·x^n',
    params: ['A', 'n'],
    f: (p, x) => p[0] * Math.pow(x, p[1]),
    init: (x, y) => {
      const pts: [number, number][] = [];
      for (let i = 0; i < x.length; i++) if (x[i] > 0 && y[i] > 0) pts.push([Math.log(x[i]), Math.log(y[i])]);
      if (pts.length < 2) return [1, 1];
      const c = linearLS(
        Float64Array.from(pts.map((p) => p[0])),
        Float64Array.from(pts.map((p) => p[1])),
        (xv) => [xv, 1],
      );
      return c ? [Math.exp(c[1]), c[0]] : [1, 1];
    },
  },
  hyper: {
    id: 'hyper',
    label: 'Hyperbel',
    formula: 'y = A/x + C',
    params: ['A', 'C'],
    basis: (x) => [1 / x, 1],
  },
  sine: {
    id: 'sine',
    label: 'Sinus',
    formula: 'y = A·sin(ω·x + φ) + C',
    params: ['A', 'ω', 'φ', 'C'],
    f: (p, x) => p[0] * Math.sin(p[1] * x + p[2]) + p[3],
    init: sineInit,
  },
  dsine: {
    id: 'dsine',
    label: 'Gedämpfter Sinus',
    formula: 'y = A·e^(−δ·x)·sin(ω·x + φ) + C',
    params: ['A', 'δ', 'ω', 'φ', 'C'],
    f: (p, x) => p[0] * Math.exp(-p[1] * x) * Math.sin(p[2] * x + p[3]) + p[4],
    init: (x, y) => {
      const s = sineInit(x, y);
      return [s[0], 0.1, s[1], s[2], s[3]];
    },
  },
  gauss: {
    id: 'gauss',
    label: 'Gauß-Glocke',
    formula: 'y = A·e^(−(x−μ)²/(2σ²)) + C',
    params: ['A', 'μ', 'σ', 'C'],
    f: (p, x) => p[0] * Math.exp(-sq(x - p[1]) / (2 * sq(p[2]))) + p[3],
    init: (x, y) => {
      const [x0, x1] = range(x);
      const [y0, y1] = range(y);
      let imax = 0;
      for (let i = 0; i < y.length; i++) if (y[i] > y[imax]) imax = i;
      return [y1 - y0, x[imax], Math.max((x1 - x0) / 6, 1e-9), y0];
    },
  },
  custom: { id: 'custom', label: 'Eigene Formel', formula: 'y = f(x)', params: [] },
};

export interface FitResult {
  ok: true;
  model: FitModelId;
  params: string[];
  values: number[];
  errors: number[];
  r2: number;
  rmse: number;
  n: number;
  residuals: Float64Array;
  /** Auswertung an beliebiger Stelle. */
  evaluate: (x: number) => number;
}

export type FitOutcome = FitResult | { ok: false; error: string };

// ---------------------------------------------------------------------------------------
// Lineare Algebra (klein)
// ---------------------------------------------------------------------------------------

/** Löst A·x = b (Gauss mit Spaltenpivot). Gibt auch die Inverse von A zurück, falls verlangt. */
function solveSym(A: number[][], b: number[] | null): { x: number[] | null; inv: number[][] | null } {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)), b ? b[i] : 0]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return { x: null, inv: null };
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    for (let k = 0; k < M[c].length; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (f === 0) continue;
      for (let k = 0; k < M[c].length; k++) M[r][k] -= f * M[c][k];
    }
  }
  return {
    x: b ? M.map((row) => row[2 * n]) : null,
    inv: M.map((row) => row.slice(n, 2 * n)),
  };
}

/** Lineare Anpassung mit beliebigen Basisfunktionen. */
export function linearLS(x: ArrayLike<number>, y: ArrayLike<number>, basis: (x: number) => number[]): number[] | null {
  const m = basis(x[0] ?? 0).length;
  const scale = new Array(m).fill(0);
  const rows: number[][] = [];
  for (let i = 0; i < x.length; i++) {
    const r = basis(x[i]);
    rows.push(r);
    for (let j = 0; j < m; j++) scale[j] += r[j] * r[j];
  }
  for (let j = 0; j < m; j++) scale[j] = Math.sqrt(scale[j]) || 1;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const b = new Array(m).fill(0);
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < m; j++) {
      const rj = rows[i][j] / scale[j];
      b[j] += rj * y[i];
      for (let k = 0; k < m; k++) A[j][k] += rj * (rows[i][k] / scale[k]);
    }
  }
  const sol = solveSym(A, b);
  return sol.x ? sol.x.map((v, j) => v / scale[j]) : null;
}

// ---------------------------------------------------------------------------------------
// Anpassung
// ---------------------------------------------------------------------------------------

function finishResult(
  model: FitModelId,
  params: string[],
  p: number[],
  cov: number[][] | null,
  x: Float64Array,
  y: Float64Array,
  f: (p: ArrayLike<number>, x: number) => number,
): FitResult {
  const n = x.length;
  const k = p.length;
  let ssRes = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += y[i];
  mean /= n;
  let ssTot = 0;
  const residuals = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = y[i] - f(p, x[i]);
    residuals[i] = r;
    ssRes += r * r;
    ssTot += sq(y[i] - mean);
  }
  const dof = Math.max(1, n - k);
  const s2 = ssRes / dof;
  const errors = p.map((_, j) => (cov ? Math.sqrt(Math.max(0, cov[j][j]) * s2) : NaN));
  return {
    ok: true,
    model,
    params,
    values: p,
    errors,
    r2: ssTot > 0 ? 1 - ssRes / ssTot : 1,
    rmse: Math.sqrt(ssRes / n),
    n,
    residuals,
    evaluate: (xv) => f(p, xv),
  };
}

function levenberg(
  f: (p: ArrayLike<number>, x: number) => number,
  p0: number[],
  x: Float64Array,
  y: Float64Array,
): { p: number[]; cov: number[][] | null } | null {
  const k = p0.length;
  const n = x.length;
  let p = p0.slice();
  const cost = (q: number[]): number => {
    let s = 0;
    for (let i = 0; i < n; i++) {
      const r = y[i] - f(q, x[i]);
      s += r * r;
    }
    return Number.isFinite(s) ? s : Infinity;
  };
  const jacobian = (q: number[]): number[][] => {
    const J: number[][] = [];
    const base = new Array(n);
    for (let i = 0; i < n; i++) base[i] = f(q, x[i]);
    const cols: number[][] = [];
    for (let j = 0; j < k; j++) {
      const h = 1e-6 * Math.max(1e-3, Math.abs(q[j]));
      const qq = q.slice();
      qq[j] += h;
      const col = new Array(n);
      for (let i = 0; i < n; i++) col[i] = (f(qq, x[i]) - base[i]) / h;
      cols.push(col);
    }
    for (let i = 0; i < n; i++) J.push(cols.map((c) => c[i]));
    return J;
  };
  let c = cost(p);
  if (!Number.isFinite(c)) return null;
  let lambda = 1e-3;
  for (let iter = 0; iter < 300; iter++) {
    const J = jacobian(p);
    const A = Array.from({ length: k }, () => new Array(k).fill(0));
    const g = new Array(k).fill(0);
    for (let i = 0; i < n; i++) {
      const r = y[i] - f(p, x[i]);
      for (let a = 0; a < k; a++) {
        g[a] += J[i][a] * r;
        for (let b = 0; b < k; b++) A[a][b] += J[i][a] * J[i][b];
      }
    }
    let improved = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      const D = A.map((row, a) => row.map((v, b) => (a === b ? v + lambda * (v || 1) : v)));
      const sol = solveSym(D, g).x;
      if (!sol) {
        lambda *= 10;
        continue;
      }
      const q = p.map((v, j) => v + sol[j]);
      const cq = cost(q);
      if (cq < c) {
        const rel = (c - cq) / Math.max(c, 1e-300);
        p = q;
        c = cq;
        lambda = Math.max(lambda / 5, 1e-12);
        improved = true;
        if (rel < 1e-12) iter = 1e9;
        break;
      }
      lambda *= 5;
    }
    if (!improved) break;
  }
  const J = jacobian(p);
  const A = Array.from({ length: k }, () => new Array(k).fill(0));
  for (let i = 0; i < n; i++) for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) A[a][b] += J[i][a] * J[i][b];
  return { p, cov: solveSym(A, null).inv };
}

export interface FitInput {
  model: FitModelId;
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  /** Nur Daten mit x0 ≤ x ≤ x1. */
  range?: { x0: number; x1: number } | null;
  /** Für 'custom': Formel in x und beliebigen Parametern, z. B. "a*x^2+b". */
  formula?: string;
}

export function fit(input: FitInput): FitOutcome {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < input.x.length; i++) {
    const xv = input.x[i];
    const yv = input.y[i];
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    if (input.range && (xv < input.range.x0 || xv > input.range.x1)) continue;
    xs.push(xv);
    ys.push(yv);
  }
  const x = Float64Array.from(xs);
  const y = Float64Array.from(ys);
  const def = MODELS[input.model];

  let params = def.params;
  let f = def.f;
  let basis = def.basis;
  let init = def.init;

  if (input.model === 'custom') {
    const parsed = parseExpression(input.formula ?? '');
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const names = parsed.variables.filter((v) => v !== 'x' && v !== 't');
    const xName = parsed.variables.includes('t') && !parsed.variables.includes('x') ? 't' : 'x';
    if (names.length === 0) return { ok: false, error: 'In der Formel fehlt ein Parameter, z. B. a*x^2 + b.' };
    params = names;
    const fn = compileExpression(parsed.ast, [xName, ...names]);
    f = (p, xv) => fn([xv, ...Array.from(p as ArrayLike<number>)]);
    basis = undefined;
    init = () => names.map(() => 1);
  }

  const k = params.length;
  if (x.length < k + 1) {
    return { ok: false, error: `Für diese Kurve brauche ich mindestens ${k + 1} Messpunkte im markierten Bereich.` };
  }
  if (basis) {
    if (input.model === 'hyper' && xs.some((v) => v === 0)) return { ok: false, error: 'Bei x = 0 ist die Hyperbel nicht definiert.' };
    const coef = linearLS(x, y, basis);
    if (!coef) return { ok: false, error: 'Diese Kurve lässt sich mit den Daten nicht berechnen.' };
    const A = Array.from({ length: k }, () => new Array(k).fill(0));
    for (let i = 0; i < x.length; i++) {
      const r = basis(x[i]);
      for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) A[a][b] += r[a] * r[b];
    }
    const cov = solveSym(A, null).inv;
    const lin = (p: ArrayLike<number>, xv: number): number => {
      const r = basis!(xv);
      let s = 0;
      for (let j = 0; j < k; j++) s += p[j] * r[j];
      return s;
    };
    return finishResult(input.model, params, coef, cov, x, y, lin);
  }
  if (!f) return { ok: false, error: 'Unbekannte Kurve.' };
  const start = init ? init(x, y) : new Array(k).fill(1);
  const starts = [start];
  if (input.model === 'custom') starts.push(new Array(k).fill(0.1), new Array(k).fill(-1), new Array(k).fill(10));
  let best: { p: number[]; cov: number[][] | null; c: number } | null = null;
  for (const s of starts) {
    const r = levenberg(f, s, x, y);
    if (!r) continue;
    let c = 0;
    for (let i = 0; i < x.length; i++) c += sq(y[i] - f(r.p, x[i]));
    if (Number.isFinite(c) && (!best || c < best.c)) best = { ...r, c };
  }
  if (!best) return { ok: false, error: 'Die Anpassung hat nicht funktioniert. Probiere einen anderen Bereich oder eine andere Kurve.' };
  return finishResult(input.model, params, best.p, best.cov, x, y, f);
}

// ---------------------------------------------------------------------------------------
// Physikalische Deutung
// ---------------------------------------------------------------------------------------

export function formatNum(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '–';
  const a = Math.abs(v);
  if (a !== 0 && (a < 1e-3 || a >= 1e5)) return v.toExponential(digits - 1).replace('.', ',').replace('e', '·10^').replace('+', '');
  const dec = Math.max(0, digits - 1 - Math.floor(Math.log10(a || 1)));
  return v.toFixed(Math.min(dec, 8)).replace('.', ',');
}

/** Kurze Deutung für typische Zusammenhänge im Unterricht. */
export function interpret(res: FitResult, yId: string, xId: string, yUnit: string): string[] {
  const out: string[] = [];
  const p = res.values;
  if (xId !== 't') return out;
  const motion = ['x', 'y', 's', 'r'].includes(yId);
  if (motion && res.model === 'prop') out.push(`gleichförmige Bewegung: v = ${formatNum(p[0])} ${yUnit}/s`);
  if (motion && res.model === 'line') {
    out.push(`gleichförmige Bewegung: v = ${formatNum(p[0])} ${yUnit}/s`);
    out.push(`Startort: ${yId}₀ = ${formatNum(p[1])} ${yUnit}`);
  }
  if (motion && res.model === 'quad') {
    out.push(`gleichmäßig beschleunigt: a = 2·a₂ = ${formatNum(2 * p[0])} ${yUnit}/s²`);
    out.push(`Anfangsgeschwindigkeit: v₀ = ${formatNum(p[1])} ${yUnit}/s`);
    out.push(`Startort: ${yId}₀ = ${formatNum(p[2])} ${yUnit}`);
    if (yId === 'y' && yUnit === 'm') out.push(`Fallbeschleunigung g = ${formatNum(Math.abs(2 * p[0]))} m/s²`);
  }
  if (['v', 'vx', 'vy'].includes(yId) && res.model === 'line') {
    out.push(`gleichmäßig beschleunigt: a = ${formatNum(p[0])} ${yUnit}/s`.replace(`${yUnit}/s`, `${yUnit.replace('/s', '')}/s²`));
    out.push(`Anfangsgeschwindigkeit: v₀ = ${formatNum(p[1])} ${yUnit}`);
  }
  if (['v', 'vx', 'vy'].includes(yId) && res.model === 'prop') {
    out.push(`aus der Ruhe beschleunigt: a = ${formatNum(p[0])} ${yUnit.replace('/s', '')}/s²`);
  }
  if (res.model === 'sine' || res.model === 'dsine') {
    const w = res.model === 'sine' ? p[1] : p[2];
    out.push(`Periodendauer T = 2π/ω = ${formatNum((2 * Math.PI) / Math.abs(w))} s, Frequenz f = ${formatNum(Math.abs(w) / (2 * Math.PI))} Hz`);
  }
  if (res.model === 'decay') out.push(`Zeitkonstante τ = ${formatNum(p[1])} s, Halbwertszeit ≈ ${formatNum(Math.abs(p[1]) * Math.LN2)} s`);
  return out;
}
