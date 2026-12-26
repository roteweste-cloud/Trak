/**
 * Schritt 3 – Maßstab & Diagramme (Klasse 10 Pur + dezenter Oberstufe-Schalter):
 *  - Beim ersten Betreten (falls Maßstab fehlt): ultra-simpler 1-Schritt-Maßstab-Fokus
 *    mit blauer Linie + Finger-Lupe + Presets (0,5 m / 1 m / 2 m) + optional „Achse drehen“.
 *  - Sofort danach: interaktive Diagramme (t-s & t-v, t-a, x-y) synchron zum Video,
 *    Steigungsdreieck, Gerade/Parabel-Fit, Wertetabelle, 3-Stufen-Glättung,
 *    1-Klick-Ergebnisbild (PNG) und CSV-Export.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ChartPreset, FitModelId, SmoothingLevel, Vec2 } from '../../core/types';
import { buildCsv, downloadBlob } from '../../export/csv';
import { renderReportPng } from '../../export/png-report';
import {
  computeSlopeReadout,
  FIT_MODELS,
  fitCurve,
  formatDe,
  formatSmart,
  hasValidScale,
  metersPerPixel,
  parseDeNumber,
  parseExpression,
  scalePixelLength,
  worldToPixel,
} from '../../physics';
import { store } from '../../state/store';
import { Icon } from '../Icons';
import { ChartCanvas } from '../components/ChartCanvas';
import { openKeypad } from '../components/Keypad';
import { drawPointDot, VideoStage, type StageHandle, type StageTransform } from '../components/VideoStage';

const PRESET_DEFS: { id: ChartPreset; label: string; x: string; y: string }[] = [
  { id: 'ts_tv', label: 't-s & t-v', x: 't', y: 's' },
  { id: 'ts', label: 't-s', x: 't', y: 's' },
  { id: 'tv', label: 't-v', x: 't', y: 'v' },
  { id: 'ta', label: 't-a', x: 't', y: 'a' },
  { id: 'xy', label: 'x-y Bahn', x: 'x', y: 'y' },
];

const KLASSE10_FITS: FitModelId[] = ['line', 'quad', 'const'];
const OBERSTUFE_FITS: FitModelId[] = ['line', 'quad', 'const', 'prop', 'sine', 'dsine', 'exp', 'power', 'custom'];

const OBERSTUFE_COLS = ['t', 's', 'x', 'y', 'v', 'vx', 'vy', 'a', 'ax', 'ay', 'ekin', 'epot', 'eges', 'p'];

export function AnalyzeStep() {
  const clip = store.clip.value;
  const series = store.series.value;
  const tracks = store.tracks.value;
  const cal = store.calibration.value;
  const shift = store.shift.value;
  const frame = store.frame.value;
  const playing = store.playing.value;
  const scaleMode = store.showScaleOverlay.value;
  const fullCharts = store.chartsFullscreen.value;
  const preset = store.chartPreset.value;
  const tool = store.chartTool.value;
  const smoothing = store.smoothing.value;
  const fitModel = store.fitModel.value;
  const customFormula = store.customFormula.value;
  const fitRange = store.fitRange.value;
  const slope = store.slopeTriangle.value;
  const oberstufe = store.oberstufe.value;
  const vectors = store.vectors.value;

  const [showAxisTools, setShowAxisTools] = useState(false);
  const [reportPreview, setReportPreview] = useState<{ url: string; blob: Blob } | null>(null);
  const [plotExpr, setPlotExpr] = useState('');
  const [plotA, setPlotA] = useState(9.81);

  if (!clip) return null;

  // Aktuelle Diagramm-Achsen bestimmen
  const activeDef = PRESET_DEFS.find((d) => d.id === preset) ?? PRESET_DEFS[0];
  const primaryX = oberstufe && preset === 'tx' ? store.customXCol.value : activeDef.x;
  const primaryY = oberstufe && preset === 'tx' ? store.customYCol.value : activeDef.y;

  const firstSeries = series[0];
  const xCol = firstSeries?.columns[primaryX];
  const yCol = firstSeries?.columns[primaryY];

  // Steigungsdreieck automatisch sinnvoll initialisieren, sobald Werkzeug gewählt wird
  useEffect(() => {
    if (tool !== 'slope' || !xCol || !yCol) return;
    if (slope) return;
    const validIdx: number[] = [];
    for (let i = 0; i < xCol.values.length; i++) {
      if (Number.isFinite(xCol.values[i]) && Number.isFinite(yCol.values[i])) validIdx.push(i);
    }
    if (validIdx.length >= 2) {
      const i1 = validIdx[Math.floor(validIdx.length * 0.2)];
      const i2 = validIdx[Math.floor(validIdx.length * 0.8)];
      store.slopeTriangle.value = {
        x1: xCol.values[i1],
        y1: yCol.values[i1],
        x2: xCol.values[i2],
        y2: yCol.values[i2],
      };
    }
  }, [tool, primaryX, primaryY, xCol, yCol, slope]);

  // Fit berechnen (wenn Werkzeug == 'fit')
  const fitOut = useMemo(() => {
    if (tool !== 'fit' || !xCol || !yCol) return null;
    return fitCurve({
      model: fitModel,
      xCol,
      yCol,
      range: fitRange,
      customFormula,
    });
  }, [tool, fitModel, xCol, yCol, fitRange, customFormula]);

  const validFit = fitOut && fitOut.ok ? fitOut : null;

  // Optionaler Oberstufen-Funktionsplot
  const overlayFn = useMemo(() => {
    if (!oberstufe || !plotExpr.trim()) return null;
    const p = parseExpression(plotExpr);
    if (!p.ok) return null;
    return (x: number) => p.eval({ t: x, x, a: plotA, v0: 0, s0: 0 });
  }, [oberstufe, plotExpr, plotA]);

  // Video-Griffe im Maßstab-Modus
  const axisLen = Math.min(clip.width, clip.height) * 0.22;
  const handles: StageHandle[] = [];
  if (scaleMode) {
    handles.push(
      { id: 'p1', pos: cal.p1, color: '#2563eb' },
      { id: 'p2', pos: cal.p2, color: '#2563eb' },
    );
    if (showAxisTools) {
      handles.push(
        { id: 'origin', pos: cal.origin, color: '#ffffff', shape: 'diamond' },
        {
          id: 'axis',
          pos: {
            x: cal.origin.x + axisLen * Math.cos(cal.angleRad),
            y: cal.origin.y - axisLen * Math.sin(cal.angleRad),
          },
          color: '#ff6b1a',
          shape: 'square',
        },
      );
    }
  }

  function drawVideoOverlay(ctx: CanvasRenderingContext2D, t: StageTransform): void {
    // Stroboskop-Spur
    for (const tr of tracks) {
      const pts: { f: number; p: NonNullable<typeof tr.points[number]> }[] = [];
      for (let f = 0; f < tr.points.length; f++) {
        const p = tr.points[f];
        if (p && p.status !== 'lost') pts.push({ f, p });
      }
      if (pts.length > 1) {
        ctx.save();
        ctx.strokeStyle = tr.color + '88';
        ctx.lineWidth = 2;
        ctx.beginPath();
        pts.forEach(({ p }, idx) => {
          const s = t.toScreen(p);
          if (idx === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.stroke();
        ctx.restore();
      }
      const step = Math.max(1, Math.ceil(pts.length / 55));
      pts.forEach(({ f, p }, idx) => {
        const cur = f === frame;
        if (!cur && idx % step !== 0) return;
        drawPointDot(ctx, t.toScreen(p), tr.color, p.status, cur ? 7.5 : 3.5, cur);
      });
    }

    // Geschwindigkeits-Vektorpfeil im aktuellen Bild
    if (vectors && !scaleMode) {
      const mpp = metersPerPixel(cal);
      let vmax = 0;
      for (const s of series) {
        for (const v of s.columns.v.values) if (Number.isFinite(v) && Math.abs(v) > vmax) vmax = Math.abs(v);
      }
      if (vmax > 1e-6) {
        const tau = (0.14 * clip!.width * mpp) / vmax;
        for (const s of series) {
          const i = s.frames.indexOf(frame);
          if (i < 0) continue;
          const px = s.columns.x.values[i];
          const py = s.columns.y.values[i];
          const vx = s.columns.vx.values[i];
          const vy = s.columns.vy.values[i];
          if (![px, py, vx, vy].every(Number.isFinite)) continue;
          const a = t.toScreen(worldToPixel({ x: px, y: py }, frame, cal, shift));
          const b = t.toScreen(worldToPixel({ x: px + vx * tau, y: py + vy * tau }, frame, cal, shift));
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          ctx.save();
          ctx.strokeStyle = '#38bdf8';
          ctx.fillStyle = '#38bdf8';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x - 12 * Math.cos(ang - 0.42), b.y - 12 * Math.sin(ang - 0.42));
          ctx.lineTo(b.x - 12 * Math.cos(ang + 0.42), b.y - 12 * Math.sin(ang + 0.42));
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
    }

    // Blaue Maßstabslinie
    if (scaleMode || hasValidScale(cal)) {
      const a = t.toScreen(cal.p1);
      const b = t.toScreen(cal.p2);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = scaleMode ? 7 : 5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = scaleMode ? 4 : 2.5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      const lbl = `${formatSmart(cal.lengthM, 3)} m`;
      ctx.font = '700 14px -apple-system, system-ui, sans-serif';
      const tw = ctx.measureText(lbl).width + 14;
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5 - 16;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(mx - tw * 0.5, my - 15, tw, 24);
      ctx.fillStyle = '#93c5fd';
      ctx.textAlign = 'center';
      ctx.fillText(lbl, mx, my + 2);
      ctx.restore();
    }

    // Optionales Achsenkreuz (für schiefe Ebene / Koordinatensystem)
    if (scaleMode && showAxisTools) {
      const o = t.toScreen(cal.origin);
      const len = axisLen * t.scale;
      const ex = {
        x: o.x + len * Math.cos(cal.angleRad) * (cal.flipX ? -1 : 1),
        y: o.y - len * Math.sin(cal.angleRad) * (cal.flipX ? -1 : 1),
      };
      const ey = {
        x: o.x + len * Math.sin(cal.angleRad) * (cal.flipY ? -1 : 1),
        y: o.y - len * Math.cos(cal.angleRad) * (cal.flipY ? -1 : 1),
      };
      const drawArrow = (to: Vec2, color: string, txt: string) => {
        const ang = Math.atan2(to.y - o.y, to.x - o.x);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(o.x, o.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(to.x, to.y);
        ctx.lineTo(to.x - 11 * Math.cos(ang - 0.4), to.y - 11 * Math.sin(ang - 0.4));
        ctx.lineTo(to.x - 11 * Math.cos(ang + 0.4), to.y - 11 * Math.sin(ang + 0.4));
        ctx.closePath();
        ctx.fill();
        ctx.font = '700 15px -apple-system, system-ui, sans-serif';
        ctx.fillText(txt, to.x + 10 * Math.cos(ang), to.y + 10 * Math.sin(ang) + 5);
        ctx.restore();
      };
      drawArrow(ex, '#ef4444', 'x');
      drawArrow(ey, '#22c55e', 'y');
    }
  }

  function onHandleMove(id: string, pos: Vec2): void {
    if (id === 'p1') store.setCalibration({ p1: pos, isSet: true });
    else if (id === 'p2') store.setCalibration({ p2: pos, isSet: true });
    else if (id === 'origin') store.setCalibration({ origin: pos, customOrigin: true });
    else if (id === 'axis') {
      let ang = Math.atan2(-(pos.y - cal.origin.y), pos.x - cal.origin.x);
      const deg = (ang * 180) / Math.PI;
      const snap = Math.round(deg / 90) * 90;
      if (Math.abs(deg - snap) < 3) ang = (snap * Math.PI) / 180;
      store.setCalibration({ angleRad: ang });
    }
  }

  async function exportPng(): Promise<void> {
    if (!clip) return;
    try {
      const blob = await renderReportPng({
        title: store.title.value,
        clip,
        frameImage: store.frameImage.value,
        tracks,
        calibration: cal,
        series,
        xColId: primaryX,
        yColId: primaryY,
        fit: validFit,
        slope: tool === 'slope' ? slope : null,
      });
      const url = URL.createObjectURL(blob);
      setReportPreview({ url, blob });
    } catch {
      store.notify('Ergebnisbild konnte nicht erstellt werden.');
    }
  }

  async function shareOrDownloadReport(): Promise<void> {
    if (!reportPreview) return;
    const filename = `${store.title.value.replace(/[^a-zA-Z0-9äöüÄÖÜß_-]+/g, '_')}_Trak.png`;
    const file = new File([reportPreview.blob], filename, { type: 'image/png' });
    const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
    if (nav.share && nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: store.title.value });
        return;
      } catch {
        /* Nutzer hat Teilen abgebrochen -> Download-Fallback anbieten */
      }
    }
    downloadBlob(filename, reportPreview.blob);
  }

  function exportCsv(): void {
    const csv = buildCsv(series, oberstufe);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const filename = `${store.title.value.replace(/[^a-zA-Z0-9äöüÄÖÜß_-]+/g, '_')}_Messwerte.csv`;
    downloadBlob(filename, blob);
    store.notify('CSV-Tabelle heruntergeladen.');
  }

  const slopeInfo = tool === 'slope' && slope && xCol && yCol ? computeSlopeReadout(slope, xCol, yCol) : null;
  const availableFits = oberstufe ? OBERSTUFE_FITS : KLASSE10_FITS;

  return (
    <div
      className={`work-body analyze-layout${fullCharts && !scaleMode ? ' charts-full' : ''}${
        scaleMode ? ' scale-focus' : ''
      }`}
    >
      {/* Linke Seite: Video mit Stroboskop / Maßstab */}
      <section className="stage-pane">
        <VideoStage
          handles={handles}
          drawOverlay={drawVideoOverlay}
          onHandleDown={() => store.checkpoint()}
          onHandleMove={onHandleMove}
          hint={
            scaleMode
              ? 'Ziehe die zwei blauen Punkte genau an die Enden deines Meterstabs'
              : undefined
          }
        />

        <div className="scrubber-bar">
          <button type="button" className="icon-btn" onClick={() => store.togglePlay()} aria-label={playing ? 'Pause' : 'Abspielen'}>
            <Icon name={playing ? 'pause' : 'play'} size={18} />
          </button>
          <div className="scrubber-track">
            <input
              type="range"
              min={0}
              max={Math.max(0, clip.count - 1)}
              value={frame}
              onInput={(e) => store.setFrame(Number((e.currentTarget as HTMLInputElement).value))}
            />
            <div className="scrubber-meta">
              <span>Bild {frame + 1}/{clip.count}</span>
              <span>t = {formatDe(clip.timesSec[frame] ?? 0, 2)} s</span>
            </div>
          </div>
          {!scaleMode && (
            <button
              type="button"
              className={`icon-btn${vectors ? ' on' : ''}`}
              onClick={() => (store.vectors.value = !vectors)}
              title="Geschwindigkeitspfeil ein-/ausblenden"
            >
              <Icon name="arrowRight" size={18} />
            </button>
          )}
        </div>
      </section>

      {/* Rechte Seite: entweder 1-Schritt-Maßstab-Drawer ODER Diagramm-Studio */}
      <section className="analyze-pane">
        {scaleMode ? (
          <div className="side-scroll" style={{ background: 'var(--surface)', height: '100%' }}>
            <div>
              <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>Maßstab festlegen</h2>
              <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14.5 }}>
                Ziehe die <b style={{ color: '#2563eb' }}>blauen Punkte</b> im Bild an eine bekannte Länge (z. B. Meterstab) und wähle ihre echte Länge:
              </p>
            </div>

            <div className="chips">
              {[0.2, 0.5, 1, 2].map((len) => (
                <button
                  key={len}
                  type="button"
                  className={`chip${Math.abs(cal.lengthM - len) < 1e-6 && cal.isSet ? ' on' : ''}`}
                  onClick={() => store.setCalibration({ lengthM: len, isSet: true }, true)}
                >
                  {formatSmart(len, 2)} m
                </button>
              ))}
              <button
                type="button"
                className="chip"
                onClick={() =>
                  openKeypad({
                    title: 'Bekannte Länge in Metern',
                    initial: formatSmart(cal.lengthM, 3),
                    unit: 'm',
                    presets: [
                      { label: '10 cm (0,1 m)', value: '0,1' },
                      { label: '30 cm (0,3 m)', value: '0,3' },
                      { label: '50 cm (0,5 m)', value: '0,5' },
                      { label: '1 m', value: '1' },
                      { label: '2 m', value: '2' },
                    ],
                    onCommit: (txt) => {
                      const v = parseDeNumber(txt);
                      if (v > 0) store.setCalibration({ lengthM: v, isSet: true }, true);
                    },
                  })
                }
              >
                Eigene Länge …
              </button>
            </div>

            <div className="info-box">
              <b>{Math.round(scalePixelLength(cal))} Pixel = {formatSmart(cal.lengthM, 3)} m</b>
              <div>1 Pixel ≈ {formatDe(metersPerPixel({ ...cal, isSet: true }) * 1000, 1)} mm</div>
            </div>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setShowAxisTools(!showAxisTools)}
              >
                <Icon name="rotate" size={16} />
                <span>{showAxisTools ? 'Achsen-Werkzeuge ausblenden' : 'Optional: Achse drehen (schiefe Ebene)'}</span>
              </button>
              {showAxisTools && (
                <div className="row-wrap" style={{ marginTop: 10 }}>
                  <button type="button" className="btn btn-sm btn-soft" onClick={() => store.alignAxisToTrack()}>
                    Achse entlang der Bahn ausrichten
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => store.setCalibration({ angleRad: 0 }, true)}
                  >
                    Waagerecht (0°)
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm${cal.flipY ? ' on' : ''}`}
                    onClick={() => store.setCalibration({ flipY: !cal.flipY }, true)}
                  >
                    y umdrehen
                  </button>
                </div>
              )}
            </div>

            <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-lg btn-block"
                onClick={() => {
                  store.setCalibration({ isSet: true });
                  store.showScaleOverlay.value = false;
                }}
              >
                <Icon name="check" size={20} />
                <span>Fertig → Diagramme anzeigen</span>
              </button>
              {!cal.isSet && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost btn-block"
                  onClick={() => (store.showScaleOverlay.value = false)}
                >
                  Erstmal ohne Maßstab (in Pixeln) ansehen
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Obere Diagramm-Steuerleiste */}
            <div className="analyze-top">
              <div className="seg-group" role="tablist" aria-label="Diagrammart">
                {PRESET_DEFS.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    role="tab"
                    aria-selected={preset === d.id}
                    className={`seg-btn${preset === d.id ? ' on' : ''}`}
                    onClick={() => {
                      store.chartPreset.value = d.id;
                      store.slopeTriangle.value = null;
                      store.fitRange.value = null;
                    }}
                  >
                    {d.label}
                  </button>
                ))}
                {oberstufe && (
                  <button
                    type="button"
                    className={`seg-btn${preset === 'tx' ? ' on' : ''}`}
                    onClick={() => {
                      store.chartPreset.value = 'tx';
                      store.slopeTriangle.value = null;
                      store.fitRange.value = null;
                    }}
                  >
                    Frei
                  </button>
                )}
              </div>

              <span className="grow" />

              <button
                type="button"
                className="btn btn-sm"
                onClick={() => (store.showScaleOverlay.value = true)}
              >
                <Icon name="ruler" size={16} />
                <span>{hasValidScale(cal) ? `${formatSmart(cal.lengthM, 2)} m` : 'Maßstab'}</span>
              </button>

              <button type="button" className="btn btn-sm btn-soft" onClick={() => void exportPng()}>
                <Icon name="image" size={16} />
                <span>Bild</span>
              </button>

              <button type="button" className="btn btn-sm" onClick={exportCsv}>
                <Icon name="download" size={16} />
                <span>CSV</span>
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={() => (store.chartsFullscreen.value = !fullCharts)}
                aria-label={fullCharts ? 'Video wieder zeigen' : 'Nur Diagramme'}
                title={fullCharts ? 'Video wieder zeigen' : 'Diagramme vergrößern'}
              >
                <Icon name={fullCharts ? 'collapse' : 'expand'} size={18} />
              </button>
            </div>

            {/* Freie Achsenwahl im Oberstufen-Modus */}
            {oberstufe && preset === 'tx' && firstSeries && (
              <div className="analyze-top" style={{ background: 'var(--violet-soft)', borderBottomColor: '#ddd6fe' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--violet)' }}>y-Achse:</span>
                <div className="chips">
                  {OBERSTUFE_COLS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`chip${store.customYCol.value === id ? ' on' : ''}`}
                      style={{ minHeight: 32, padding: '0 10px', fontSize: 13 }}
                      onClick={() => (store.customYCol.value = id)}
                    >
                      {firstSeries.columns[id]?.shortLabel ?? id}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Diagramm-Fläche ODER Wertetabelle */}
            <div className="analyze-charts">
              {tool === 'table' && firstSeries ? (
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {['t', 's', 'v', 'a', ...(oberstufe ? ['x', 'y', 'ekin', 'epot'] : [])].map((id) => {
                          const c = firstSeries.columns[id];
                          return (
                            <th key={id}>
                              {c?.shortLabel ?? id} ({c?.unit})
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {Array.from({ length: firstSeries.frames.length }, (_, i) => {
                        const fIdx = firstSeries.frames[i];
                        const cols = ['t', 's', 'v', 'a', ...(oberstufe ? ['x', 'y', 'ekin', 'epot'] : [])];
                        return (
                          <tr
                            key={fIdx}
                            className={fIdx === frame ? 'cur' : ''}
                            onClick={() => store.setFrame(fIdx)}
                          >
                            {cols.map((id) => (
                              <td key={id}>{formatDe(firstSeries.columns[id]?.values[i] ?? NaN, 3)}</td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  <div className="chart-box">
                    <div className="chart-box-head">
                      <span>
                        {xCol?.shortLabel}-{yCol?.shortLabel}-Diagramm
                        <small style={{ color: 'var(--muted)', fontWeight: 500, marginLeft: 8 }}>
                          {yCol?.label} ({yCol?.unit})
                        </small>
                      </span>
                      {fitRange && tool === 'fit' && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => (store.fitRange.value = null)}
                        >
                          Ganzen Bereich nutzen
                        </button>
                      )}
                    </div>
                    <ChartCanvas
                      series={series}
                      xColId={primaryX}
                      yColId={primaryY}
                      frame={frame}
                      tool={tool}
                      fit={validFit}
                      fitRange={fitRange}
                      slope={tool === 'slope' ? slope : null}
                      overlayFn={overlayFn}
                      onSelectFrame={(f) => store.setFrame(f)}
                      onChangeSlope={(tri) => (store.slopeTriangle.value = tri)}
                      onChangeFitRange={(r) => (store.fitRange.value = r)}
                    />
                  </div>

                  {preset === 'ts_tv' && (
                    <div className="chart-box">
                      <div className="chart-box-head">
                        <span>
                          t-v-Diagramm
                          <small style={{ color: 'var(--muted)', fontWeight: 500, marginLeft: 8 }}>
                            Geschwindigkeit v ({firstSeries?.columns.v.unit})
                          </small>
                        </span>
                      </div>
                      <ChartCanvas
                        series={series}
                        xColId="t"
                        yColId="v"
                        frame={frame}
                        tool="cursor"
                        fit={null}
                        fitRange={null}
                        slope={null}
                        onSelectFrame={(f) => store.setFrame(f)}
                      />
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Untere Auswertungs-Werkzeugleiste */}
            <div className="analyze-drawer">
              <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                <div className="seg-group" role="group" aria-label="Werkzeug">
                  <button
                    type="button"
                    className={`seg-btn${tool === 'cursor' ? ' on' : ''}`}
                    onClick={() => (store.chartTool.value = 'cursor')}
                  >
                    <Icon name="hand" size={16} /> Ablesen
                  </button>
                  <button
                    type="button"
                    className={`seg-btn${tool === 'slope' ? ' on' : ''}`}
                    onClick={() => {
                      store.slopeTriangle.value = null;
                      store.chartTool.value = 'slope';
                    }}
                  >
                    <Icon name="slope" size={16} /> Steigungsdreieck
                  </button>
                  <button
                    type="button"
                    className={`seg-btn${tool === 'fit' ? ' on' : ''}`}
                    onClick={() => (store.chartTool.value = 'fit')}
                  >
                    <Icon name="curve" size={16} /> Kurve anpassen
                  </button>
                  <button
                    type="button"
                    className={`seg-btn${tool === 'table' ? ' on' : ''}`}
                    onClick={() => (store.chartTool.value = 'table')}
                  >
                    <Icon name="table" size={16} /> Tabelle
                  </button>
                </div>

                {/* 3-Stufen-Glättung */}
                <div className="row" style={{ gap: 6 }}>
                  <span style={{ fontSize: 13, color: 'var(--muted)', fontWeight: 600 }}>Glättung:</span>
                  <div className="seg-group">
                    {(
                      [
                        ['raw', 'Roh'],
                        ['normal', 'Normal'],
                        ['smooth', 'Glatt'],
                      ] as [SmoothingLevel, string][]
                    ).map(([lv, lbl]) => (
                      <button
                        key={lv}
                        type="button"
                        className={`seg-btn${smoothing === lv ? ' on' : ''}`}
                        style={{ minHeight: 32, padding: '0 10px', fontSize: 13 }}
                        onClick={() => (store.smoothing.value = lv)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Steigungsdreieck-Ausgabe */}
              {tool === 'slope' && slopeInfo && xCol && yCol && (
                <div className="result-banner green">
                  <b>
                    {slopeInfo.label}: {slopeInfo.symbol} = {formatSmart(slopeInfo.slope, 3)} {slopeInfo.unit}
                  </b>
                  <span>
                    Δ{yCol.shortLabel} = {formatSmart(slopeInfo.dy, 3)} {yCol.unit} · Δ{xCol.shortLabel} ={' '}
                    {formatSmart(slopeInfo.dx, 3)} {xCol.unit} · Ziehe die zwei grünen Punkte im Diagramm!
                  </span>
                </div>
              )}

              {/* Kurven-Anpassung (Fit) */}
              {tool === 'fit' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="chips">
                    {availableFits.map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={`chip${fitModel === m ? ' on' : ''}`}
                        style={{ minHeight: 36 }}
                        onClick={() => (store.fitModel.value = m)}
                      >
                        {FIT_MODELS[m].label}
                      </button>
                    ))}
                    {oberstufe && fitModel === 'custom' && (
                      <button
                        type="button"
                        className="chip"
                        onClick={() =>
                          openKeypad({
                            title: 'Eigene Fit-Formel',
                            initial: customFormula,
                            mode: 'formula',
                            onCommit: (f) => (store.customFormula.value = f),
                          })
                        }
                      >
                        Formel: {customFormula}
                      </button>
                    )}
                  </div>

                  {fitOut && !fitOut.ok && <div className="warn-box">{fitOut.error}</div>}
                  {validFit && (
                    <div className="result-banner">
                      <b>
                        {validFit.formulaText} &nbsp;·&nbsp; R² = {formatDe(validFit.r2, 4)}
                      </b>
                      {validFit.physicsHint.map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                      <small style={{ color: 'var(--muted)' }}>
                        Tipp: Ziehe im Diagramm einen Teilbereich auf, um z. B. nur die Fallphase anzupassen.
                      </small>
                    </div>
                  )}
                </div>
              )}

              {/* Oberstufe: schneller Funktionsplotter mit Parameter-Regler */}
              {oberstufe && tool === 'cursor' && (
                <div className="row-wrap" style={{ fontSize: 13.5 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      openKeypad({
                        title: 'Funktion einzeichnen (Parameter a)',
                        initial: plotExpr || '0,5*a*t^2',
                        mode: 'formula',
                        presets: [
                          { label: '½·a·t²', value: '0,5*a*t^2' },
                          { label: 'a·t', value: 'a*t' },
                          { label: 'sin(a·t)', value: 'sin(a*t)' },
                        ],
                        onCommit: (f) => setPlotExpr(f),
                      })
                    }
                  >
                    {plotExpr ? `Funktion: y = ${plotExpr}` : '+ Funktion einzeichnen'}
                  </button>
                  {plotExpr && (
                    <>
                      <label className="row" style={{ gap: 8 }}>
                        <b>a = {formatDe(plotA, 2)}</b>
                        <input
                          type="range"
                          min={-20}
                          max={20}
                          step={0.1}
                          value={plotA}
                          onInput={(e) => setPlotA(Number((e.currentTarget as HTMLInputElement).value))}
                        />
                      </label>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setPlotExpr('')}>
                        Ausblenden
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </section>

      {/* Ergebnisbild-Vorschau-Modal (ideal für iPadOS 15 Safari: Teilen oder Gedrückt halten -> Fotos) */}
      {reportPreview && (
        <div
          className="modal-backdrop"
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) {
              URL.revokeObjectURL(reportPreview.url);
              setReportPreview(null);
            }
          }}
        >
          <div className="modal-card wide" role="dialog" aria-label="Ergebnisbild">
            <div className="row">
              <b className="grow" style={{ fontSize: 18 }}>
                Ergebnisbild (PNG)
              </b>
              <button
                type="button"
                className="icon-btn"
                onClick={() => {
                  URL.revokeObjectURL(reportPreview.url);
                  setReportPreview(null);
                }}
              >
                <Icon name="close" />
              </button>
            </div>
            <img src={reportPreview.url} alt="Trak Ergebnisbild" className="report-preview-img" />
            <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
              <small style={{ color: 'var(--muted)' }}>
                iPad-Tipp: Tippe auf „Teilen / Sichern“ oder halte den Finger lange auf das Bild → „Zu Fotos hinzufügen“.
              </small>
              <button type="button" className="btn btn-primary" onClick={() => void shareOrDownloadReport()}>
                <Icon name="download" size={18} /> Teilen / Sichern
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
