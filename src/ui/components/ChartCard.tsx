// Diagramm-Karte: Name, abgelesene Werte, Werkzeuge und das Diagramm.

import { useMemo } from 'preact/hooks';
import { fmt, fmt3 } from '../../core/format.ts';
import type { Motion } from '../../physics/motion.ts';
import { fitKind, now, showFit, showSlope } from '../../state/app.ts';
import { seek } from '../../state/measure.ts';
import { channelOf, curveOf, diagramsOf, fitAt, slopeAt, type Diagram, type FitKind } from '../diagrams.ts';
import { Chart, type Slope } from './Chart.tsx';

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

export function ChartCard({ m, d, onPick }: { m: Motion; d: Diagram; onPick?: (id: string) => void }) {
  const data = useMemo(() => curveOf(m, d), [m, d.id]);
  const curves = useMemo(() => [{ key: d.id, color: d.color, shape: 0, ...data }], [data]);
  const t = Math.min(m.to, Math.max(m.from, now.value - m.start));
  const path = d.id === 'y-x';
  const c = channelOf(m, d);
  const v = c.at(t, d.order) ?? 0;
  const x = path ? (m.channels[0]!.at(t) ?? 0) : t;

  const kind: FitKind = fitKind.value[d.id] ?? (d.order === 0 && d.id !== 'x-t' ? 'parabel' : 'gerade');
  const fit = showFit.value && !path ? fitAt(m, d, t, kind) : null;
  const s = showSlope.value ? slopeAt(m, d, t) : null;
  const len = m.unit;
  const slope: Slope | null = s && {
    ...s,
    dt: `Δt = ${fmt(s.t1 - s.t0, s.t1 - s.t0 < 0.0999 ? 3 : 2)} s`,
    dv: `Δ${d.symbol[0]} = ${fmt3(s.v1 - s.v0)} ${d.unit}`,
  };
  const options = diagramsOf(m);
  return (
    <section class="lr-card tk-chart" aria-label={`${d.name}-Diagramm`}>
      <header class="tk-chart-head">
        {onPick && options.length > 2 ? (
          <div class="tk-tabs" role="radiogroup" aria-label="Diagramm wählen">
            {options.map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={o.id === d.id} aria-label={`${o.name}-Diagramm`} onClick={() => onPick(o.id)}>
                <Sym d={o} />-{o.id === 'y-x' ? <i class="lr-sym">x</i> : <i class="lr-sym">t</i>}
              </button>
            ))}
          </div>
        ) : (
          <h2>
            <Sym d={d} />-<i class="lr-sym">t</i>-Diagramm
          </h2>
        )}
        <output class="tk-read lr-num">
          {path ? (
            <span>
              <i class="lr-sym">x</i> = {fmt(x, 2)} {len}
            </span>
          ) : (
            <span>
              <i class="lr-sym">t</i> = {fmt(t, 2)} s
            </span>
          )}
          <b style={{ color: `var(--lr-q-${d.color}-card)` }}>
            <Sym d={d} /> = {fmt3(v)} {d.unit}
          </b>
        </output>
      </header>
      {(slope || fit) && (
        <div class="tk-notes">
          {s && (
            <span class="tk-note is-slope lr-num">
              Steigung {fmt3(s.slope)} {d.unit}
              {d.order === 0 ? '/s' : ''}
              {d.order === 1 ? '²' : ''}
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
        </div>
      )}
      <Chart
        title={`${d.name}-Diagramm`}
        curves={curves}
        square={path}
        cursor={x}
        marks={[{ t: x, v, color: d.color }]}
        fit={fit && { color: 'slate', line: fit.line }}
        slope={slope}
        xLabel={
          <>
            <tspan class="lr-sym">{path ? 'x' : 't'}</tspan> in {path ? len : 's'}
          </>
        }
        yLabel={
          <>
            <SvgSym d={d} /> in {d.unit}
          </>
        }
        onScrub={(q) => void seek(m.start + (path ? timeAtX(m, q) : q))}
      />
    </section>
  );
}

/** Zeit, zu der x am nächsten bei q liegt */
function timeAtX(m: Motion, q: number): number {
  const x = m.channels[0]!;
  let best = 0;
  for (let i = 1; i < x.raw.length; i++) if (Math.abs(x.raw[i]! - q) < Math.abs(x.raw[best]! - q)) best = i;
  return m.t[best]!;
}
