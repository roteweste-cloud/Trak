// Welche Diagramme gibt es zu einer Bewegung, und was steht darin?

import { fitPolynomial } from '../physics/fit.ts';
import { rawVelocity, sample, type Channel, type Motion } from '../physics/motion.ts';
import { energiesAt, momentumAt } from '../physics/energy.ts';
import { fmt, fmt3 } from '../core/format.ts';

export type Point = { t: number; v: number };

export interface Diagram {
  id: string;
  /** Name wie im Unterricht: s-t, v-t … */
  name: string;
  /** Formelzeichen mit Index */
  symbol: [string, string?];
  color: string;
  order: 0 | 1 | 2;
  channel: number;
  unit: string;
  /** Energie und Impuls gibt es erst mit einer Masse */
  needsMass?: 'kin' | 'pot' | 'sum' | 'p';
}

/** Masse in kg und Nullhöhe in m */
export interface Setting {
  mass: number;
  level: number;
}

/** Energie und Impuls, nur mit Maßstab in Metern */
function heavy(m: Motion): Diagram[] {
  if (m.unit !== 'm') return [];
  const e = (id: string, part: string, color: string, needsMass: Diagram['needsMass']): Diagram => ({
    id,
    name: 'E-t',
    symbol: ['E', part],
    color,
    order: 0,
    channel: 0,
    unit: 'J',
    needsMass,
  });
  return [
    e('ekin', 'kin', 'sky', 'kin'),
    e('epot', 'pot', 'violet', 'pot'),
    e('eges', 'ges', 'magenta', 'sum'),
    { id: 'p-t', name: 'p-t', symbol: ['p'], color: 'teal', order: 0, channel: 0, unit: 'kg·m/s', needsMass: 'p' },
  ];
}

export function diagramsOf(m: Motion, accel = false): Diagram[] {
  return accel ? [...basic(m, true), ...heavy(m)] : basic(m, false);
}

function basic(m: Motion, accel: boolean): Diagram[] {
  const len = m.unit === 'm' ? 'm' : 'px';
  const units = [len, `${len}/s`, `${len}/s²`] as const;
  const make = (id: string, symbol: Diagram['symbol'], color: string, order: 0 | 1 | 2, channel: number): Diagram => ({
    id,
    name: id,
    symbol,
    color,
    order,
    channel,
    unit: units[order],
  });
  if (m.kind !== 'wurf') {
    const list = [make('s-t', ['s'], 'teal', 0, 0), make('v-t', ['v'], 'sky', 1, 0)];
    if (accel) list.push(make('a-t', ['a'], 'orange', 2, 0));
    return list;
  }
  const list = [
    make('x-t', ['x'], 'teal', 0, 0),
    make('y-t', ['y'], 'teal', 0, 1),
    make('vx-t', ['v', 'x'], 'sky', 1, 0),
    make('vy-t', ['v', 'y'], 'sky', 1, 1),
  ];
  if (accel) list.push(make('ax-t', ['a', 'x'], 'orange', 2, 0), make('ay-t', ['a', 'y'], 'orange', 2, 1));
  list.push({ id: 'y-x', name: 'y-x', symbol: ['y'], color: 'teal', order: 0, channel: 1, unit: len });
  return list;
}

export const channelOf = (m: Motion, d: Diagram): Channel => m.channels[Math.min(d.channel, m.channels.length - 1)]!;

/** Wert der Größe zur Zeit t (0 = Beginn der Bewegung) */
export function valueOf(m: Motion, d: Diagram, t: number, s?: Setting): number | null {
  if (d.needsMass === 'p') return momentumAt(m, t, s!.mass);
  if (d.needsMass) return energiesAt(m, t, s!.mass, s!.level)?.[d.needsMass] ?? null;
  return channelOf(m, d).at(t, d.order);
}

export function curveOf(m: Motion, d: Diagram, s?: Setting): { lines: Point[][]; dots: Point[] } {
  if (d.needsMass) {
    const lines = sample(m, m.channels[0]!, 0).map((part) => part.map(({ t }) => ({ t, v: valueOf(m, d, t, s) ?? 0 })));
    return { lines, dots: [] };
  }
  const c = channelOf(m, d);
  if (d.id === 'y-x') {
    const x = m.channels[0]!;
    return {
      lines: sample(m, c, 0).map((part) => part.map((q) => ({ t: x.at(q.t) ?? 0, v: q.v }))),
      dots: c.raw.map((v, i) => ({ t: x.raw[i]!, v })),
    };
  }
  return {
    lines: sample(m, c, d.order),
    // Beschleunigung einzelner Bilder rauscht zu stark, dort gibt es nur die Linie
    dots: d.order === 0 ? m.t.map((t, i) => ({ t, v: c.raw[i]! })) : d.order === 1 ? rawVelocity(m, c) : [],
  };
}

export type FitKind = 'gerade' | 'parabel';

export interface FitResult {
  kind: FitKind;
  line: Point[];
  /** wichtigster Wert mit Bedeutung, z. B. a = 9,81 m/s² */
  main: { symbol: [string, string?]; text: string } | null;
  formula: string;
}

/** Vorzahl in einer Formel: zwei Nachkommastellen genügen */
const coef = (v: number): string => fmt(v, Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 20 ? 1 : 2);
const signed = (v: number): string => (Math.abs(v) < 0.005 ? '' : ` ${v < 0 ? '−' : '+'} ${coef(Math.abs(v))}`);

/** Ausgleichskurve durch die Punkte des Abschnitts, in dem der Zeiger steht */
export function fitAt(m: Motion, d: Diagram, t: number, kind: FitKind): FitResult | null {
  if (d.needsMass || d.order > 1 || d.id === 'y-x') return null;
  const ph = m.phases.find((p) => t <= p.to + 1e-9) ?? m.phases[m.phases.length - 1]!;
  const { dots } = curveOf(m, d);
  const inside = dots.filter((p) => p.t >= ph.from - 1e-9 && p.t <= ph.to + 1e-9);
  const f = fitPolynomial(inside.map((p) => p.t), inside.map((p) => p.v), kind === 'gerade' ? 1 : 2);
  if (!f) return null;
  const n = 48;
  const line = Array.from({ length: n + 1 }, (_, i) => {
    const x = ph.from + ((ph.to - ph.from) * i) / n;
    return { t: x, v: f.at(x) };
  });
  const [c0, c1, c2] = f.c as [number, number, number?];
  const name = `${d.symbol[0]}(t)`;
  const len = m.unit;
  const axis = d.symbol[1] ?? (d.symbol[0] === 'x' || d.symbol[0] === 'y' ? d.symbol[0] : undefined);
  const is = (letter: string, v: number, unit: string): FitResult['main'] => ({ symbol: [letter, axis], text: `= ${fmt3(v)} ${unit}` });
  if (kind === 'parabel') {
    const linear = signed(c1);
    return {
      kind,
      line,
      main: d.order === 0 ? is('a', 2 * c2!, `${len}/s²`) : null,
      formula: `${name} = ${coef(c2!)} · t²${linear && `${linear} · t`}${signed(c0)}`,
    };
  }
  return {
    kind,
    line,
    main: d.order === 0 ? is('v', c1, `${len}/s`) : d.order === 1 ? is('a', c1, `${len}/s²`) : null,
    formula: `${name} = ${coef(c1)} · t${signed(c0)}`,
  };
}

/** Steigungsdreieck an der Kurve bei t */
export function slopeAt(m: Motion, d: Diagram, t: number): { t0: number; t1: number; v0: number; v1: number; slope: number } | null {
  if (d.order > 1 || d.id === 'y-x' || d.needsMass) return null;
  const c = channelOf(m, d);
  const v = c.at(t, d.order);
  const slope = c.at(t, (d.order + 1) as 1 | 2);
  if (v === null || slope === null) return null;
  // Runde Breite, etwa ein Fünftel des Diagramms
  const raw = (m.to - m.from) / 5;
  const p = 10 ** Math.floor(Math.log10(raw));
  const dt = [10, 5, 2, 1].map((k) => k * p).find((k) => k <= 1.4 * raw) ?? p;
  return { t0: t - dt / 2, t1: t + dt / 2, v0: v - (slope * dt) / 2, v1: v + (slope * dt) / 2, slope };
}
