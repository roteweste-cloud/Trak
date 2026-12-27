// Diagramm-Karte: Name, abgelesene Werte, Werkzeuge und das Diagramm mit einer oder mehreren Kurven.

import { useMemo } from 'preact/hooks';
import { fmt, fmt3 } from '../../core/format.ts';
import { fitFormula } from '../../physics/fit-custom.ts';
import { parseFormula, PARAMETERS } from '../../physics/formula.ts';
import type { Motion } from '../../physics/motion.ts';
import { deep, fitKind, focus, formulas, now, panel, showFit, showSlope, type Series } from '../../state/app.ts';
import { seek } from '../../state/measure.ts';
import { diagramsOf, fitAt, slopeAt, type Diagram, type FitKind, type Point } from '../diagrams.ts';
import { resolve, zeroTime, type Resolved } from '../series.ts';
import { Chart, type Curve, type Slope } from './Chart.tsx';
import { Marker } from './Marker.tsx';

export const Sym = ({ d }: { d: Pick<Diagram, 'symbol'> }) => (
  <>
    <i class="lr-sym">{d.symbol[0]}</i>
    {d.symbol[1] && <sub>{d.symbol[1]}</sub>}
  </>
);

/** Formelzeichen innerhalb eines SVG-Texts */
const SvgSym = ({ d }: { d: Pick<Diagram, 'symbol'> }) => (
  <>
    <tspan class="lr-sym">{d.symbol[0]}</tspan>
    {d.symbol[1] && (
      <tspan dy="3" font-size="10">
        {d.symbol[1]}
      </tspan>
    )}
    {d.symbol[1] && <tspan dy="-3"> </tspan>}
  </>
);

const DASH = [undefined, '9 5', '3 4', '12 4 3 4'];

export interface OwnFit {
  text: string;
  values: { name: string; value: number }[];
  r2: number;
  line: Point[];
}

/** Eigene Funktion an die Punkte der ersten Kurve angepasst, im Abschnitt unter dem Zeiger */
export function ownFit(r: Resolved, text: string, t: number): OwnFit | string | null {
  if (!text) return null;
  const f = parseFormula(text);
  if (typeof f === 'string') return f;
  const ph = r.m.phases.find((p) => t - r.shift <= p.to + 1e-9) ?? r.m.phases[r.m.phases.length - 1]!;
  const from = ph.from + r.shift;
  const to = ph.to + r.shift;
  const all = r.dots.length ? r.dots : r.lines.flat();
  const inside = all.filter((p) => r.d.id === 'y-x' || (p.t >= from - 1e-9 && p.t <= to + 1e-9));
  const fit = fitFormula(f, inside.map((p) => p.t), inside.map((p) => p.v));
  if (!fit) return 'Dafür gibt es hier zu wenige Punkte.';
  const n = 120;
  const [a, b] = [inside[0]!.t, inside[inside.length - 1]!.t];
  return {
    text,
    values: f.uses.map((u) => ({ name: u, value: fit.p[PARAMETERS.indexOf(u)]! })),
    r2: fit.r2,
    line: Array.from({ length: n + 1 }, (_, i) => {
      const x = a + ((b - a) * i) / n;
      return { t: x, v: f.at(x, fit.p) };
    }).filter((p) => Number.isFinite(p.v)),
  };
}

export function ChartCard({ series, where, onPick }: { series: Series[]; where: 0 | 1; onPick?: (s: Series) => void }) {
  const list = series.map(resolve).filter((r): r is Resolved => !!r);
  const first = list[0];
  // Neu zeichnen nur, wenn sich eine Kurve geändert hat, nicht bei jeder Zeigerbewegung
  const curves = useMemo<Curve[]>(() => {
    const units = [...new Set(list.map((r) => r.d.unit))];
    const seen = new Map<string, number>();
    return list.map((r) => {
      const n = seen.get(r.d.id) ?? 0;
      seen.set(r.d.id, n + 1);
      return { key: r.key, color: r.d.color, lines: r.lines, dots: r.dots, shape: r.shape, right: units.indexOf(r.d.unit) === 1, ...(DASH[n] ? { dash: DASH[n] } : {}) };
    });
  }, [list.map((r) => r.key).join(), ...pad(list.map((r) => r.lines))]);

  const t = now.value - zeroTime.value;
  const text = deep.value ? formulas.value[where] : '';
  const phase = first ? first.m.phases.findIndex((p) => t - first.shift <= p.to) : 0;
  const own = useMemo(() => (first ? ownFit(first, text, t) : null), [first?.lines, text, phase]);
  if (!first) return <section class="lr-card tk-none">Tippe auf „Kurven“ und wähle, was dieses Diagramm zeigen soll.</section>;

  const { m, d } = first;
  const at = Math.min(m.to, Math.max(m.from, t - first.shift));
  const path = d.id === 'y-x';
  const len = m.unit;
  const x = path ? (m.channels[0]!.at(at) ?? 0) : at + first.shift;
  const read = list.map((r) => ({ r, v: r.at(path ? at + r.shift : Math.min(Math.max(t, r.from), r.shift + r.m.to)) }));

  const kind: FitKind = fitKind.value[d.id] ?? (d.order === 0 && d.id !== 'x-t' ? 'parabel' : 'gerade');
  const fit = showFit.value && !text ? fitAt(m, d, at, kind) : null;
  const s = showSlope.value ? slopeAt(m, d, at) : null;
  const slope: Slope | null = s && {
    ...s,
    t0: s.t0 + first.shift,
    t1: s.t1 + first.shift,
    dt: `Δt = ${fmt(s.t1 - s.t0, s.t1 - s.t0 < 0.0999 ? 3 : 2)} s`,
    dv: `Δ${d.symbol[0]} = ${fmt3(s.v1 - s.v0)} ${d.unit}`,
  };
  const options = diagramsOf(m);
  const single = list.length === 1;
  const units = [...new Set(list.map((r) => r.d.unit))];
  const several = new Set(list.map((r) => r.name)).size > 1;
  const good = own && typeof own !== 'string' ? own : null;
  const title = `${[...new Set(list.map((r) => r.d.name))].join(', ')}-Diagramm`;
  const label = (unit: string) => {
    const same = list.filter((r) => r.d.unit === unit);
    const names = [...new Map(same.map((r) => [r.d.id, r.d])).values()];
    return (
      <>
        {unit === 'J' && names.length > 1 ? <tspan class="lr-sym">E</tspan> : names.map((q, i) => [i ? ', ' : '', <SvgSym key={q.id} d={q} />])} in {unit}
      </>
    );
  };
  return (
    <section
      class="lr-card tk-chart"
      aria-label={title}
      data-focus={deep.value && (panel.value === 'kurven' || panel.value === 'funktion') && focus.value === where ? '' : undefined}
      data-chosen={focus.value === where ? '' : undefined}
      onPointerDown={() => (focus.value = where)}
    >
      <header class="tk-chart-head">
        {onPick && single && options.length > 2 ? (
          <div class="tk-tabs" role="radiogroup" aria-label="Diagramm wählen">
            {options.map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={o.id === d.id} aria-label={`${o.name}-Diagramm`} onClick={() => onPick({ of: series[0]!.of, id: o.id })}>
                <Sym d={o} />-<i class="lr-sym">{o.id === 'y-x' ? 'x' : 't'}</i>
              </button>
            ))}
          </div>
        ) : (
          single && (
            <h2>
              {d.needsMass ? <i class="lr-sym">{d.symbol[0]}</i> : <Sym d={d} />}-<i class="lr-sym">{path ? 'x' : 't'}</i>-Diagramm
            </h2>
          )
        )}
        <output class="tk-read lr-num" data-many={single ? undefined : ''}>
          <span>
            <i class="lr-sym">{path ? 'x' : 't'}</i> = {path ? `${fmt(x, 2)} ${len}` : `${fmt(at + first.shift, 2)} s`}
          </span>
          {read.map(({ r, v }) => (
            <b key={r.key} style={{ color: `var(--lr-q-${r.d.color}-card)` }}>
              {several && <Marker shape={r.shape} label={r.name} />}
              <Sym d={r.d} /> = {v === null ? '–' : fmt3(v)} {r.d.unit}
            </b>
          ))}
        </output>
      </header>
      {(slope || fit || own) && (
        <div class="tk-notes">
          {s && (
            <span class="tk-note is-slope lr-num">
              Steigung {fmt3(s.slope)} {d.order === 0 ? `${len}/s` : `${len}/s²`}
            </span>
          )}
          {fit && (
            <button
              type="button"
              class="tk-note is-fit lr-num"
              aria-label={`Ausgleichs${kind === 'gerade' ? 'gerade' : 'parabel'}: ${fit.formula}. Antippen wechselt die Art.`}
              onClick={() => (fitKind.value = { ...fitKind.value, [d.id]: kind === 'gerade' ? 'parabel' : 'gerade' })}
            >
              {fit.main && (
                <b>
                  <Sym d={fit.main} /> {fit.main.text}
                </b>
              )}
              {fit.formula}
            </button>
          )}
          {good && (
            <span class="tk-note is-own lr-num">
              {good.values.map((q) => (
                <span key={q.name}>
                  <i class="lr-sym">{q.name}</i> = {fmt3(q.value)}
                </span>
              ))}
            </span>
          )}
        </div>
      )}
      <Chart
        title={title}
        curves={curves}
        square={path}
        cursor={x}
        marks={read.flatMap(({ r, v }) =>
          v === null ? [] : [{ t: path ? (r.m.channels[0]!.at(at) ?? 0) : Math.min(Math.max(at + first.shift, r.from), r.shift + r.m.to), v, color: r.d.color, right: units.indexOf(r.d.unit) === 1 }],
        )}
        fit={good ? { color: 'slate', line: good.line } : fit && { color: 'slate', line: fit.line.map((p) => ({ t: p.t + first.shift, v: p.v })) }}
        slope={slope}
        xLabel={
          <>
            <tspan class="lr-sym">{path ? 'x' : 't'}</tspan> in {path ? len : 's'}
          </>
        }
        yLabel={label(units[0]!)}
        yLabelRight={units[1] && label(units[1])}
        onScrub={(q) => void seek(zeroTime.value + (path ? timeAtX(m, q) + first.shift : q))}
      />
    </section>
  );
}

/** useMemo braucht immer gleich viele Einträge */
const pad = <T,>(list: T[]): (T | null)[] => Array.from({ length: 12 }, (_, i) => list[i] ?? null);

/** Zeit, zu der x am nächsten bei q liegt */
function timeAtX(m: Motion, q: number): number {
  const x = m.channels[0]!;
  let best = 0;
  for (let i = 1; i < x.raw.length; i++) if (Math.abs(x.raw[i]! - q) < Math.abs(x.raw[best]! - q)) best = i;
  return m.t[best]!;
}
