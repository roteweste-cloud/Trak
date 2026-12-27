// Kurven eines Diagramms: Woher kommen sie, was zeigen sie, auf welche Achse gehören sie?

import { computed } from '@preact/signals';
import type { Motion } from '../physics/motion.ts';
import { active, bodies, charts, film, motions, past, pastMotions, zero, type Series } from '../state/app.ts';
import { curveOf, diagramsOf, valueOf, type Diagram, type Point } from './diagrams.ts';
import { metresPerPixel } from '../physics/scale.ts';
import { scale } from '../state/app.ts';

export interface Resolved {
  key: string;
  name: string;
  /** frühere Messung */
  past: boolean;
  m: Motion;
  d: Diagram;
  /** Zeitversatz: Alle Objekte eines Videos haben denselben Nullpunkt der Zeit */
  shift: number;
  /** erster gezeigter Zeitpunkt: vor dem Start liegt ein ruhendes Objekt schon da (v = 0) */
  from: number;
  shape: number;
  lines: Point[][];
  dots: Point[];
  at(t: number): number | null;
}

/** t = 0: Beginn der ersten Bewegung im Video */
export const zeroTime = computed(() => Math.min(...motions.value.flatMap((m) => (m ? [m.start] : []))));

/** Nullhöhe in Metern (y nach oben, Ursprung oben links) */
export const zeroHeight = computed(() => {
  const k = metresPerPixel(scale.value) ?? 1;
  if (zero.value !== null) return -zero.value * k;
  return Math.min(...motions.value.flatMap((m) => (m ? [lowest(m)] : [])));
});

const lows = new WeakMap<Motion, number>();
function lowest(m: Motion): number {
  let v = lows.get(m);
  if (v === undefined) {
    v = Infinity;
    for (let i = 0; i <= 200; i++) v = Math.min(v, m.place((m.to * i) / 200)?.y ?? Infinity);
    lows.set(m, v);
  }
  return v;
}

export const objectName = (k: number): string => `Objekt ${k + 1}`;

export function resolve(s: Series): Resolved | null {
  const mine = typeof s.of === 'number';
  const m = mine ? motions.value[s.of as number] : pastMotions.value.get(s.of as string);
  if (!m) return null;
  const old = mine ? null : past.value.find((p) => p.id === s.of)!;
  const d = diagramsOf(m, true).find((q) => q.id === s.id);
  if (!d) return null;
  const mass = mine ? bodies.value[s.of as number]!.mass : old!.bodies[0]!.mass;
  const level = mine ? zeroHeight.value : lowest(m);
  if (d.needsMass && !mass) return null;
  const ctx = { mass: mass ?? 1, level };
  const shift = mine ? m.start - zeroTime.value : 0;
  const from = shift > 0 && rested(s.of as number, m) ? 0 : shift;
  // Was in Ruhe gilt: Bewegungsgrößen sind 0, Ort und Höhe wie beim Start
  const still = d.order > 0 || d.needsMass === 'kin' || d.needsMass === 'p' ? 0 : valueOf(m, d.needsMass === 'sum' ? { ...d, needsMass: 'pot' } : d, 0, ctx);
  const rest: Point[][] = from < shift && still !== null && d.id !== 'y-x' ? [[{ t: 0, v: still }, { t: shift, v: still }]] : [];
  const c = cached(m, d, ctx, shift, rest);
  return {
    key: `${s.of}:${s.id}`,
    name: mine ? objectName(s.of as number) : old!.name,
    past: !mine,
    m,
    d,
    shift,
    shape: mine ? (s.of as number) : 1 + (past.value.indexOf(old!) % 3),
    lines: c.lines,
    dots: c.dots,
    from,
    at: (t) => (rest.length && t < shift ? still : valueOf(m, d, t - shift, ctx)),
  };
}

/** War das Objekt zwischen Beginn der Zeitmessung und seinem Start schon zu sehen? */
function rested(k: number, m: Motion): boolean {
  const b = bodies.value[k];
  const times = film.value?.times;
  if (!b || !times) return false;
  let seen = 0;
  let all = 0;
  times.forEach((t, i) => {
    if (t < zeroTime.value || t > m.start) return;
    all++;
    if (!Number.isNaN(b.track.x[i]!)) seen++;
  });
  return all > 2 && seen > 0.5 * all;
}

/** Kurven neu zu rechnen lohnt nur, wenn sich die Bewegung geändert hat. */
const cache = new WeakMap<Motion, Map<string, { lines: Point[][]; dots: Point[] }>>();
function cached(m: Motion, d: Diagram, ctx: { mass: number; level: number }, shift: number, rest: Point[][]): { lines: Point[][]; dots: Point[] } {
  let all = cache.get(m);
  if (!all) cache.set(m, (all = new Map()));
  const key = `${d.id}:${shift}:${rest.length}` + (d.needsMass ? `:${ctx.mass}:${ctx.level}` : '');
  let c = all.get(key);
  if (!c) {
    c = curveOf(m, d, ctx);
    const move = (p: Point): Point => ({ t: p.t + shift, v: p.v });
    if (shift && d.id !== 'y-x') c = { lines: [...rest, ...c.lines.map((l) => l.map(move))], dots: c.dots.map(move) };
    all.set(key, c);
  }
  return c;
}

/** Was Trak von sich aus zeigt */
export function usualCharts(m: Motion, k = active.value): [Series[], Series[]] {
  const [a, b] = m.kind === 'wurf' ? ['x-t', 'y-t'] : ['s-t', 'v-t'];
  return [[{ of: k, id: a! }], [{ of: k, id: b! }]];
}

export function chartsNow(): [Series[], Series[]] {
  const m = motions.value[active.value];
  return charts.value ?? (m ? usualCharts(m) : [[], []]);
}

/** Kurve in ein Diagramm legen oder herausnehmen. Höchstens zwei verschiedene Einheiten passen hinein. */
export function toggleSeries(where: 0 | 1, s: Series): void {
  const now = chartsNow();
  const list = now[where];
  const same = (q: Series): boolean => q.of === s.of && q.id === s.id;
  let next = list.some(same) ? list.filter((q) => !same(q)) : [...list, s];
  // Die Bahnkurve y-x hat eine andere waagerechte Achse und steht für sich
  if (next.length > list.length) next = next.filter((q) => (q.id === 'y-x') === (s.id === 'y-x'));
  const unit = (q: Series): string => resolve(q)?.d.unit ?? '';
  while (new Set(next.map(unit)).size > 2) next = next.filter((q) => unit(q) !== unit(next[0]!));
  if (!next.length) return;
  charts.value = where === 0 ? [next, now[1]] : [now[0], next];
}

