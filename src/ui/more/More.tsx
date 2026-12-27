// „Genauer auswerten“: ein Feld mit fünf Reitern unter dem Video. Nichts davon ist für den Hauptweg nötig.

import { signal } from '@preact/signals';
import { fmt, fmt3, parseNumber } from '../../core/format.ts';
import { chartsAsPng } from '../../export/image.ts';
import { csvOf, tableOf } from '../../export/csv.ts';
import { handOut } from '../../export/share.ts';
import { count } from '../lireo.ts';
import { writeOut } from '../../physics/formula.ts';
import type { Kind } from '../../physics/motion.ts';
import {
  active,
  bodies,
  charts,
  deep,
  focus,
  formulas,
  motion,
  motions,
  now,
  panel,
  past,
  pastMotions,
  pointing,
  say,
  trim,
  zero,
  type Panel,
  type Series,
} from '../../state/app.ts';
import { removeBody } from '../../state/measure.ts';
import { ownFit, Sym } from '../components/ChartCard.tsx';
import { Icon } from '../components/Icon.tsx';
import { DIGITS, KeyBar, typeDigit } from '../components/KeyBar.tsx';
import { Marker } from '../components/Marker.tsx';
import { diagramsOf } from '../diagrams.ts';
import { chartsNow, objectName, resolve, toggleSeries, zeroTime, type Resolved } from '../series.ts';

const TABS: { id: Panel; icon: string; title: string }[] = [
  { id: 'kurven', icon: 'chart', title: 'Kurven' },
  { id: 'objekte', icon: 'path', title: 'Objekte' },
  { id: 'energie', icon: 'energy', title: 'Energie' },
  { id: 'funktion', icon: 'formula', title: 'Funktion' },
  { id: 'daten', icon: 'table', title: 'Daten' },
];

/** offene Eingabe: Masse eines Objekts oder eigene Funktion */
export const entry = signal<null | { what: 'masse'; body: number; text: string; unit: 'g' | 'kg' } | { what: 'formel'; text: string }>(null);

export function More() {
  const Body = { kurven: Curves, objekte: Objects, energie: Energy, funktion: Own, daten: Data }[panel.value];
  return (
    <section class="lr-card tk-more" aria-label="Genauer auswerten">
      <div class="tk-more-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={panel.value === t.id}
            onClick={() => {
              panel.value = t.id;
              entry.value = null;
              pointing.value = null;
            }}
          >
            <Icon name={t.icon} size={22} />
            {t.title}
          </button>
        ))}
      </div>
      <div class="tk-more-body" data-scroll>
        <Body />
      </div>
    </section>
  );
}

const Which = () => (
  <div class="tk-seg" role="radiogroup" aria-label="Diagramm">
    {([0, 1] as const).map((k) => (
      <button key={k} type="button" role="radio" aria-checked={focus.value === k} onClick={() => (focus.value = k)}>
        {k === 0 ? 'Oben' : 'Unten'}
      </button>
    ))}
  </div>
);

const pastPage = signal(0);

function Curves() {
  const list = chartsNow()[focus.value];
  const on = (s: Series): boolean => list.some((q) => q.of === s.of && q.id === s.id);
  const older = past.value.filter((p) => pastMotions.value.has(p.id));
  const page = Math.min(pastPage.value, Math.max(0, older.length - 1));
  const rows: { of: number | string; name: string; shape: number }[] = bodies.value.map((_, k) => ({ of: k, name: objectName(k), shape: k }));
  const p = older[page];
  if (p) rows.push({ of: p.id, name: p.name, shape: 1 + (past.value.indexOf(p) % 3) });
  return (
    <>
      <div class="tk-row">
        <span>Diagramm</span>
        <Which />
        {charts.value && (
          <button type="button" class="lr-btn is-ghost" onClick={() => (charts.value = null)}>
            Zurücksetzen
          </button>
        )}
      </div>
      {rows.map((r) => {
        const old = typeof r.of === 'string';
        const m = old ? pastMotions.value.get(r.of as string) : motions.value[r.of as number];
        if (!m) return null;
        const mass = old ? p!.bodies[0]!.mass : bodies.value[r.of as number]!.mass;
        return (
          <div class="tk-pick" key={String(r.of)}>
            <span class="tk-pick-name">
              <Marker shape={r.shape} /> {r.name}
              {old && older.length > 1 && (
                <button type="button" class="lr-btn is-ghost is-icon" aria-label="Anderer früherer Versuch" onClick={() => (pastPage.value = (page + 1) % older.length)}>
                  <Icon name="chevronDown" />
                </button>
              )}
            </span>
            <span class="tk-chips">
              {diagramsOf(m, true)
                .filter((d) => !d.needsMass || mass)
                .map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    class="tk-chip"
                    aria-pressed={on({ of: r.of, id: d.id })}
                    aria-label={`${d.symbol.filter(Boolean).join(' ')} von ${r.name}`}
                    style={{ color: `var(--lr-q-${d.color}-card)` }}
                    onClick={() => toggleSeries(focus.value, { of: r.of, id: d.id })}
                  >
                    {d.id === 'y-x' ? (
                      <i class="lr-sym">y(x)</i>
                    ) : (
                      <Sym d={d} />
                    )}
                  </button>
                ))}
            </span>
          </div>
        );
      })}
    </>
  );
}

const KINDS: [Kind | null, string][] = [
  [null, 'Von selbst'],
  ['gerade', 'Gerade'],
  ['bogen', 'Bogen'],
  ['wurf', 'Wurf'],
];

function Objects() {
  const list = bodies.value;
  const me = list[active.value];
  return (
    <>
      <div class="tk-row is-wrap">
        {list.map((b, k) => (
          <button
            key={b.id}
            type="button"
            class="lr-btn"
            aria-pressed={k === active.value}
            onClick={() => {
              active.value = k;
              charts.value = null;
            }}
          >
            <Marker shape={k} /> {objectName(k)}
          </button>
        ))}
        {list.length < 4 && (
          <button type="button" class="lr-btn" aria-pressed={pointing.value === 'objekt'} onClick={() => (pointing.value = pointing.value === 'objekt' ? null : 'objekt')}>
            <Icon name="plus" /> Objekt
          </button>
        )}
      </div>
      {pointing.value === 'objekt' ? (
        <p class="tk-hint">Tippe im Video auf das weitere Objekt.</p>
      ) : (
        <>
          <div class="tk-row is-wrap">
            <span>Bahn</span>
            <div class="tk-seg" role="radiogroup" aria-label="Art der Bahn">
              {KINDS.map(([k, text]) => (
                <button
                  key={text}
                  type="button"
                  role="radio"
                  aria-checked={(me?.kind ?? null) === k}
                  onClick={() => {
                    bodies.value = list.map((b, i) => (i === active.value ? { ...b, kind: k } : b));
                    charts.value = null;
                  }}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
          {list.length > 1 && (
            <div class="tk-row">
              <button type="button" class="lr-btn is-ghost" onClick={() => removeBody(active.value)}>
                <Icon name="trash" /> {objectName(active.value)} entfernen
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}

const grams = (kg: number): string => (kg < 1 ? `${fmt3(kg * 1000).replace(/,0+$/, '')} g` : `${fmt3(kg)} kg`);

function Energy() {
  const m = motion.value;
  if (m?.unit !== 'm') return <p class="tk-hint">Für Energie braucht Trak einen Maßstab. Tippe oben auf „Messen“.</p>;
  const mass = bodies.value[active.value]?.mass ?? null;
  const show = (ids: string[]): void => {
    const [a] = chartsNow();
    charts.value = [a, ids.map((id) => ({ of: active.value, id }))];
    focus.value = 1;
  };
  const shown = chartsNow()[1].map((s) => s.id).join();
  return (
    <>
      <div class="tk-row is-wrap">
        <button type="button" class="lr-btn" onClick={() => (entry.value = { what: 'masse', body: active.value, text: '', unit: 'g' })}>
          <i class="lr-sym">m</i> {mass ? `= ${grams(mass)}` : 'eingeben'}
        </button>
        <button type="button" class="lr-btn" aria-pressed={pointing.value === 'null'} onClick={() => (pointing.value = pointing.value === 'null' ? null : 'null')}>
          Nullhöhe {zero.value === null ? '' : 'neu '}setzen
        </button>
      </div>
      {pointing.value === 'null' ? (
        <p class="tk-hint">Tippe im Video auf die Höhe, bei der E_pot = 0 sein soll.</p>
      ) : mass ? (
        <>
          <div class="tk-row is-wrap">
            <button type="button" class="lr-btn" aria-pressed={shown === 'ekin,epot,eges'} onClick={() => show(['ekin', 'epot', 'eges'])}>
              <span>
                <i class="lr-sym">E</i>-<i class="lr-sym">t</i>-Diagramm
              </span>
            </button>
            <button type="button" class="lr-btn" aria-pressed={shown === 'p-t'} onClick={() => show(['p-t'])}>
              <span>
                <i class="lr-sym">p</i>-<i class="lr-sym">t</i>-Diagramm
              </span>
            </button>
          </div>
          <p class="tk-hint">{zero.value === null ? 'Nullhöhe ist der tiefste Punkt der Bahn.' : 'Nullhöhe ist die gestrichelte Linie im Video.'}</p>
        </>
      ) : (
        <p class="tk-hint">Mit der Masse zeichnet Trak kinetische, potenzielle und gesamte Energie.</p>
      )}
    </>
  );
}

/** Vorbereitete Funktionen; „t“ ist die Zeit seit Beginn */
const READY: [string, string][] = [
  ['Gerade', 'A·t+B'],
  ['Parabel', 'A·t²+B·t+C'],
  ['Sinus', 'A·sin(B·t+C)'],
];

export function setFormula(text: string): void {
  formulas.value = focus.value === 0 ? [text, formulas.value[1]] : [formulas.value[0], text];
}

function Own() {
  const text = formulas.value[focus.value];
  const first = chartsNow()[focus.value].map(resolve).find((r): r is Resolved => !!r);
  const fit = first ? ownFit(first, text, now.value - zeroTime.value) : null;
  return (
    <>
      <div class="tk-row">
        <span>Diagramm</span>
        <Which />
        {text && (
          <button type="button" class="lr-btn is-ghost" onClick={() => setFormula('')}>
            Löschen
          </button>
        )}
      </div>
      <div class="tk-row is-wrap">
        {READY.map(([name, f]) => (
          <button key={name} type="button" class="lr-btn" aria-pressed={text === f} onClick={() => setFormula(text === f ? '' : f)}>
            {name}
          </button>
        ))}
        <button type="button" class="lr-btn" aria-pressed={!!text && !READY.some(([, f]) => f === text)} onClick={() => (entry.value = { what: 'formel', text })}>
          <Icon name="formula" /> Eigene …
        </button>
      </div>
      {typeof fit === 'string' && <p class="tk-hint">{fit}</p>}
      {fit && typeof fit !== 'string' && first && (
        <p class="tk-hint is-formula lr-num">
          <Sym d={first.d} />({first.d.id === 'y-x' ? 'x' : 't'}) = {first.d.id === 'y-x' ? writeOut(fit.text).replace(/t/g, 'x') : writeOut(fit.text)}
          <small>Übereinstimmung R² = {fmt(fit.r2, fit.r2 > 0.99 ? 4 : 2)}</small>
        </p>
      )}
      {!text && <p class="tk-hint">Trak sucht die Werte für A bis D, die am besten zu den Punkten passen.</p>}
    </>
  );
}

function Data() {
  const list = chartsNow()
    .flat()
    .map(resolve)
    .filter((r): r is Resolved => !!r && r.d.id !== 'y-x');
  const several = new Set(list.map((r) => r.name)).size > 1;
  const unique = [...new Map(list.map((r) => [r.key, r])).values()];
  const table = unique.length ? tableOf(unique, several) : null;
  const t = now.value - zeroTime.value;
  let here = 0;
  table?.rows.forEach((r, i) => {
    if (Math.abs(r.t - t) < Math.abs(table.rows[here]!.t - t)) here = i;
  });
  const from = Math.max(0, Math.min(here - 1, (table?.rows.length ?? 0) - 3));
  const cut = trim.value.from !== null || trim.value.to !== null;
  return (
    <>
      {table && (
        <table class="tk-table lr-num">
          <thead>
            <tr>
              <th>
                <i class="lr-sym">t</i> <small>in s</small>
              </th>
              {unique.slice(0, 4).map((r) => (
                <th key={r.key}>
                  {several && <Marker shape={r.shape} label={r.name} />} <Sym d={r.d} /> <small>in {r.d.unit}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.slice(from, from + 3).map((r, i) => (
              <tr key={r.t} aria-current={from + i === here ? 'true' : undefined}>
                <td>{fmt(r.t, 3)}</td>
                {r.cells.slice(0, 4).map((c, k) => (
                  <td key={k}>{c === null ? '–' : fmt3(c)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div class="tk-row is-wrap">
        <button type="button" class="lr-btn" data-leaves disabled={!table} onClick={() => (count('export'), void handOut(new Blob([csvOf(table!)], { type: 'text/csv;charset=utf-8' }), 'trak-messwerte.csv'))}>
          <Icon name="download" /> Tabelle
        </button>
        <button
          type="button"
          class="lr-btn"
          data-leaves
          onClick={() =>
            void chartsAsPng([...document.querySelectorAll<SVGSVGElement>('.tk-charts svg.lr-plot')])
              .then((b) => (count('export'), handOut(b, 'trak-diagramme.png')))
              .catch(() => say('Das Bild ließ sich nicht erzeugen.'))
          }
        >
          <Icon name="download" /> Bild
        </button>
      </div>
      <div class="tk-row is-wrap">
        <button type="button" class="lr-btn is-ghost" onClick={() => setTrim('from')}>
          Anfang hier
        </button>
        <button type="button" class="lr-btn is-ghost" onClick={() => setTrim('to')}>
          Ende hier
        </button>
        {cut && (
          <button type="button" class="lr-btn is-ghost" onClick={() => (trim.value = { from: null, to: null })}>
            Ganze Bahn
          </button>
        )}
      </div>
    </>
  );
}

function setTrim(side: 'from' | 'to'): void {
  const before = trim.value;
  trim.value = { ...before, [side]: now.value };
  if (!motion.value || motion.value.t.length < 5) {
    trim.value = before;
    say('So bleiben zu wenige Messpunkte übrig.');
  }
}

/** Tastenleiste für Masse und Funktion; ersetzt die Leiste unten */
export function EntryBar() {
  const e = entry.value!;
  if (e.what === 'masse') {
    const v = parseNumber(e.text);
    return (
      <footer class="tk-bar is-keys">
        <div class="lr-input tk-own" aria-live="polite">
          <span class="lr-sym">m</span>
          <output class="lr-num">{e.text || '0'}</output>
          <button type="button" class="lr-btn is-ghost" aria-label={`Einheit ${e.unit}, antippen zum Wechseln`} onClick={() => (entry.value = { ...e, unit: e.unit === 'g' ? 'kg' : 'g' })}>
            {e.unit}
          </button>
        </div>
        <KeyBar keys={DIGITS} onKey={(k) => (entry.value = { ...e, text: typeDigit(e.text, k) })} onBack={() => (entry.value = e.text ? { ...e, text: e.text.slice(0, -1) } : null)} />
        <button
          type="button"
          class="lr-btn is-primary tk-main"
          disabled={!v || v <= 0}
          onClick={() => {
            bodies.value = bodies.value.map((b, i) => (i === e.body ? { ...b, mass: v! * (e.unit === 'g' ? 0.001 : 1) } : b));
            entry.value = null;
            charts.value = [chartsNow()[0], ['ekin', 'epot', 'eges'].map((id) => ({ of: e.body, id }))];
            focus.value = 1;
          }}
        >
          <Icon name="check" /> Fertig
        </button>
      </footer>
    );
  }
  return (
    <footer class="tk-bar is-keys is-formula">
      <KeyBar
        keys={KEYS}
        onKey={(k) => e.text.length < 40 && (entry.value = { ...e, text: e.text + (k === 'sin' || k === 'cos' || k === 'exp' || k === '√' ? `${k}(` : k) })}
        onBack={() => (entry.value = { ...e, text: e.text.replace(/((sin|cos|exp|√)\(|.)$/, '') })}
      />
      <div class="tk-formula">
        <output class="lr-num" aria-live="polite" aria-label="Formel">
          {writeOut(e.text) || <span>Formel mit t</span>}
        </output>
        <button
          type="button"
          class="lr-btn is-primary tk-main"
          onClick={() => {
            setFormula(e.text);
            entry.value = null;
          }}
        >
          <Icon name="check" /> Fertig
        </button>
      </div>
    </footer>
  );
}

/** Zwei Reihen zu zwölf Tasten, die letzte ist „Löschen“ */
const KEYS = ['t', 'A', 'B', 'C', 'D', '+', '-', '·', '/', '^', '(', ')', 'sin', 'cos', 'exp', '√', 'π', '²', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', ','];

export function toggleDeep(): void {
  deep.value = !deep.value;
  entry.value = null;
  pointing.value = null;
  if (!deep.value) charts.value = null;
}
