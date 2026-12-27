// Verfolgt ein Objekt genau: Aussehen lernen, in jedem Bild Kandidaten suchen, beste Gesamtbahn wählen,
// mit der neuen Bahn noch einmal lernen und die Lage auf Bruchteile eines Bildpunkts bestimmen.

import { median, quantile, solveLinear } from '../core/math.ts';
import { learn, Matcher, smear, type Match, type Template } from './appearance.ts';
import { LocalBackground } from './patches.ts';
import { solverFor, solvePath, type Spot } from './path-solver.ts';
import type { Look } from './session.ts';

export interface Known {
  /** Nummer des Bildes in der Sitzung */
  i: number;
  x: number;
  y: number;
  /** Güte, falls die Lage schon am Aussehen geprüft ist */
  q?: number;
}

export interface Seed {
  points: Known[];
  /** halbe Breite und Höhe */
  rx: number;
  ry: number;
  /** Stellen, an denen das Objekt vielleicht auch war; zählen nur, wenn das Aussehen passt */
  hints?: Known[];
  /** schon bekanntes Aussehen: Das neu gelernte darf nur wenig darüber hinausgehen */
  template?: Template;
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

type Layer = (Spot & { m: Match })[];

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
  let pts: Known[] = merge(alongCurve(seed.points, seed.hints ?? [], times, Math.min(seed.rx, seed.ry)), taps);
  let { rx, ry } = seed;
  let result: Track | null = null;
  let shape = seed.template ?? null;
  let exposure = 0;

  for (let round = 0; round < rounds; round++) {
    const size = Math.max(rx, ry);
    const bg = new LocalBackground(looks, clearBy(pts, times, size));
    const learned = learn(looks, bg, pickExamples(pts, times, taps, round === 0 ? 9 : 13), rx * 1.25 + 2, ry * 1.25 + 2, noise, shape);
    if (!learned) return result;
    const t = learned.template;
    const shifted: Known[] = pts.map((p) => ({ i: p.i, x: p.x + learned.dx, y: p.y + learned.dy }));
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

    const layers: Layer[] = Array.from({ length: n }, () => []);
    const visit = (i: number, x: number, y: number, r: number, vx: number, vy: number): Match | null => {
      const tap = taps.find((p) => p.i === i);
      if (x < -5 || y < -5 || x > w + 5 || y > h + 5) return null;
      const f = exposure * dt;
      const tt = smear(centred, vx * f, vy * f);
      // Ein Finger trifft selten genau die Mitte: Das Objekt darf bis zu einer guten halben Größe daneben liegen
      const reach = tap ? Math.min(22, Math.ceil(4 + 0.6 * size)) : r;
      matcher.load(looks[i]!, bg, tt, tap?.x ?? x, tap?.y ?? y, reach);
      let found = matcher.search(reach, 4, LEAST).map((m) => matcher.refine(m));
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
    for (const dir of [-1, 1] as const) outward(dir, dir < 0 ? lo : hi, layers, visit, times, dt, n, (seed.hints ?? []).filter((p) => round === 0 || (p.q ?? 0) > 0.6));

    const opts = { ...solverFor(w, h), noise: 0.8, gapCost: 3, gap: 1, start: 0.5 };
    const path = solvePath(layers, times, opts);
    if (!path) return result;
    const points = Array.from(path.pick, (k, i): TrackPoint | null => {
      if (k < 0) return null;
      const s = layers[i]![k]!;
      if (s.m.seen < 0.45 && s.worth < 10) return null; // weitgehend verdeckt: Mitte wäre unsicher
      return { i, x: s.m.x, y: s.m.y, q: Math.max(0, Math.min(1, s.m.q)) };
    });
    const good = points.filter((p): p is TrackPoint => p !== null);
    if (good.length < 3) return result;
    shape = centred;
    result = { points, rx, ry, template: centred, smear: exposure, quality: quantile(good.map((p) => p.q), 0.4) };
    pts = good;
    [rx, ry] = extent(centred);
  }
  if (result) dropWeakEnds(result, taps, times);
  if (result) secondLook(looks, noise, result, [...seed.points, ...(seed.hints ?? [])], times);
  return result;
}

/** Entfernt an beiden Enden schlecht passende Stellen, außer sie setzen die Kurve genau fort (Hand vor dem Wurf). */
function dropWeakEnds(track: Track, taps: readonly Known[], times: ArrayLike<number>): void {
  const all = track.points.filter((p): p is TrackPoint => p !== null);
  const strong = (p: TrackPoint): boolean => p.q > 0.55 * track.quality || taps.some((t) => t.i === p.i);
  const lo = all.findIndex(strong);
  let hi = all.length - 1;
  while (hi > lo && !strong(all[hi]!)) hi--;
  if (lo < 0) return;
  const keep = new Set(alongCurve(all.slice(lo, hi + 1), all, times, Math.min(track.rx, track.ry)).map((p) => p.i));
  for (const p of all) if (!keep.has(p.i)) track.points[p.i] = null;
}

/**
 * Vor einem anderen Hintergrund kann ein Objekt ganz anders wirken (schwarzer Ball vor dunkler Tafel). Liegen dort
 * bewegte Flecken genau auf der Fortsetzung der Kurve, bekommt dieses Stück ein eigenes Aussehen. Weil dessen Mitte
 * leicht versetzt sein kann, wird es an die Kurve angeschlossen.
 */
function secondLook(looks: readonly Look[], noise: number, track: Track, spare: readonly Known[], times: Float64Array): void {
  const good = track.points.filter((p): p is TrackPoint => p !== null);
  const size = Math.max(track.rx, track.ry);
  const extra = alongCurve(good, spare.filter((p) => !track.points[p.i]), times, Math.min(track.rx, track.ry)).filter((p) => !track.points[p.i]);
  for (const dir of [-1, 1] as const) {
    const edge = dir < 0 ? good[0]! : good[good.length - 1]!;
    const part = extra.filter((p) => dir * (p.i - edge.i) > 0);
    if (part.length < 4) continue;
    const all = [...good, ...part].sort((a, b) => a.i - b.i);
    const bg = new LocalBackground(looks, clearBy(all, times, size));
    const learned = learn(looks, bg, pickExamples(part, times, [], 9), track.rx * 1.25 + 2, track.ry * 1.25 + 2, noise, track.template);
    if (!learned) continue;
    const t = recentre(learned.template, learned.dx, learned.dy);
    const at = interpolator(part, times);
    const matcher = new Matcher(noise);
    const found: TrackPoint[] = [];
    for (let i = part[0]!.i; i <= part[part.length - 1]!.i; i++) {
      const p = at(i)!;
      const a = at(Math.max(part[0]!.i, i - 1))!;
      const b = at(Math.min(part[part.length - 1]!.i, i + 1))!;
      matcher.load(looks[i]!, bg, smear(t, ((b.x - a.x) / 2) * track.smear, ((b.y - a.y) / 2) * track.smear), p.x + learned.dx, p.y + learned.dy, 4);
      const m = matcher.search(4, 1, 0.4)[0];
      if (!m) continue;
      const f = matcher.refine(m);
      if (f.q > 0.5 && f.seen > 0.45) found.push({ i, x: f.x, y: f.y, q: 0.8 * Math.min(1, f.q) });
    }
    if (found.length < 4) continue;
    const trail = dir < 0 ? good.slice(0, 8).reverse() : good.slice(-8);
    const next = (dir < 0 ? [...found].reverse() : found).slice(0, 5).flatMap((p) => {
      const e = predict(trail, times, p.i);
      return e.sure ? [{ dx: p.x - e.x, dy: p.y - e.y }] : [];
    });
    if (next.length < 2) continue;
    const dx = median(next.map((d) => d.dx));
    const dy = median(next.map((d) => d.dy));
    if (Math.hypot(dx, dy) > size) continue;
    for (const p of found) track.points[p.i] = { ...p, x: p.x - dx, y: p.y - dy };
  }
}

/**
 * Verlängert die bekannte Bahn um Hinweise, die genau auf ihrer Fortsetzung liegen. So gehört ein Ball vor der
 * dunklen Tafel und vor der hellen Wand zusammen, auch wenn er dort verschieden aussieht.
 */
function alongCurve(points: readonly Known[], hints: readonly Known[], times: ArrayLike<number>, size: number): Known[] {
  if (points.length < 5 || hints.length === 0) return [...points];
  const out = [...points].sort((a, b) => a.i - b.i);
  for (const dir of [-1, 1] as const) {
    const ordered = [...hints].sort((a, b) => dir * (a.i - b.i));
    const trail = (dir > 0 ? out.slice(-8) : out.slice(0, 8).reverse()).map((p) => ({ ...p }));
    let edge = trail[trail.length - 1]!;
    for (const h of ordered) {
      if (dir * (h.i - edge.i) <= 0) continue;
      const p = predict(trail, times, h.i);
      const d = Math.abs(times[h.i]! - times[edge.i]!);
      if (!p.sure || d > 0.4) break;
      if (Math.hypot(h.x - p.x, h.y - p.y) > 1.5 + 0.2 * size + 0.06 * Math.hypot(p.vx, p.vy) * d) continue;
      edge = { i: h.i, x: h.x, y: h.y };
      trail.push(edge);
      out.push(edge);
    }
    out.sort((a, b) => a.i - b.i);
  }
  return out;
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
  layers: Layer[],
  visit: (i: number, x: number, y: number, r: number, vx: number, vy: number) => Match | null,
  times: Float64Array,
  dt: number,
  n: number,
  hints: readonly Known[],
): void {
  const trail: Known[] = [];
  for (let i = from; i >= 0 && i < n && trail.length < 8; i -= dir) {
    const best = layers[i]![0];
    if (best && best.m.q > 0.4) trail.push({ i, x: best.x, y: best.y });
  }
  trail.reverse();
  let missed = 0;
  for (let i = from + dir; i >= 0 && i < n; i += dir) {
    const b = trail[trail.length - 1];
    if (!b) return;
    const p = predict(trail, times, i);
    const d = times[i]! - times[b.i]!;
    const far = Math.hypot(p.vx, p.vy) * Math.abs(d);
    const r = Math.min(22, Math.ceil(4 + (p.sure ? 0.15 : 0.45) * far + 2 * missed));
    let m = visit(i, p.x, p.y, r, p.vx, p.vy);
    if ((!m || m.q < 0.45) && far > 2 && missed < 3) {
      // Aufprall oder Stoß: eine oder beide Richtungen kehren sich um, mit passender Unschärfe suchen
      let keep = layers[i]!;
      const { vx, vy } = p;
      const turns: [number, number][] = [[-vx, -vy]];
      if (Math.abs(vx) > 0.25 * Math.abs(vy) && Math.abs(vy) > 0.25 * Math.abs(vx)) turns.push([vx, -vy], [-vx, vy]);
      for (const [tx, ty] of turns) {
        const k = visit(i, b.x + 1.15 * tx * d, b.y + 1.15 * ty * d, Math.min(24, Math.ceil(4 + 0.7 * far)), 1.2 * tx, 1.2 * ty);
        if (k && k.q > (m?.q ?? 0) + 0.1) {
          m = k;
          keep = layers[i]!;
        }
      }
      layers[i] = keep;
    }
    // Genau an der vorhergesagten Stelle genügt eine schwächere Ähnlichkeit (dunkles Objekt vor dunkler Tafel)
    const spot = p.sure ? layers[i]!.find((c) => Math.hypot(c.x - p.x, c.y - p.y) < 1.5 + 0.3 * missed) : undefined;
    if (spot && (!m || spot.m.q > m.q - 0.3)) m = spot.m;
    if (m && (m === spot?.m || m.q > Math.min(0.75, 0.3 + 0.05 * missed))) {
      trail.push({ i, x: m.x, y: m.y });
      missed = 0;
      continue;
    }
    // Passt das Aussehen nicht (anderer Hintergrund, Schatten), liegt aber genau dort ein bewegter Fleck?
    const h = hints.find((q) => q.i === i && Math.hypot(q.x - p.x, q.y - p.y) < 3 + 0.2 * far);
    if (h && missed < (p.sure && h.q ? 9 : 2)) {
      // Hinweis aus einer anderen, schon geprüften Bahn: Er liegt genau auf der Verlängerung und zählt fast voll
      const q = p.sure && h.q ? Math.max(0.35, h.q) : 0.35;
      layers[i]!.push({ x: h.x, y: h.y, worth: q, m: { x: h.x, y: h.y, q, seen: 1 } });
      trail.push({ i, x: h.x, y: h.y });
      missed = 0;
    } else if (++missed * dt > 0.35) return;
  }
}

/** Nächste Lage aus den letzten Punkten: mit gleichmäßiger Beschleunigung, wenn sie gut dazu passen */
function predict(trail: readonly Known[], times: ArrayLike<number>, i: number): { x: number; y: number; vx: number; vy: number; sure: boolean } {
  const b = trail[trail.length - 1]!;
  const t0 = times[b.i]!;
  const d = times[i]! - t0;
  const a = trail[Math.max(0, trail.length - 4)]!;
  const span = t0 - times[a.i]!;
  const vx = span ? (b.x - a.x) / span : 0;
  const vy = span ? (b.y - a.y) / span : 0;
  // Möglichst viele Punkte nehmen, aber nicht über einen Knick hinweg
  for (let count = Math.min(8, trail.length); count >= 5; count--) {
    const last = trail.slice(-count);
    const t = last.map((p) => times[p.i]! - t0);
    const fx = parabola(t, last.map((p) => p.x));
    const fy = parabola(t, last.map((p) => p.y));
    const reachBack = Math.abs(t[0]!);
    if (fx && fy && Math.max(fx.off, fy.off) < 0.8 && Math.abs(d) < 1.2 * reachBack)
      return {
        x: fx.c + fx.b * d + fx.a * d * d,
        y: fy.c + fy.b * d + fy.a * d * d,
        vx: fx.b + 2 * fx.a * d,
        vy: fy.b + 2 * fy.a * d,
        sure: true,
      };
  }
  return { x: b.x + vx * d, y: b.y + vy * d, vx, vy, sure: false };
}

function parabola(t: number[], v: number[]): { a: number; b: number; c: number; off: number } | null {
  const s = [0, 0, 0, 0, 0];
  const r = [0, 0, 0];
  // Zeit auf die Größenordnung 1 bringen, sonst wird das Gleichungssystem ungenau
  const k = 1 / Math.max(1e-9, Math.abs(t[0]!));
  for (const [i, x] of t.entries()) {
    const u = x * k;
    for (let q = 0; q < 5; q++) s[q]! += u ** q;
    for (let q = 0; q < 3; q++) r[q]! += v[i]! * u ** q;
  }
  const f = solveLinear([[s[0]!, s[1]!, s[2]!], [s[1]!, s[2]!, s[3]!], [s[2]!, s[3]!, s[4]!]], r);
  if (!f) return null;
  const off = Math.max(...t.map((x, i) => Math.abs(f[0]! + f[1]! * x * k + f[2]! * x * x * k * k - v[i]!)));
  return { a: f[2]! * k * k, b: f[1]! * k, c: f[0]!, off };
}

function merge(a: readonly Known[], taps: readonly Known[]): Known[] {
  const fixed = new Set(taps.map((t) => t.i));
  return [...a.filter((p) => !fixed.has(p.i)), ...taps].sort((p, q) => p.i - q.i);
}

/** Lernbeispiele: möglichst langsam (scharf), über den Clip verteilt; Tipps immer dabei */
function pickExamples(all: readonly Known[], times: ArrayLike<number>, taps: readonly Known[], count: number): Known[] {
  // Stellen, die deutlich schlechter passen als die meisten, gehören vielleicht zu etwas anderem
  const least = 0.85 * quantile(all.map((p) => p.q ?? 1), 0.6);
  // — außer sie liegen genau auf der Fortsetzung der Kurve: dann ist nur der Hintergrund ein anderer.
  let pts = alongCurve(all.filter((p) => (p.q ?? 1) >= least), all.filter((p) => (p.q ?? 1) < least), times, 5);
  const speedOf = (_: Known, k: number): number => {
    const a = pts[Math.max(0, k - 1)]!;
    const b = pts[Math.min(pts.length - 1, k + 1)]!;
    return Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1e-6, times[b.i]! - times[a.i]!);
  };
  let speed = pts.map(speedOf);
  // In verwischten Bildern steckt der Hintergrund mit im Objekt: die schnellsten weglassen, wenn genug übrig sind
  const calm = quantile(speed, 0.6);
  const slow = pts.filter((_, k) => speed[k]! <= calm);
  if (slow.length >= 6 && calm < 0.75 * Math.max(...speed)) {
    speed = speed.filter((v) => v <= calm);
    pts = slow;
  }
  if (pts.length <= count) return merge(pts, taps);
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
