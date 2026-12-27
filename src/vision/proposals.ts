// Welche Bahnen gibt es im Clip, und welche davon ist wohl der Versuch?

import { median, quantile, robustSigma } from '../core/math.ts';
import type { Blob, Host } from './blobs.ts';
import type { Track } from './follow.ts';
import { solvePath, solverFor, type Spot } from './path-solver.ts';

export interface Proposal {
  /** je Schicht der Fleck oder null */
  blobs: (Blob | null)[];
  /** ganze Bahn, aus der dieses einheitliche Stück stammt */
  path: (Blob | null)[];
  first: number;
  last: number;
  /** 0…1: Wie sehr sieht das nach dem Versuchsobjekt aus? */
  rating: number;
  parts: Record<string, number>;
}

const bump = (v: number, lo: number, hi: number): number => Math.max(0, Math.min(1, (v - lo) / (hi - lo)));

/**
 * Erst nur mit freien Flecken suchen. Gibt es große bewegte Flächen (Personen), zusätzlich mit deren
 * einfarbigen Stücken: Das Objekt könnte davor vorbeilaufen.
 */
export function findProposals(layers: Blob[][], times: ArrayLike<number>, w: number, h: number): Proposal[] {
  const outer = search(layers.map((l) => l.filter((b) => !b.inside)), times, w, h, 5);
  if (!layers.some((l) => l.some((b) => b.inside))) return outer;
  const inner = search(layers, times, w, h, 9).filter((p) => p.blobs.some((b) => b?.inside));
  return [...outer, ...inner].sort((a, b) => b.rating - a.rating);
}

function search(layers: Blob[][], times: ArrayLike<number>, w: number, h: number, max: number): Proposal[] {
  const opts = solverFor(w, h);
  const image = w * h;
  const spots: (Spot & { blob: Blob })[][] = layers.map((l) =>
    l.map((b) => ({
      blob: b,
      x: b.x,
      y: b.y,
      worth:
        (0.35 + 0.65 * bump(b.strength, 3, 9)) *
        (b.edge ? 0.6 : 1) *
        (b.inside ? 0.55 : 1) *
        (1 - 0.6 * bump(b.area / image, 0.015, 0.06)),
      size: Math.sqrt(b.area),
      cy: b.cy,
      cb: b.cb,
      cr: b.cr,
    })),
  );
  const out: Proposal[] = [];
  for (let k = 0; k < max; k++) {
    const p = solvePath(spots, times, opts);
    if (!p || p.score < 1.5) break;
    const blobs = Array.from(p.pick, (m, i) => (m >= 0 ? spots[i]![m]!.blob : null));
    for (const [i, m] of p.pick.entries()) if (m >= 0) spots[i]!.splice(m, 1);
    for (const part of sameThing(blobs)) {
      const r = rate(part, times, w, h);
      if (r) out.push({ ...r, path: blobs });
    }
  }
  return out.sort((a, b) => b.rating - a.rating);
}

/**
 * Eine gefundene Bahn kann von einem Ding auf ein anderes übergehen (Hand → Ball). Deshalb wird sie nach
 * Größe und Farbe in einheitliche Stücke zerlegt; die genaue Verfolgung ergänzt später den Rest.
 */
function sameThing(blobs: (Blob | null)[]): (Blob | null)[][] {
  interface Group {
    size: number;
    y: number;
    b: number;
    r: number;
    n: number;
    list: (Blob | null)[];
  }
  const groups: Group[] = [];
  let last: Group | null = null;
  const off = (g: Group, b: Blob): number =>
    Math.hypot((Math.log(b.area) / 2 - g.size) / 0.3, (b.cy - g.y) / 40, (b.cb - g.b) / 13, (b.cr - g.r) / 13);
  for (const [i, b] of blobs.entries()) {
    if (!b) continue;
    let g: Group | null = last && off(last, b) < 1.15 ? last : null;
    if (!g) for (const q of groups) if (off(q, b) < 1 && (!g || off(q, b) < off(g, b))) g = q;
    if (!g) {
      g = { size: Math.log(b.area) / 2, y: b.cy, b: b.cb, r: b.cr, n: 0, list: blobs.map(() => null) };
      groups.push(g);
    }
    g.n++;
    const f = 1 / Math.min(g.n, 8);
    g.size += (Math.log(b.area) / 2 - g.size) * f;
    g.y += (b.cy - g.y) * f;
    g.b += (b.cb - g.b) * f;
    g.r += (b.cr - g.r) * f;
    g.list[i] = b;
    last = g;
  }
  return groups.filter((g) => g.n >= 4).map((g) => g.list);
}

interface Course {
  /** Nummern der Bilder mit Lage, aufsteigend */
  at: number[];
  xs: number[];
  ys: number[];
  /** Fläche in Bildpunkten */
  area: number;
}

/** Eigenschaften, die nur vom Verlauf der Bahn abhängen */
function courseParts(c: Course, times: ArrayLike<number>, w: number, h: number): Record<string, number> {
  const { at, xs, ys } = c;
  const travel = Math.hypot(spread(xs), spread(ys));
  // Knicke: Abweichung jedes Punkts von der Parabel durch die drei davor
  const bends: number[] = [];
  for (let k = 3; k < at.length; k++) {
    const four = [k - 3, k - 2, k - 1, k];
    const t = four.map((q) => times[at[q]!]!);
    bends.push(Math.hypot(fourth(t, four.map((q) => xs[q]!)), fourth(t, four.map((q) => ys[q]!))));
  }
  const step = median(xs.slice(1).map((x, k) => Math.hypot(x - xs[k]!, ys[k + 1]! - ys[k]!)));
  return {
    weg: need(bump(travel, 0.05 * h, 0.35 * h), 0.05),
    dauer: need(bump(times[at[at.length - 1]!]! - times[at[0]!]!, 0.12, 0.4), 0.1),
    dicht: need(at.length / (at[at.length - 1]! - at[0]! + 1), 0.3),
    glatt: need(1 - bump(median(bends) / (1.5 + 0.35 * step), 0.4, 2.5), 0.25),
    klein: need(1 - bump(c.area / (w * h), 0.008, 0.05), 0.15),
    ganz: need(bump(travel / Math.sqrt(c.area), 0.8, 4), 0.1),
  };
}

const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
const need = (v: number, floor: number): number => floor + (1 - floor) * v;
const product = (parts: Record<string, number>): number => Object.values(parts).reduce((a, b) => a * b, 1);

function rate(blobs: (Blob | null)[], times: ArrayLike<number>, w: number, h: number): Proposal | null {
  const at = blobs.flatMap((b, i) => (b ? [i] : []));
  if (at.length < 4) return null;
  const list = at.map((i) => blobs[i]!);
  const xs = list.map((b) => b.x);
  const ys = list.map((b) => b.y);
  const share = (f: (b: Blob) => boolean): number => list.filter(f).length / list.length;
  const color = Math.hypot(
    robustSigma(list.map((b) => b.cb)),
    robustSigma(list.map((b) => b.cr)),
    robustSigma(list.map((b) => b.cy)) / 3,
  );
  const course = courseParts({ at, xs, ys, area: median(list.map((b) => b.area)) }, times, w, h);
  const parts = {
    ...course,
    // Kurze Stücke dürfen mitspielen: Die genaue Verfolgung verlängert sie noch.
    weg: need(course.weg!, 0.3),
    dauer: need(course.dauer!, 0.5),
    ganz: need(course.ganz!, 0.3),
    dicht: need(course.dicht!, 0.6),
    gleich: need(1 - bump(robustSigma(list.map((b) => Math.log(b.area))), 0.12, 0.7), 0.4),
    farbe: need(1 - bump(color, 2.5, 16), 0.4),
    voll: need(bump(median(list.map((b) => b.area / Math.max(12, (b.box[2] - b.box[0]) * (b.box[3] - b.box[1])))), 0.25, 0.6), 0.4),
    klar: need(bump(median(list.map((b) => b.strength)), 3.5, 8), 0.5),
    rand: need(1 - bump(share((b) => b.edge), 0.1, 0.7), 0.25),
    eigen: ownWay(at, xs, ys, blobs.map((b) => (b?.host ? [b.host] : [])), h),
  };
  return { blobs, path: blobs, first: at[0]!, last: at[at.length - 1]!, rating: product(parts), parts };
}

/** Bewertung nach der genauen Verfolgung */
export function rateTrack(t: Track, layers: Blob[][], times: ArrayLike<number>, w: number, h: number): { rating: number; parts: Record<string, number> } {
  const at = t.points.flatMap((p, i) => (p ? [i] : []));
  if (at.length < 4) return { rating: 0, parts: {} };
  const xs = at.map((i) => t.points[i]!.x);
  const ys = at.map((i) => t.points[i]!.y);
  let area = 0;
  for (const a of t.template.a) area += a;
  const nearEdge = at.filter((_, k) => xs[k]! < 3 || ys[k]! < 3 || xs[k]! > w - 3 || ys[k]! > h - 3).length / at.length;
  const parts = {
    ...courseParts({ at, xs, ys, area }, times, w, h),
    treu: need(bump(t.quality, 0.35, 0.85), 0.1),
    rand: need(1 - bump(nearEdge, 0.1, 0.7), 0.25),
    eigen: ownWay(at, xs, ys, layers.map(bigOnes), h),
    heil: need(Math.min(...[at, [...at].reverse()].map((a) => wholeEnd(a, t, times, w, h))), 0.55),
  };
  return { rating: product(parts), parts };
}

/**
 * Endet die Bahn mitten im Bild in voller Fahrt, obwohl das Video weitergeht? Dann fehlt wahrscheinlich ein Stück.
 * `at` beginnt mit dem Ende, um das es geht. Ergebnis 1 = in Ordnung, 0 = abgerissen.
 */
function wholeEnd(at: number[], t: Track, times: ArrayLike<number>, w: number, h: number): number {
  const n = t.points.length;
  const last = at[0]!;
  const rest = at.length > 1 && at[1]! < last ? times[n - 1]! - times[last]! : times[last]! - times[0]!;
  const speed = (k: number): number => {
    const p = t.points[at[k]!]!;
    const q = t.points[at[Math.min(at.length - 1, k + 3)]!]!;
    return Math.hypot(p.x - q.x, p.y - q.y) / Math.max(1e-6, Math.abs(times[at[k]!]! - times[at[Math.min(at.length - 1, k + 3)]!]!));
  };
  const v = speed(0);
  const top = quantile(at.slice(0, -3).map((_, k) => speed(k)), 0.9);
  if (rest < 0.12 || v < 0.15 * h) return 1;
  const p = t.points[last]!;
  const margin = Math.max(t.rx, t.ry) + 0.06 * v;
  if (p.x < margin || p.y < margin || p.x > w - margin || p.y > h - margin) return 1;
  return 1 - bump(v / top, 0.35, 0.6);
}

const bigOnes = (l: Blob[]): Host[] => {
  const out: Host[] = [];
  for (const b of l) if (b.host && !out.some((o) => o.x === b.host!.x && o.y === b.host!.y)) out.push(b.host);
  return out;
};

/**
 * Teile einer Person bewegen sich mit ihr mit, das Versuchsobjekt geht eigene Wege.
 * Verglichen wird nur in Bildern, in denen die Stelle innerhalb einer großen bewegten Fläche liegt.
 */
function ownWay(at: number[], xs: number[], ys: number[], hosts: Host[][], h: number): number {
  const rx: number[] = [];
  const ry: number[] = [];
  for (const [k, i] of at.entries()) {
    const x = xs[k]!;
    const y = ys[k]!;
    const b = hosts[i]!.find((q) => x > q.box[0] - 3 && x < q.box[2] + 3 && y > q.box[1] - 3 && y < q.box[3] + 3);
    if (!b) continue;
    rx.push(x - b.x);
    ry.push(y - b.y);
  }
  if (rx.length < 4) return 1;
  const range = (v: number[]): number => quantile(v, 0.95) - quantile(v, 0.05);
  const free = 1 - bump(rx.length / at.length, 0.3, 1);
  return need(Math.max(free, bump(Math.hypot(range(rx), range(ry)), 0.1 * h, 0.35 * h)), 0.06);
}

/** Abstand des vierten Punkts von der Parabel durch die drei davor, auf einen Schritt normiert */
function fourth(t: number[], v: number[]): number {
  let p = 0;
  let norm = 1;
  for (let i = 0; i < 3; i++) {
    let l = 1;
    for (let j = 0; j < 3; j++) if (j !== i) l *= (t[3]! - t[j]!) / (t[i]! - t[j]!);
    p += l * v[i]!;
    norm += l * l;
  }
  return (v[3]! - p) / Math.sqrt(norm);
}
