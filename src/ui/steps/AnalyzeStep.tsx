import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import {
  MODELS,
  areaUnder,
  fit,
  formatNum,
  interpret,
  metersPerPixel,
  parseExpression,
  parseNumber,
  summarize,
  toCsv,
  worldToPixel,
  type FitModelId,
} from '../../analysis';
import { Chart, baseDomain, chartCanvases, type LegendEntry } from '../../chart/Chart';
import { extent, niceStep, type AxisSetting } from '../../chart/scale';
import {
  activeChart,
  activeChartId,
  addChart,
  charts,
  fitState,
  patchChart,
  removeChart,
  type ChartState,
  type Curve,
} from '../../chart/store';
import type { DataSeries } from '../../core/types';
import { project } from '../../state/project';
import { Icon } from '../Icons';
import { NumField, openKeypad } from '../Keypad';
import { Stage, drawPointMarker, type ViewApi } from '../Stage';
import { fmt } from './common';

type Tab = 'axes' | 'fit' | 'plot' | 'values' | 'more';
const tab = signal<Tab>('axes');
const picker = signal<{ chartId: number; axis: 'x' | 'y' } | null>(null);
const maximizedChart = signal<number | null>(null);
/** Blendet Video und Auswertungswerkzeuge aus, damit die Diagramme den ganzen Platz bekommen. */
export const chartsOnly = signal(false);
const tableCols = signal<string[]>(['t', 'x', 'y', 'v']);

const GROUPS: { title: string; ids: string[] }[] = [
  { title: 'Zeit', ids: ['t'] },
  { title: 'Ort', ids: ['x', 'y', 's', 'r', 'phi'] },
  { title: 'Geschwindigkeit', ids: ['v', 'vx', 'vy'] },
  { title: 'Beschleunigung', ids: ['a', 'ax', 'ay'] },
  { title: 'Energie', ids: ['ekin', 'epot', 'eges'] },
  { title: 'Impuls', ids: ['p', 'px', 'py'] },
];

const CURVE_COLORS = ['#e6007e', '#00a3a3', '#8a5a00', '#3d5afe'];

// ---------------------------------------------------------------------------------------
// Video mit Stroboskop und Vektoren
// ---------------------------------------------------------------------------------------

export function AnalyzeStage() {
  const meta = project.meta.value!;
  const frame = project.frame.value;
  const tracks = project.tracks.value;
  const series = project.series.value;
  const cal = project.calibration.value;
  const strobe = project.strobe.value;
  const vectors = project.vectors.value;
  const tb = project.timeBase.value;

  function draw(ctx: CanvasRenderingContext2D, v: ViewApi): void {
    const mpp = metersPerPixel(cal);
    for (const t of tracks) {
      if (strobe) {
        const step = Math.max(1, Math.ceil((tb.endFrame - tb.startFrame) / 60));
        for (let f = tb.startFrame; f <= tb.endFrame; f += step) {
          const p = t.points[f];
          if (!p || p.status === 'lost') continue;
          const s = v.toScreen(p);
          ctx.globalAlpha = f === frame ? 1 : 0.8;
          drawPointMarker(ctx, s, t.color, p.status, 4);
          ctx.globalAlpha = 1;
        }
      }
      const cp = t.points[frame];
      if (cp) drawPointMarker(ctx, v.toScreen(cp), t.color, cp.status, 8, true);
    }
    if (vectors) {
      let vmax = 0;
      for (const s of series) {
        const col = s.columns.v;
        if (col) for (const x of col.values) if (Number.isFinite(x) && x > vmax) vmax = x;
      }
      if (vmax > 0) {
        const tau = (0.12 * meta.width * mpp) / vmax;
        for (const s of series) {
          const i = s.frames.indexOf(frame);
          const vx = s.columns.vx?.values[i];
          const vy = s.columns.vy?.values[i];
          const px = s.columns.x?.values[i];
          const py = s.columns.y?.values[i];
          if (i < 0 || ![vx, vy, px, py].every((q) => Number.isFinite(q))) continue;
          const a = worldToPixel({ x: px!, y: py! }, cal);
          const b = worldToPixel({ x: px! + vx! * tau, y: py! + vy! * tau }, cal);
          const sa = v.toScreen(a);
          const sb = v.toScreen(b);
          const ang = Math.atan2(sb.y - sa.y, sb.x - sa.x);
          ctx.save();
          ctx.strokeStyle = '#ffffff';
          ctx.fillStyle = '#ffffff';
          ctx.lineWidth = 4;
          ctx.shadowColor = 'rgba(0,0,0,.7)';
          ctx.shadowBlur = 5;
          ctx.beginPath();
          ctx.moveTo(sa.x, sa.y);
          ctx.lineTo(sb.x, sb.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(sb.x, sb.y);
          ctx.lineTo(sb.x - 14 * Math.cos(ang - 0.4), sb.y - 14 * Math.sin(ang - 0.4));
          ctx.lineTo(sb.x - 14 * Math.cos(ang + 0.4), sb.y - 14 * Math.sin(ang + 0.4));
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }
  return <Stage draw={draw} />;
}

// ---------------------------------------------------------------------------------------
// Hilfen
// ---------------------------------------------------------------------------------------

function colLabel(series: DataSeries[], id: string): string {
  const c = series.find((s) => s.columns[id])?.columns[id];
  return c ? `${c.label} (${c.unit})` : id;
}

function download(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function numText(v: number, digits = 4): string {
  return formatNum(v, digits);
}

// ---------------------------------------------------------------------------------------
// Hauptansicht
// ---------------------------------------------------------------------------------------

export function AnalysisPanel() {
  const series = project.series.value;
  const list = charts.value;
  const activeId = activeChartId.value;
  const frame = project.frame.value;
  const fs = fitState.value;
  const pk = picker.value;
  const empty = series.every((s) => s.frames.length < 3);

  if (empty) {
    return (
      <div className="panel-inner">
        <h2 className="panel-title">4 · Auswerten</h2>
        <p className="panel-lead">Es gibt noch keine Messpunkte. Verfolge zuerst ein Objekt.</p>
        <button type="button" className="btn btn-primary btn-block" onClick={() => (project.step.value = 'track')}>
          Zurück zum Verfolgen
        </button>
      </div>
    );
  }

  const act = activeChart();

  return (
    <div className="analysis">
      <div className={`charts n${list.length}`}>
        {list.map((c) => (
          <ChartCard
            key={c.id}
            chart={c}
            series={series}
            frame={frame}
            active={c.id === activeId}
            fit={fs && fs.chartId === c.id && fs.result ? { trackId: fs.trackId, result: fs.result } : null}
          />
        ))}
        <div className="chart-actions">
          {list.length < 3 && (
            <button type="button" className="btn btn-small add-chart" onClick={() => addChart()}>
              <Icon name="plus" size={18} /> Diagramm
            </button>
          )}
          <button type="button" className="btn btn-small" aria-pressed={chartsOnly.value} onClick={() => (chartsOnly.value = !chartsOnly.value)}>
            <Icon name={chartsOnly.value ? 'collapse' : 'expand'} size={18} /> {chartsOnly.value ? 'Video & Werkzeuge' : 'Nur Diagramme'}
          </button>
        </div>
      </div>

      {!chartsOnly.value && <div className="tools">
        <div className="tabs" role="tablist">
          {(
            [
              ['axes', 'Achsen'],
              ['fit', 'Anpassung'],
              ['plot', 'Funktion'],
              ['values', 'Werte'],
              ['more', 'Mehr'],
            ] as [Tab, string][]
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab.value === id} className={`tab${tab.value === id ? ' on' : ''}`} onClick={() => (tab.value = id)}>
              {label}
            </button>
          ))}
        </div>
        <div className="tab-body">
          {tab.value === 'axes' && <AxesTab chart={act} series={series} />}
          {tab.value === 'fit' && <FitTab chart={act} series={series} />}
          {tab.value === 'plot' && <PlotTab chart={act} />}
          {tab.value === 'values' && <ValuesTab chart={act} series={series} />}
          {tab.value === 'more' && <MoreTab chart={act} series={series} />}
        </div>
      </div>}

      {pk && <ColumnPicker series={series} />}
    </div>
  );
}

function ChartCard(props: {
  chart: ChartState;
  series: DataSeries[];
  frame: number;
  active: boolean;
  fit: { trackId: string; result: import('../../analysis').FitResult } | null;
}) {
  const { chart, series } = props;
  const maxed = maximizedChart.value === chart.id;
  useEffect(() => {
    if (!maxed) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') maximizedChart.value = null;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [maxed]);
  const legend: LegendEntry[] = [];
  if (maxed) {
    const cx = series.find((s) => s.columns[chart.x])?.columns[chart.x];
    const cy = series.find((s) => s.columns[chart.y])?.columns[chart.y];
    if (props.fit && cx && cy) {
      legend.push({ color: '#7b2dd6', dashed: false, text: `Anpassung (${MODELS[props.fit.result.model].label}): ${formulaText(props.fit.result, cy.label, cx.label)}   R² = ${numText(props.fit.result.r2, 4)}` });
    }
    for (const cv of chart.curves) {
      if (cv.visible) legend.push({ color: cv.color, dashed: true, text: curveText(cv, cy?.label ?? chart.y) });
    }
  }
  return (
    <div className={`chart-card${props.active ? ' active' : ''}${maxed ? ' maximized' : ''}`} onPointerDown={() => (activeChartId.value = chart.id)}>
      <div className="chart-head">
        <button type="button" className="axis-btn" onClick={() => (picker.value = { chartId: chart.id, axis: 'y' })}>
          {colLabel(series, chart.y)}
        </button>
        <span className="vs">gegen</span>
        <button type="button" className="axis-btn" onClick={() => (picker.value = { chartId: chart.id, axis: 'x' })}>
          {colLabel(series, chart.x)}
        </button>
        <span className="grow" />
        <div className="modes" role="group" aria-label="Werkzeug">
          {(
            [
              ['cursor', 'Ablesen'],
              ['range', 'Bereich'],
              ['tangent', 'Tangente'],
            ] as [ChartState['mode'], string][]
          ).map(([m, label]) => (
            <button key={m} type="button" className={`seg${chart.mode === m ? ' on' : ''}`} onClick={() => patchChart(chart.id, { mode: m, tangent: m === 'tangent' ? chart.tangent : null })}>
              {label}
            </button>
          ))}
        </div>
        {chart.view && (
          <button type="button" className="icon-btn small" aria-label="Alles zeigen" onClick={() => patchChart(chart.id, { view: null })}>
            <Icon name="zoomreset" size={20} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn small"
          aria-label={maxed ? 'Diagramm verkleinern' : 'Diagramm auf ganze Seite vergrößern'}
          onClick={() => (maximizedChart.value = maxed ? null : chart.id)}
        >
          <Icon name={maxed ? 'collapse' : 'expand'} size={20} />
        </button>
        {charts.value.length > 1 && !maxed && (
          <button type="button" className="icon-btn small" aria-label="Diagramm entfernen" onClick={() => removeChart(chart.id)}>
            <Icon name="close" size={20} />
          </button>
        )}
      </div>
      <div className="chart-area">
        <Chart
          chart={chart}
          series={series}
          frame={props.frame}
          activeTrackId={project.activeTrackId.value}
          fit={props.fit}
          legend={legend}
          onCursor={(f) => project.setFrame(f)}
          onActivate={() => (activeChartId.value = chart.id)}
        />
        {chart.tangent && chart.mode === 'tangent' && (
          <div className="chart-badge">
            Steigung = {numText(chart.tangent.slope)} {unitRatio(series, chart)}
          </div>
        )}
        {chart.mode === 'range' && !chart.range && <div className="chart-badge soft">Ziehe im Diagramm einen Bereich auf</div>}
      </div>
    </div>
  );
}

function unitRatio(series: DataSeries[], chart: ChartState): string {
  const cx = series.find((s) => s.columns[chart.x])?.columns[chart.x];
  const cy = series.find((s) => s.columns[chart.y])?.columns[chart.y];
  return cx && cy ? `${cy.unit}/${cx.unit}` : '';
}

function ColumnPicker(props: { series: DataSeries[] }) {
  const pk = picker.value!;
  const first = props.series[0];
  const chart = charts.value.find((c) => c.id === pk.chartId);
  if (!chart || !first) return null;
  return (
    <div className="sheet-backdrop" onPointerDown={(e) => e.target === e.currentTarget && (picker.value = null)}>
      <div className="sheet" role="dialog" aria-label="Größe wählen">
        <div className="sheet-head">
          <b>{pk.axis === 'x' ? 'Was soll waagerecht stehen?' : 'Was soll senkrecht stehen?'}</b>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => (picker.value = null)}>
            <Icon name="close" />
          </button>
        </div>
        {GROUPS.map((g) => {
          const ids = g.ids.filter((id) => first.columns[id]);
          if (!ids.length) return null;
          return (
            <div key={g.title} className="pick-group">
              <div className="section-label">{g.title}</div>
              <div className="chips">
                {ids.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={`chip big${(pk.axis === 'x' ? chart.x : chart.y) === id ? ' on' : ''}`}
                    onClick={() => {
                      patchChart(chart.id, pk.axis === 'x' ? { x: id, view: null, range: null, tangent: null } : { y: id, view: null, range: null, tangent: null });
                      picker.value = null;
                    }}
                  >
                    {first.columns[id].label}
                    <small>{first.columns[id].unit}</small>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Achsen: frei wählbare Skaleneinteilung
// ---------------------------------------------------------------------------------------

function AxisEditor(props: { chart: ChartState; axis: 'x' | 'y'; series: DataSeries[] }) {
  const { chart, axis } = props;
  const setting = axis === 'x' ? chart.xAxis : chart.yAxis;
  const key = axis === 'x' ? 'xAxis' : 'yAxis';
  const col = props.series.find((s) => s.columns[axis === 'x' ? chart.x : chart.y])?.columns[axis === 'x' ? chart.x : chart.y];
  const unit = col?.unit ?? '';
  const upd = (p: Partial<AxisSetting>): void => patchChart(chart.id, { [key]: { ...setting, ...p }, view: null } as Partial<ChartState>);
  const num = (v: number) => (Number.isFinite(v) ? numText(v, 5).replace(/,?0+$/, '') : '');

  function goManual(): void {
    // Start bei dem, was man gerade sieht
    const d = chart.view ?? baseDomain(chart, props.series);
    const lo = axis === 'x' ? d.x0 : d.y0;
    const hi = axis === 'x' ? d.x1 : d.y1;
    const step = niceStep(hi - lo, 6);
    upd({ auto: false, min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step });
  }

  return (
    <div className="axis-editor">
      <div className="axis-title">
        <b>{axis === 'x' ? 'Waagerechte Achse' : 'Senkrechte Achse'}</b>
        <span className="muted">{col ? `${col.label} in ${unit}` : ''}</span>
      </div>
      <div className="chips">
        <button type="button" className={`chip${setting.auto ? ' on' : ''}`} onClick={() => upd({ auto: true })}>
          Automatisch
        </button>
        <button type="button" className={`chip${!setting.auto ? ' on' : ''}`} onClick={() => (setting.auto ? goManual() : undefined)}>
          Selbst einstellen
        </button>
      </div>
      {!setting.auto && (
        <div className="axis-fields">
          <NumField label="von" unit={unit} value={num(setting.min)} onCommit={(t) => { const v = parseNumber(t); if (Number.isFinite(v)) upd({ min: v }); }} />
          <NumField label="bis" unit={unit} value={num(setting.max)} onCommit={(t) => { const v = parseNumber(t); if (Number.isFinite(v)) upd({ max: v }); }} />
          <NumField
            label="Strich alle"
            unit={unit}
            value={setting.step ? num(setting.step) : ''}
            placeholder="automatisch"
            hint="Abstand zwischen zwei Hauptstrichen, z. B. 0,5"
            onCommit={(t) => { const v = parseNumber(t); if (v > 0) upd({ step: v }); }}
          />
          <div className="field">
            <span className="field-label">Zwischenstriche</span>
            <div className="chips tight">
              {[
                [0, 'keine'],
                [1, '2 Teile'],
                [4, '5 Teile'],
                [9, '10 Teile'],
              ].map(([m, label]) => (
                <button key={m} type="button" className={`chip${setting.minor === m ? ' on' : ''}`} onClick={() => upd({ minor: m as number })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {setting.step !== null && (
            <button type="button" className="btn btn-small btn-ghost" onClick={() => upd({ step: null })}>
              Strichabstand automatisch
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AxesTab(props: { chart: ChartState; series: DataSeries[] }) {
  const c = props.chart;
  return (
    <div className="tab-grid">
      <AxisEditor chart={c} axis="x" series={props.series} />
      <AxisEditor chart={c} axis="y" series={props.series} />
      <div className="axis-editor">
        <div className="axis-title">
          <b>Darstellung</b>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={c.grid} onChange={(e) => patchChart(c.id, { grid: (e.currentTarget as HTMLInputElement).checked })} />
          <span>Gitternetz</span>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={c.lines} onChange={(e) => patchChart(c.id, { lines: (e.currentTarget as HTMLInputElement).checked })} />
          <span>Punkte verbinden</span>
        </label>
        <button type="button" className="btn btn-small" onClick={() => patchChart(c.id, { view: null })}>
          Alles zeigen
        </button>
        <p className="hint">Zoomen: zwei Finger auseinander ziehen. Waagerecht = nur x, senkrecht = nur y, schräg = beide. Doppeltippen zeigt wieder alles.</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Anpassung
// ---------------------------------------------------------------------------------------

const MODEL_ORDER: FitModelId[] = ['prop', 'line', 'quad', 'cubic', 'exp', 'decay', 'power', 'hyper', 'sine', 'dsine', 'gauss', 'custom'];

function FitTab(props: { chart: ChartState; series: DataSeries[] }) {
  const { chart, series } = props;
  const fs = fitState.value;
  const model = fs && fs.chartId === chart.id ? fs.model : 'line';
  const formula = fs && fs.chartId === chart.id ? fs.formula : 'a*x^2 + b';
  const trackId = (series.find((s) => s.trackId === project.activeTrackId.value) ?? series[0])?.trackId ?? '';
  const s = series.find((q) => q.trackId === trackId);

  const key = `${chart.id}|${model}|${formula}|${trackId}|${chart.x}|${chart.y}|${chart.range?.x0}|${chart.range?.x1}|${project.smoothingSec.value}|${project.onlyConfident.value}|${project.timeBase.value.timeScale}`;
  useEffect(() => {
    if (!s) return;
    const cx = s.columns[chart.x];
    const cy = s.columns[chart.y];
    if (!cx || !cy) return;
    const r = chart.range ? { x0: Math.min(chart.range.x0, chart.range.x1), x1: Math.max(chart.range.x0, chart.range.x1) } : null;
    const out = fit({ model, x: cx.values, y: cy.values, range: r, formula });
    fitState.value = {
      chartId: chart.id,
      trackId,
      model,
      formula,
      result: out.ok ? out : null,
      error: out.ok ? null : out.error,
    };
  }, [key]);

  const set = (patch: Partial<{ model: FitModelId; formula: string }>): void => {
    fitState.value = { chartId: chart.id, trackId, model, formula, result: null, error: null, ...patch };
  };

  const res = fs && fs.chartId === chart.id ? fs.result : null;
  const err = fs && fs.chartId === chart.id ? fs.error : null;
  const cy = s?.columns[chart.y];
  const cx = s?.columns[chart.x];

  return (
    <div className="tab-grid">
      <div className="axis-editor wide">
        <div className="axis-title">
          <b>Welche Kurve passt?</b>
        </div>
        <div className="chips">
          {MODEL_ORDER.map((m) => (
            <button key={m} type="button" className={`chip${model === m && fs?.chartId === chart.id ? ' on' : ''}`} onClick={() => set({ model: m })}>
              {MODELS[m].label}
            </button>
          ))}
        </div>
        {model === 'custom' && (
          <NumField
            wide
            label="Formel (x ist die waagerechte Größe)"
            mode="formula"
            value={formula}
            vars={['x', 'a', 'b', 'c']}
            hint="Alles außer x wird als Parameter angepasst, z. B. a*x^2 + b"
            onCommit={(t) => set({ formula: t })}
          />
        )}
        <div className="row wrap">
          <button type="button" className={`btn btn-small${chart.mode === 'range' ? ' on' : ''}`} onClick={() => patchChart(chart.id, { mode: 'range' })}>
            Bereich im Diagramm wählen
          </button>
          {chart.range && (
            <button type="button" className="btn btn-small btn-ghost" onClick={() => patchChart(chart.id, { range: null })}>
              Bereich löschen
            </button>
          )}
          {chart.range && (
            <span className="muted">
              {numText(Math.min(chart.range.x0, chart.range.x1), 3)} bis {numText(Math.max(chart.range.x0, chart.range.x1), 3)} {cx?.unit}
            </span>
          )}
        </div>
      </div>

      <div className="axis-editor wide">
        {err && <div className="warn-box">{err}</div>}
        {res && cy && cx && (
          <>
            <div className="fit-formula">{formulaText(res, cy.label, cx.label)}</div>
            <table className="fit-table">
              <tbody>
                {res.params.map((p, i) => (
                  <tr key={p}>
                    <th>{p}</th>
                    <td>
                      {numText(res.values[i])} <span className="muted">± {numText(res.errors[i], 2)}</span>
                    </td>
                  </tr>
                ))}
                <tr>
                  <th>R²</th>
                  <td>{numText(res.r2, 5)}</td>
                </tr>
                <tr>
                  <th>Abweichung (RMS)</th>
                  <td>
                    {numText(res.rmse)} {cy.unit}
                  </td>
                </tr>
                <tr>
                  <th>Punkte</th>
                  <td>{res.n}</td>
                </tr>
              </tbody>
            </table>
            {interpret(res, chart.y, chart.x, cy.unit).map((line) => (
              <div key={line} className="interp">
                <Icon name="info" size={18} /> {line}
              </div>
            ))}
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                const params: Curve['params'] = {};
                const text = model === 'custom' ? formula : MODELS[model].formula.replace(/^y\s*=\s*/, '');
                if (model === 'custom') res.params.forEach((p, i) => (params[p] = mkParam(res.values[i])));
                else return;
                const c: Curve = { id: Date.now(), text, params, color: CURVE_COLORS[chart.curves.length % CURVE_COLORS.length], visible: true };
                patchChart(chart.id, { curves: [...chart.curves, c] });
                tab.value = 'plot';
              }}
              hidden={model !== 'custom'}
            >
              Als Funktion übernehmen
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function formulaText(res: import('../../analysis').FitResult, y: string, x: string): string {
  const v = res.values.map((n) => numText(n, 4));
  const t = (s: string) => s.replace(/\+ −/g, '− ');
  switch (res.model) {
    case 'prop': return `${y} = ${v[0]}·${x}`;
    case 'line': return t(`${y} = ${v[0]}·${x} + ${v[1]}`);
    case 'quad': return t(`${y} = ${v[0]}·${x}² + ${v[1]}·${x} + ${v[2]}`);
    case 'cubic': return t(`${y} = ${v[0]}·${x}³ + ${v[1]}·${x}² + ${v[2]}·${x} + ${v[3]}`);
    case 'exp': return `${y} = ${v[0]}·e^(${v[1]}·${x})`;
    case 'decay': return `${y} = ${v[0]}·e^(−${x}/${v[1]}) + ${v[2]}`;
    case 'power': return `${y} = ${v[0]}·${x}^${v[1]}`;
    case 'hyper': return `${y} = ${v[0]}/${x} + ${v[1]}`;
    case 'sine': return `${y} = ${v[0]}·sin(${v[1]}·${x} + ${v[2]}) + ${v[3]}`;
    case 'dsine': return `${y} = ${v[0]}·e^(−${v[1]}·${x})·sin(${v[2]}·${x} + ${v[3]}) + ${v[4]}`;
    case 'gauss': return `${y} = ${v[0]}·e^(−(${x}−${v[1]})²/(2·${v[2]}²)) + ${v[3]}`;
    default: return res.params.map((p, i) => `${p} = ${v[i]}`).join(', ');
  }
}

function curveText(cv: Curve, y: string): string {
  const names = Object.keys(cv.params);
  const pars = names.map((n) => `${n} = ${numText(cv.params[n].value, 3)}`).join(', ');
  const body = cv.text.trim();
  const head = /^[a-zA-Z]\w*\s*(\(\s*\w+\s*\))?\s*=/.test(body) ? body : `${y} = ${body}`;
  return pars ? `${head}   (${pars})` : head;
}

function mkParam(value: number): Curve['params'][string] {
  const span = Math.max(10, Math.abs(value) * 2);
  return { value, min: -span, max: span };
}

// ---------------------------------------------------------------------------------------
// Funktion plotten (mit Schiebereglern)
// ---------------------------------------------------------------------------------------

const TEMPLATES: [string, string][] = [
  ['Gerade', 'm*t + b'],
  ['Weg-Zeit', 'x0 + v0*t + 0,5*a*t^2'],
  ['Sinus', 'A*sin(2*pi*f*t + p)'],
  ['Abklingen', 'A*exp(-t/T)'],
];

function paramsOf(text: string, old: Curve['params']): Curve['params'] | null {
  const p = parseExpression(text);
  if (!p.ok) return null;
  const out: Curve['params'] = {};
  for (const v of p.variables) {
    if (v === 'x' || v === 't') continue;
    out[v] = old[v] ?? { value: 1, min: -10, max: 10 };
  }
  return out;
}

function PlotTab(props: { chart: ChartState }) {
  const c = props.chart;
  const set = (id: number, patch: Partial<Curve>): void =>
    patchChart(c.id, { curves: c.curves.map((q) => (q.id === id ? { ...q, ...patch } : q)) });
  const add = (text: string): void => {
    const params = paramsOf(text, {}) ?? {};
    const curve: Curve = { id: Date.now(), text, params, color: CURVE_COLORS[c.curves.length % CURVE_COLORS.length], visible: true };
    patchChart(c.id, { curves: [...c.curves, curve] });
  };

  return (
    <div className="tab-grid">
      <div className="axis-editor wide">
        <div className="axis-title">
          <b>Eigene Funktion in das Diagramm zeichnen</b>
        </div>
        <p className="hint">Schreibe eine Formel, zum Beispiel <code>0,5*a*t^2</code>. Für jede unbekannte Größe (a, b, …) bekommst du einen Schieberegler.</p>
        <div className="chips">
          {TEMPLATES.map(([label, text]) => (
            <button key={label} type="button" className="chip" onClick={() => add(text)}>
              + {label}
            </button>
          ))}
          <button
            type="button"
            className="chip"
            onClick={() =>
              openKeypad({
                title: 'Formel eingeben',
                initial: '',
                mode: 'formula',
                vars: ['t', 'a', 'b', 'c'],
                hint: 'Dezimalkomma, Potenz mit ^, Mal-Zeichen darf fehlen (2t)',
                onCommit: (t) => add(t),
              })
            }
          >
            + Eigene Formel
          </button>
        </div>
      </div>
      {c.curves.map((cv) => (
        <div key={cv.id} className="axis-editor wide curve">
          <div className="curve-head">
            <span className="dot" style={{ background: cv.color }} />
            <button
              type="button"
              className="formula-btn"
              onClick={() =>
                openKeypad({
                  title: 'Formel ändern',
                  initial: cv.text,
                  mode: 'formula',
                  vars: ['t', ...Object.keys(cv.params)],
                  onCommit: (t) => {
                    const np = paramsOf(t, cv.params);
                    if (np) set(cv.id, { text: t, params: np });
                  },
                })
              }
            >
              y = {cv.text}
            </button>
            <button type="button" className="icon-btn small" aria-label="Ein- oder ausblenden" onClick={() => set(cv.id, { visible: !cv.visible })}>
              <Icon name="eye" size={20} />
            </button>
            <button type="button" className="icon-btn small" aria-label="Löschen" onClick={() => patchChart(c.id, { curves: c.curves.filter((q) => q.id !== cv.id) })}>
              <Icon name="trash" size={20} />
            </button>
          </div>
          {!parseExpression(cv.text).ok && <div className="warn-box">{(parseExpression(cv.text) as { error: string }).error}</div>}
          {Object.entries(cv.params).map(([name, p]) => (
            <div key={name} className="slider-row">
              <b>{name}</b>
              <input
                type="range"
                min={p.min}
                max={p.max}
                step={(p.max - p.min) / 500}
                value={p.value}
                aria-label={`Parameter ${name}`}
                onInput={(e) => set(cv.id, { params: { ...cv.params, [name]: { ...p, value: Number((e.currentTarget as HTMLInputElement).value) } } })}
              />
              <NumField
                label=""
                value={numText(p.value, 4)}
                onCommit={(t) => {
                  const v = parseNumber(t);
                  if (!Number.isFinite(v)) return;
                  const span = Math.max(Math.abs(p.max), Math.abs(p.min), Math.abs(v) * 1.5);
                  set(cv.id, { params: { ...cv.params, [name]: { value: v, min: -span, max: span } } });
                }}
              />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Werte
// ---------------------------------------------------------------------------------------

function ValuesTab(props: { chart: ChartState; series: DataSeries[] }) {
  const { chart, series } = props;
  const s = series.find((q) => q.trackId === project.activeTrackId.value) ?? series[0];
  const wrap = useRef<HTMLDivElement>(null);
  const frame = project.frame.value;
  const cols = tableCols.value.filter((id) => s?.columns[id]);
  const cx = s?.columns[chart.x];
  const cy = s?.columns[chart.y];

  useEffect(() => {
    const row = wrap.current?.querySelector('tr.cur') as HTMLElement | null;
    if (row && wrap.current) {
      const r = row.offsetTop;
      if (r < wrap.current.scrollTop || r > wrap.current.scrollTop + wrap.current.clientHeight - 40) wrap.current.scrollTop = r - 60;
    }
  }, [frame]);

  if (!s) return null;
  const range = chart.range ? { x0: Math.min(chart.range.x0, chart.range.x1), x1: Math.max(chart.range.x0, chart.range.x1) } : null;
  let stats = null as ReturnType<typeof summarize> | null;
  let area = NaN;
  if (cx && cy) {
    const idx: number[] = [];
    for (let i = 0; i < cx.values.length; i++) if (!range || (cx.values[i] >= range.x0 && cx.values[i] <= range.x1)) idx.push(i);
    stats = summarize(Float64Array.from(idx.map((i) => cy.values[i])));
    area = areaUnder(cx.values, cy.values, range ? range.x0 : -Infinity, range ? range.x1 : Infinity);
  }

  return (
    <div className="tab-grid">
      <div className="axis-editor wide">
        <div className="axis-title">
          <b>Kennwerte von {cy?.label} {range ? 'im markierten Bereich' : '(alle Punkte)'}</b>
        </div>
        {stats && stats.n > 0 && cy && cx && (
          <div className="stats">
            <div><span>Mittelwert</span><b>{numText(stats.mean)} {cy.unit}</b></div>
            <div><span>Kleinster</span><b>{numText(stats.min)} {cy.unit}</b></div>
            <div><span>Größter</span><b>{numText(stats.max)} {cy.unit}</b></div>
            <div><span>Streuung</span><b>{numText(stats.sd)} {cy.unit}</b></div>
            <div><span>Fläche unter der Kurve</span><b>{numText(area)} {cy.unit}·{cx.unit}</b></div>
          </div>
        )}
        <div className="hint">Bereich wählen: im Diagramm auf „Bereich“ tippen und mit dem Finger aufziehen.</div>
      </div>
      <div className="axis-editor wide">
        <div className="chips">
          {Object.keys(s.columns).map((id) => (
            <button
              key={id}
              type="button"
              className={`chip${tableCols.value.includes(id) ? ' on' : ''}`}
              onClick={() => (tableCols.value = tableCols.value.includes(id) ? tableCols.value.filter((q) => q !== id) : [...tableCols.value, id])}
            >
              {s.columns[id].label}
            </button>
          ))}
        </div>
        <div className="table-wrap" ref={wrap}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Bild</th>
                {cols.map((id) => (
                  <th key={id}>
                    {s.columns[id].label}
                    <small>{s.columns[id].unit}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Array.from(s.frames).slice(0, 800).map((f, i) => (
                <tr key={f} className={`${f === frame ? 'cur' : ''}${s.unsure[i] ? ' unsure' : ''}`} onClick={() => project.setFrame(f)}>
                  <td>{f + 1}</td>
                  {cols.map((id) => (
                    <td key={id}>{numText(s.columns[id].values[i], 4)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------
// Mehr: Glättung, Anzeige, Export
// ---------------------------------------------------------------------------------------

function MoreTab(props: { chart: ChartState; series: DataSeries[] }) {
  const meta = project.meta.value!;
  const sm = project.smoothingSec.value;
  const dt = meta.durationSec / Math.max(1, meta.frameCount - 1) / project.timeBase.value.timeScale;
  const n = Math.max(3, Math.round(sm / dt));
  const maxSm = Math.min(1, dt * 41);

  return (
    <div className="tab-grid">
      <div className="axis-editor wide">
        <div className="axis-title">
          <b>Glättung für Geschwindigkeit und Beschleunigung</b>
        </div>
        <div className="slider-row">
          <input
            type="range"
            min={dt * 3}
            max={maxSm}
            step={dt}
            value={sm}
            aria-label="Glättung"
            onInput={(e) => (project.smoothingSec.value = Number((e.currentTarget as HTMLInputElement).value))}
          />
          <b>{Math.round(sm * 1000)} ms</b>
        </div>
        <p className="hint">
          Es werden etwa {n} Messpunkte zusammen angeschaut. Mehr Glättung = ruhigere Kurven, aber schnelle Änderungen werden weicher. Geschwindigkeit und Beschleunigung sind sehr empfindlich gegen kleine Messfehler.
        </p>
        <label className="check-row">
          <input type="checkbox" checked={project.onlyConfident.value} onChange={(e) => (project.onlyConfident.value = (e.currentTarget as HTMLInputElement).checked)} />
          <span>Unsichere (rote) Punkte weglassen</span>
        </label>
      </div>
      <div className="axis-editor">
        <div className="axis-title">
          <b>Im Video zeigen</b>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={project.strobe.value} onChange={(e) => (project.strobe.value = (e.currentTarget as HTMLInputElement).checked)} />
          <span>Spur (Stroboskop)</span>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={project.vectors.value} onChange={(e) => (project.vectors.value = (e.currentTarget as HTMLInputElement).checked)} />
          <span>Geschwindigkeits-Pfeil</span>
        </label>
      </div>
      <div className="axis-editor">
        <div className="axis-title">
          <b>Weitergeben</b>
        </div>
        <button
          type="button"
          className="btn btn-block"
          onClick={() => {
            const ids = ['t', 'x', 'y', 's', 'vx', 'vy', 'v', 'ax', 'ay', 'a', 'ekin', 'epot', 'eges', 'px', 'py', 'p'];
            download(`${meta.name.replace(/\.[^.]+$/, '')}-messwerte.csv`, new Blob([toCsv(props.series, ids)], { type: 'text/csv;charset=utf-8' }));
          }}
        >
          <Icon name="download" /> Tabelle als CSV (Excel)
        </button>
        <button
          type="button"
          className="btn btn-block"
          onClick={() => {
            const cv = chartCanvases.get(props.chart.id);
            cv?.toBlob((b) => b && download('diagramm.png', b), 'image/png');
          }}
        >
          <Icon name="download" /> Diagramm als Bild
        </button>
      </div>
    </div>
  );
}

void extent;
void fmt;
