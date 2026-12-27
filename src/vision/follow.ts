// Verfolgt ein Objekt genau: Aussehen lernen, in jedem Bild Kandidaten suchen, beste Gesamtbahn wählen,
// mit der neuen Bahn noch einmal lernen und die Lage auf Bruchteile eines Bildpunkts bestimmen.

import { median, quantile } from '../core/math.ts';
import { learn, Matcher, smear, type Match, type Template } from './appearance.ts';
import { LocalBackground } from './patches.ts';
import { solverFor, solvePath, type Spot } from './path-solver.ts';
import type { Look } from './session.ts';

export interface Known {
  /** Nummer des Bildes in der Sitzung */
  i: number;
  x: number;
  y: number;
}

export interface Seed {
  points: Known[];
  /** halbe Breite und Höhe */
  rx: number;
  ry: number;
  /** Stellen, an denen das Objekt vielleicht auch war; zählen nur, wenn das Aussehen passt */
  hints?: Known[];
}

export interface TrackPoint extends Known {
  /** 0…1 */
  q: number;
}

export interface Track {
  /** je Bild die Lage im Referenzbild oder null (verdeckt, außerhalb, nicht gefunden) */
  points: (TrackPoint | null)[];
  rx: number;
  ry: number;
  template: Template;
  /** Belichtung als Anteil am Bildabstand */
  smear: number;
  /** mittlere Güte */
  quality: number;
}

const LEAST = 0.22;

type Clear = (i: number, x: number, y: number, r: number) => boolean;

/** Lage zwischen bekannten Punkten; außerhalb null */
function interpolator(pts: readonly Known[], times: ArrayLike<number>): (i: number) => { x: number; y: number; gap: number } | null {
  return (i) => {
    if (pts.length === 0 || i < pts[0]!.i || i > pts[pts.length - 1]!.i) return null;
    let k = 0;
    while (k < pts.length - 1 && pts[k + 1]!.i <= i) k++;
    const a = pts[k]!;
    if (a.i === i || k === pts.length - 1) return { x: a.x, y: a.y, gap: 0 };
    const b = pts[k + 1]!;
    const d = times[b.i]! - times[a.i]!;
    const u = (times[i]! - times[a.i]!) / d;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, gap: d };
  };
}

function clearBy(pts: readonly Known[], times: ArrayLike<number>, size: number): Clear {
  const at = interpolator(pts, times);
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  return (i, x, y, r) => {
    // Vor und nach der bekannten Bahn: Das Objekt könnte dort noch oder schon ruhen
    const p = at(i) ?? (i < first.i ? first : last);
    return Math.hypot(p.x - x, p.y - y) > r + 1.35 * size + 4;
  };
}

export function follow(
  looks: readonly Look[],
  noise: number,
  seed: Seed,
  /** vom Nutzer angetippt: gilt immer */
  taps: readonly Known[] = [],
  /** Stellen anderer Objekte: dort nicht einrasten */
  taken: (i: number) => readonly { x: number; y: number; r: number }[] = () => [],
  rounds = 2,
): Track | null {
  const w = looks[0]!.frame.w;
  const h = looks[0]!.frame.h;
  const n = looks.length;
  const times = Float64Array.from(looks, (l) => l.frame.time);
  const dt = median(Array.from(times.slice(1), (t, i) => t - times[i]!));
  let pts: Known[] = merge(seed.points, taps);
  let { rx, ry } = seed;
  let result: Track | null = null;
  let exposure = 0;

  for (let round = 0; round < rounds; round++) {
    const size = Math.max(rx, ry);
    const bg = new LocalBackground(looks, clearBy(pts, times, size));
    const learned = learn(looks, bg, pickExamples(pts, times, taps, round === 0 ? 9 : 13), rx * 1.25 + 2, ry * 1.25 + 2, noise);
    if (!learned) return result;
    const t = learned.template;
    const shifted = pts.map((p) => ({ i: p.i, x: p.x + learned.dx, y: p.y + learned.dy }));
    const matcher = new Matcher(noise);
    // Mitte der Vorlage auf den Schwerpunkt legen
    const centred = recentre(t, learned.dx, learned.dy);
    let known = interpolator(shifted, times);
    const speedAt = (i: number): [number, number] => {
      const a = known(Math.max(shifted[0]!.i, i - 1));
      const b = known(Math.min(shifted[shifted.length - 1]!.i, i + 1));
      if (!a || !b) return [0, 0];
      const d = times[Math.min(shifted[shifted.length - 1]!.i, i + 1)]! - times[Math.max(shifted[0]!.i, i - 1)]!;
      return d > 0 ? [(b.x - a.x) / d, (b.y - a.y) / d] : [0, 0];
    };
    exposure = measureExposure(looks, bg, matcher, centred, shifted, speedAt, dt, round === 0 ? 4 : 2);
    if (round === 0 && confirmHints(looks, bg, matcher, centred, seed.hints ?? [], shifted, times, dt, exposure)) {
      known = interpolator(shifted, times);
      exposure = measureExposure(looks, bg, matcher, centred, shifted, speedAt, dt, 3);
    }

    const layers: (Spot & { m: Match })[][] = Array.from({ length: n }, () => []);
    const visit = (i: number, x: number, y: number, r: number, vx: number, vy: number): Match | null => {
      const tap = taps.find((p) => p.i === i);
      if (x < -5 || y < -5 || x > w + 5 || y > h + 5) return null;
      const f = exposure * dt;
      const tt = smear(centred, vx * f, vy * f);
      matcher.load(looks[i]!, bg, tt, tap?.x ?? x, tap?.y ?? y, tap ? 4 : r);
      let found = matcher.search(tap ? 4 : r, 4, LEAST).map((m) => matcher.refine(m));
      if (tap) {
        const best = found[0];
        const m = best && best.q > 0.35 ? best : { x: tap.x, y: tap.y, q: 0.5, seen: 1 };
        layers[i] = [{ x: m.x, y: m.y, worth: 40, m }];
        return m;
      }
      const others = taken(i);
      found = found.filter((m) => !others.some((o) => Math.hypot(o.x - m.x, o.y - m.y) < 0.7 * o.r));
      layers[i] = found.map((m) => ({ x: m.x, y: m.y, worth: Math.min(1, Math.max(0.05, 1.25 * m.q - 0.15)), m }));
      return found[0] ?? null;
    };

    const lo = shifted[0]!.i;
    const hi = shifted[shifted.length - 1]!.i;
    for (let i = lo; i <= hi; i++) {
      const p = known(i)!;
      const [vx, vy] = speedAt(i);
      const r = Math.min(26, Math.ceil(round === 0 ? 5 + 0.15 * Math.hypot(vx, vy) * dt + 30 * Math.max(0, p.gap - 2 * dt) : 3 + 40 * Math.max(0, p.gap - dt)));
      visit(i, p.x, p.y, r, vx, vy);
    }
    if (round === 0) {
      // Findet der Vergleich nichts, bleibt vorerst der bewegte Fleck als Möglichkeit
      for (const p of shifted)
        if (!layers[p.i]!.some((s) => s.m.q > 0.45 || s.worth > 10))
          layers[p.i]!.push({ x: p.x, y: p.y, worth: 0.35, m: { x: p.x, y: p.y, q: 0.35, seen: 1 } });
    }
    for (const dir of [-1, 1] as const) outward(dir, dir < 0 ? lo : hi, layers, visit, times, dt, n);

    const opts = { ...solverFor(w, h), noise: 0.8, gapCost: 4, gap: 0.6, start: 0.5 };
    const path = solvePath(layers, times, opts);
    if (!path) return result;
    const points = Array.from(path.pick, (k, i): TrackPoint | null => {
      if (k < 0) return null;
      const s = layers[i]![k]!;
      if (s.m.seen < 0.62 && s.worth < 10) return null; // teilweise verdeckt: Mitte wäre falsch
      return { i, x: s.m.x, y: s.m.y, q: Math.max(0, Math.min(1, s.m.q)) };
    });
    const good = points.filter((p): p is TrackPoint => p !== null);
    if (good.length < 3) return result;
    result = { points, rx, ry, template: centred, smear: exposure, quality: quantile(good.map((p) => p.q), 0.4) };
    pts = good;
    [rx, ry] = extent(centred);
  }
  return result;
}

/** Prüft Hinweise am Aussehen und nimmt passende in die bekannten Punkte auf. */
function confirmHints(
  looks: readonly Look[],
  bg: LocalBackground,
  matcher: Matcher,
  t: Template,
  hints: readonly Known[],
  pts: Known[],
  times: ArrayLike<number>,
  dt: number,
  exposure: number,
): boolean {
  const have = new Set(pts.map((p) => p.i));
  let any = false;
  for (const [k, p] of hints.entries()) {
    if (have.has(p.i)) continue;
    const a = hints[k - 1] ?? p;
    const b = hints[k + 1] ?? p;
    let best: Match | null = null;
    // Neben einem Knick zählt die Geschwindigkeit der einen oder der anderen Seite
    for (const [u, v] of [[a, b], [a, p], [p, b]] as const) {
      const d = times[v.i]! - times[u.i]!;
      if (d <= 0 || d > 6 * dt) continue;
      const f = (exposure * dt) / d;
      matcher.load(looks[p.i]!, bg, smear(t, (v.x - u.x) * f, (v.y - u.y) * f), p.x, p.y, 4);
      const m = matcher.search(4, 1, 0.4)[0];
      if (m && (!best || m.q > best.q)) best = m;
      if (best && best.q > 0.75) break;
    }
    if (!best || best.q < 0.5) continue;
    pts.push({ i: p.i, x: best.x, y: best.y });
    any = true;
  }
  pts.sort((a, b) => a.i - b.i);
  return any;
}

/** Vor dem ersten und nach dem letzten bekannten Bild Schritt für Schritt weitersuchen */
function outward(
  dir: 1 | -1,
  from: number,
  layers: (Spot & { m: Match })[][],
  visit: (i: number, x: number, y: number, r: number, vx: number, vy: number) => Match | null,
  times: Float64Array,
  dt: number,
  n: number,
): void {
  const trail: Known[] = [];
  for (let i = from; i >= 0 && i < n && trail.length < 6; i -= dir) {
    const best = layers[i]![0];
    if (best && best.m.q > 0.4) trail.push({ i, x: best.x, y: best.y });
  }
  trail.reverse();
  let missed = 0;
  for (let i = from + dir; i >= 0 && i < n; i += dir) {
    const b = trail[trail.length - 1];
    if (!b) return;
    const a = trail[Math.max(0, trail.length - 4)]!;
    const span = times[b.i]! - times[a.i]!;
    const vx = span ? (b.x - a.x) / span : 0;
    const vy = span ? (b.y - a.y) / span : 0;
    const d = times[i]! - times[b.i]!;
    const r = Math.min(24, Math.ceil(4 + 0.45 * Math.hypot(vx, vy) * Math.abs(d) + 3 * missed));
    let m = visit(i, b.x + vx * d, b.y + vy * d, r, vx, vy);
    const far = Math.hypot(vx, vy) * Math.abs(d);
    if ((!m || m.q < 0.45) && far > 2) {
      // Aufprall oder Stoß: eine oder beide Richtungen kehren sich um, mit passender Unschärfe suchen
      let keep = layers[i]!;
      const turns: [number, number][] = [[-vx, -vy]];
      if (Math.abs(vx) > 0.25 * Math.abs(vy) && Math.abs(vy) > 0.25 * Math.abs(vx)) turns.push([vx, -vy], [-vx, vy]);
      for (const [tx, ty] of turns) {
        const n = visit(i, b.x + 1.15 * tx * d, b.y + 1.15 * ty * d, Math.min(24, Math.ceil(4 + 0.7 * far)), 1.2 * tx, 1.2 * ty);
        if (n && n.q > (m?.q ?? 0) + 0.1) {
          m = n;
          keep = layers[i]!;
        }
      }
      layers[i] = keep;
    }
    if (m && m.q > 0.3) {
      trail.push({ i, x: m.x, y: m.y });
      missed = 0;
    } else if (++missed * dt > 0.35) return;
  }
}

function merge(a: readonly Known[], taps: readonly Known[]): Known[] {
  const fixed = new Set(taps.map((t) => t.i));
  return [...a.filter((p) => !fixed.has(p.i)), ...taps].sort((p, q) => p.i - q.i);
}

/** Lernbeispiele: möglichst langsam (scharf), über den Clip verteilt; Tipps immer dabei */
function pickExamples(pts: readonly Known[], times: ArrayLike<number>, taps: readonly Known[], count: number): Known[] {
  if (pts.length <= count) return [...pts];
  const speed = pts.map((_, k) => {
    const a = pts[Math.max(0, k - 1)]!;
    const b = pts[Math.min(pts.length - 1, k + 1)]!;
    return Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1e-6, times[b.i]! - times[a.i]!);
  });
  const out: Known[] = [...taps];
  for (let k = 0; k < count; k++) {
    const from = Math.floor((k * pts.length) / count);
    const to = Math.floor(((k + 1) * pts.length) / count);
    let best = from;
    for (let q = from; q < to; q++) if (speed[q]! < speed[best]!) best = q;
    out.push(pts[best]!);
  }
  return out;
}

function recentre(t: Template, dx: number, dy: number): Template {
  // Ganze Bildpunkte abschneiden; der Rest steckt schon in den verschobenen Lagen
  const w = t.w;
  const h = t.h;
  const out: Template = { w, h, y: new Float32Array(w * h), b: new Float32Array(w * h), r: new Float32Array(w * h), a: new Float32Array(w * h) };
  const ix = Math.floor(dx);
  const iy = Math.floor(dy);
  const ax = dx - ix;
  const ay = dy - iy;
  for (const k of ['y', 'b', 'r', 'a'] as const)
    for (let j = 0, o = 0; j < h; j++)
      for (let i = 0; i < w; i++, o++) {
        const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? 0 : t[k][y * w + x]!);
        const X = i + ix;
        const Y = j + iy;
        out[k][o] = (1 - ay) * ((1 - ax) * at(X, Y) + ax * at(X + 1, Y)) + ay * ((1 - ax) * at(X, Y + 1) + ax * at(X + 1, Y + 1));
      }
  return out;
}

/** Halbe Ausdehnung der Vorlage */
function extent(t: Template): [number, number] {
  let rx = 1;
  let ry = 1;
  for (let j = 0, o = 0; j < t.h; j++)
    for (let i = 0; i < t.w; i++, o++)
      if (t.a[o]! > 0.35) {
        rx = Math.max(rx, Math.abs(i + 0.5 - t.w / 2) + 0.5);
        ry = Math.max(ry, Math.abs(j + 0.5 - t.h / 2) + 0.5);
      }
  return [rx, ry];
}

/** Wie lange belichtet die Kamera? Aus den schnellsten Bildern: Welche Verwischung passt am besten? */
function measureExposure(
  looks: readonly Look[],
  bg: LocalBackground,
  matcher: Matcher,
  t: Template,
  pts: readonly Known[],
  speedAt: (i: number) => [number, number],
  dt: number,
  r: number,
): number {
  const fast = pts
    .map((p) => ({ p, v: speedAt(p.i) }))
    .sort((a, b) => Math.hypot(...b.v) - Math.hypot(...a.v))
    .slice(0, Math.max(3, Math.min(8, pts.length >> 2)));
  const top = Math.hypot(...fast[0]!.v) * dt;
  if (top < 2) return 0;
  let best = 0;
  let bestQ = -Infinity;
  for (const f of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
    const qs = fast.map(({ p, v }) => {
      const tt = smear(t, v[0] * f * dt, v[1] * f * dt);
      matcher.load(looks[p.i]!, bg, tt, p.x, p.y, r);
      const m = matcher.search(r, 1, -2)[0];
      return m ? matcher.refine(m).q : -1;
    });
    const q = median(qs);
    if (q > bestQ + 0.004) {
      bestQ = q;
      best = f;
    }
  }
  return best;
}
