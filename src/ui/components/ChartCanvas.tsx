/**
 * Interaktives Canvas-2D-Physikdiagramm für Klasse 10 & Oberstufe:
 *  - Live-Cursor synchron zum Videobild (Finger übers Diagramm bewegt das Video!)
 *  - Interaktives Steigungsdreieck mit 2 großen Touch-Griffen direkt auf der Kurve
 *  - Kurven-Anpassung (Fit) + optionales Aufziehen eines Teilbereichs
 *  - Optionaler Funktionsplotter (Oberstufe)
 *  - Pinch-Zoom & Doppeltipp für „Alles zeigen“
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChartTool, DataSeries, FitResult, SlopeTriangle } from '../../core/types';
import { computeSlopeReadout, formatSmart } from '../../physics';

function niceTicks(lo: number, hi: number, target = 6): number[] {
  const span = Math.max(1e-9, hi - lo);
  const raw = span / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10) * mag;
  const start = Math.ceil(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
    if (out.length > 24) break;
  }
  return out;
}

export function ChartCanvas(props: {
  series: DataSeries[];
  xColId: string;
  yColId: string;
  frame: number;
  tool: ChartTool;
  fit: FitResult | null;
  fitRange: { x0: number; x1: number } | null;
  slope: SlopeTriangle | null;
  overlayFn?: ((x: number) => number) | null;
  onSelectFrame: (frame: number) => void;
  onChangeSlope?: (tri: SlopeTriangle) => void;
  onChangeFitRange?: (r: { x0: number; x1: number } | null) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 460, h: 240 });
  const [view, setView] = useState<{ x0: number; x1: number; y0: number; y1: number } | null>(null);
  const lastTapRef = useRef(0);

  // Bei Achsenwechsel Zoom zurücksetzen
  useEffect(() => {
    setView(null);
  }, [props.xColId, props.yColId]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width > 20 && r.height > 20) setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Basis-Wertebereich aus den Daten berechnen
  let dX0 = Infinity, dX1 = -Infinity, dY0 = Infinity, dY1 = -Infinity;
  for (const s of props.series) {
    const cx = s.columns[props.xColId];
    const cy = s.columns[props.yColId];
    if (!cx || !cy) continue;
    for (let i = 0; i < cx.values.length; i++) {
      const xv = cx.values[i];
      const yv = cy.values[i];
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      if (xv < dX0) dX0 = xv;
      if (xv > dX1) dX1 = xv;
      if (yv < dY0) dY0 = yv;
      if (yv > dY1) dY1 = yv;
    }
  }
  if (!Number.isFinite(dX0)) {
    dX0 = 0; dX1 = 1; dY0 = 0; dY1 = 1;
  }
  // Für Klasse-10-Zeitdiagramme sinnvoll bei 0 beginnen, falls nahe 0
  if (props.xColId === 't' && dX0 > 0 && dX0 < (dX1 - dX0) * 0.2) dX0 = 0;
  if (props.yColId === 's' && dY0 > 0 && dY0 < (dY1 - dY0) * 0.25) dY0 = 0;

  const padX = Math.max(1e-4, (dX1 - dX0) * 0.06);
  const padY = Math.max(1e-4, (dY1 - dY0) * 0.12);
  const dom = view ?? { x0: dX0 - padX * 0.4, x1: dX1 + padX, y0: dY0 - padY, y1: dY1 + padY };

  const pad = { l: 68, r: 16, t: 14, b: 40 };
  const plotW = Math.max(20, size.w - pad.l - pad.r);
  const plotH = Math.max(20, size.h - pad.t - pad.b);

  const toPxX = (x: number) => pad.l + ((x - dom.x0) / Math.max(1e-9, dom.x1 - dom.x0)) * plotW;
  const toPxY = (y: number) => pad.t + plotH - ((y - dom.y0) / Math.max(1e-9, dom.y1 - dom.y0)) * plotH;
  const toValX = (px: number) => dom.x0 + ((px - pad.l) / plotW) * (dom.x1 - dom.x0);

  const first = props.series[0];
  const xCol = first?.columns[props.xColId];
  const yCol = first?.columns[props.yColId];

  // Nächsten Datenpunkt zu einer X-Position finden (für Cursor & Steigungsdreieck-Einrasten)
  function nearestDataPoint(px: number): { frame: number; x: number; y: number } | null {
    if (!first || !xCol || !yCol) return null;
    const vx = toValX(px);
    let bestI = -1;
    let bestD = Infinity;
    for (let i = 0; i < xCol.values.length; i++) {
      const xv = xCol.values[i];
      const yv = yCol.values[i];
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      const d = Math.abs(xv - vx);
      if (d < bestD) {
        bestD = d;
        bestI = i;
      }
    }
    if (bestI < 0) return null;
    return { frame: first.frames[bestI], x: xCol.values[bestI], y: yCol.values[bestI] };
  }

  // Zeichnen
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.fillStyle = '#fafcff';
    ctx.fillRect(pad.l, pad.t, plotW, plotH);

    // Gitternetz & Ticks
    const xTicks = niceTicks(dom.x0, dom.x1, Math.max(4, Math.floor(plotW / 75)));
    const yTicks = niceTicks(dom.y0, dom.y1, Math.max(4, Math.floor(plotH / 46)));
    ctx.font = '500 12px -apple-system, system-ui, sans-serif';

    for (const tx of xTicks) {
      const sx = toPxX(tx);
      ctx.strokeStyle = Math.abs(tx) < 1e-9 ? '#cbd5e1' : '#e8eef6';
      ctx.lineWidth = Math.abs(tx) < 1e-9 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(sx, pad.t);
      ctx.lineTo(sx, pad.t + plotH);
      ctx.stroke();
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'center';
      ctx.fillText(formatSmart(tx, 3), sx, pad.t + plotH + 16);
    }
    for (const ty of yTicks) {
      const sy = toPxY(ty);
      ctx.strokeStyle = Math.abs(ty) < 1e-9 ? '#cbd5e1' : '#e8eef6';
      ctx.lineWidth = Math.abs(ty) < 1e-9 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, sy);
      ctx.lineTo(pad.l + plotW, sy);
      ctx.stroke();
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'right';
      ctx.fillText(formatSmart(ty, 3), pad.l - 7, sy + 4);
    }

    // Achsenrahmen & Beschriftung
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(pad.l, pad.t, plotW, plotH);

    if (xCol) {
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 12.5px -apple-system, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${xCol.label} in ${xCol.unit}`, pad.l + plotW * 0.5, size.h - 6);
    }
    if (yCol) {
      ctx.save();
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 12.5px -apple-system, system-ui, sans-serif';
      ctx.translate(15, pad.t + plotH * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.fillText(`${yCol.shortLabel} (${yCol.unit})`, 0, 0);
      ctx.restore();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, pad.t, plotW, plotH);
    ctx.clip();

    // Markierter Fit-Teilbereich
    if (props.fitRange) {
      const rx0 = toPxX(Math.min(props.fitRange.x0, props.fitRange.x1));
      const rx1 = toPxX(Math.max(props.fitRange.x0, props.fitRange.x1));
      ctx.fillStyle = 'rgba(124, 58, 237, 0.09)';
      ctx.fillRect(rx0, pad.t, rx1 - rx0, plotH);
      ctx.strokeStyle = 'rgba(124, 58, 237, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(rx0, pad.t);
      ctx.lineTo(rx0, pad.t + plotH);
      ctx.moveTo(rx1, pad.t);
      ctx.lineTo(rx1, pad.t + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Datenreihen
    for (const s of props.series) {
      const cx = s.columns[props.xColId];
      const cy = s.columns[props.yColId];
      if (!cx || !cy) continue;

      ctx.strokeStyle = s.color + '66';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < cx.values.length; i++) {
        const xv = cx.values[i];
        const yv = cy.values[i];
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
        const sx = toPxX(xv);
        const sy = toPxY(yv);
        if (!started) { ctx.moveTo(sx, sy); started = true; }
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      for (let i = 0; i < cx.values.length; i++) {
        const xv = cx.values[i];
        const yv = cy.values[i];
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
        const isCur = s.frames[i] === props.frame;
        const isUnc = s.statuses[i] === 'uncertain' || s.statuses[i] === 'predicted';
        ctx.fillStyle = isUnc ? '#f59e0b' : s.color;
        ctx.beginPath();
        ctx.arc(toPxX(xv), toPxY(yv), isCur ? 6.5 : 3.8, 0, Math.PI * 2);
        ctx.fill();
        if (isCur) {
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
    }

    // Fit-Kurve
    if (props.fit) {
      ctx.strokeStyle = '#7c3aed';
      ctx.lineWidth = 3;
      ctx.beginPath();
      let started = false;
      const fx0 = props.fitRange ? Math.min(props.fitRange.x0, props.fitRange.x1) : dom.x0;
      const fx1 = props.fitRange ? Math.max(props.fitRange.x0, props.fitRange.x1) : dom.x1;
      for (let i = 0; i <= 140; i++) {
        const xv = fx0 + ((fx1 - fx0) * i) / 140;
        const yv = props.fit.evalAt(xv);
        if (!Number.isFinite(yv)) continue;
        const sx = toPxX(xv);
        const sy = toPxY(yv);
        if (!started) { ctx.moveTo(sx, sy); started = true; }
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }

    // Oberstufen-Funktionsplot-Overlay
    if (props.overlayFn) {
      ctx.strokeStyle = '#db2777';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 140; i++) {
        const xv = dom.x0 + ((dom.x1 - dom.x0) * i) / 140;
        const yv = props.overlayFn(xv);
        if (!Number.isFinite(yv)) continue;
        const sx = toPxX(xv);
        const sy = toPxY(yv);
        if (!started) { ctx.moveTo(sx, sy); started = true; }
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Interaktives Steigungsdreieck
    if (props.slope && xCol && yCol) {
      const p1 = { x: toPxX(props.slope.x1), y: toPxY(props.slope.y1) };
      const p2 = { x: toPxX(props.slope.x2), y: toPxY(props.slope.y2) };
      const corner = { x: p2.x, y: p1.y };
      const ro = computeSlopeReadout(props.slope, xCol, yCol);

      ctx.fillStyle = 'rgba(5, 150, 105, 0.14)';
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(corner.x, corner.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#059669';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(corner.x, corner.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Beschriftungen Δx & Δy direkt am Dreieck
      ctx.font = '700 12px -apple-system, system-ui, sans-serif';
      ctx.fillStyle = '#065f46';
      ctx.textAlign = 'center';
      ctx.fillText(`Δ${xCol.shortLabel} = ${formatSmart(ro.dx, 3)} ${xCol.unit}`, (p1.x + corner.x) * 0.5, corner.y + (p2.y < p1.y ? 16 : -6));
      ctx.textAlign = p2.x >= p1.x ? 'left' : 'right';
      ctx.fillText(
        `Δ${yCol.shortLabel} = ${formatSmart(ro.dy, 3)} ${yCol.unit}`,
        corner.x + (p2.x >= p1.x ? 7 : -7),
        (corner.y + p2.y) * 0.5 + 4,
      );

      // Zwei griffige Touch-Anfasser
      for (const pt of [p1, p2]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
        ctx.fillStyle = '#059669';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
    }

    // Aktueller Video-Frame-Cursor (vertikale Leitlinie + Wert-Tooltip)
    if (first && xCol && yCol) {
      const idx = first.frames.indexOf(props.frame);
      if (idx >= 0) {
        const xv = xCol.values[idx];
        const yv = yCol.values[idx];
        if (Number.isFinite(xv)) {
          const sx = toPxX(xv);
          ctx.strokeStyle = 'rgba(29, 78, 216, 0.35)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(sx, pad.t);
          ctx.lineTo(sx, pad.t + plotH);
          ctx.stroke();

          if (Number.isFinite(yv)) {
            const label = `${xCol.shortLabel} = ${formatSmart(xv, 3)} ${xCol.unit}  ·  ${yCol.shortLabel} = ${formatSmart(yv, 3)} ${yCol.unit}`;
            ctx.font = '700 12px -apple-system, system-ui, sans-serif';
            const tw = ctx.measureText(label).width + 16;
            const bx = Math.max(pad.l + 6, Math.min(pad.l + plotW - tw - 6, sx - tw * 0.5));
            const by = pad.t + 6;
            ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
            ctx.fillRect(bx, by, tw, 24);
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'left';
            ctx.fillText(label, bx + 8, by + 16);
          }
        }
      }
    }

    ctx.restore();
  }, [size, dom.x0, dom.x1, dom.y0, dom.y1, props.series, props.xColId, props.yColId, props.frame, props.fit, props.fitRange, props.slope, props.overlayFn]);

  // Pointer-Steuerung: Cursor-Scrubbing, Steigungsdreieck-Griffe, Fit-Bereich & Pinch-Zoom
  const dragModeRef = useRef<'none' | 'cursor' | 'slope1' | 'slope2' | 'range'>('none');
  const rangeStartXRef = useRef<number>(0);

  function localX(e: PointerEvent): { x: number; y: number } {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e: PointerEvent): void {
    const pt = localX(e);
    const now = performance.now();
    if (now - lastTapRef.current < 280) {
      setView(null);
      lastTapRef.current = 0;
      return;
    }
    lastTapRef.current = now;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    if (props.tool === 'slope' && props.slope) {
      const p1 = { x: toPxX(props.slope.x1), y: toPxY(props.slope.y1) };
      const p2 = { x: toPxX(props.slope.x2), y: toPxY(props.slope.y2) };
      const d1 = Math.hypot(pt.x - p1.x, pt.y - p1.y);
      const d2 = Math.hypot(pt.x - p2.x, pt.y - p2.y);
      if (d1 < 34 || d2 < 34) {
        dragModeRef.current = d1 <= d2 ? 'slope1' : 'slope2';
        return;
      }
    }

    if (props.tool === 'fit' && props.onChangeFitRange) {
      dragModeRef.current = 'range';
      const vx = toValX(pt.x);
      rangeStartXRef.current = vx;
      return;
    }

    dragModeRef.current = 'cursor';
    const hit = nearestDataPoint(pt.x);
    if (hit) props.onSelectFrame(hit.frame);
  }

  function onPointerMove(e: PointerEvent): void {
    const mode = dragModeRef.current;
    if (mode === 'none') return;
    const pt = localX(e);

    if (mode === 'cursor') {
      const hit = nearestDataPoint(pt.x);
      if (hit) props.onSelectFrame(hit.frame);
    } else if ((mode === 'slope1' || mode === 'slope2') && props.slope && props.onChangeSlope) {
      const hit = nearestDataPoint(pt.x);
      if (!hit) return;
      if (mode === 'slope1') {
        props.onChangeSlope({ ...props.slope, x1: hit.x, y1: hit.y });
      } else {
        props.onChangeSlope({ ...props.slope, x2: hit.x, y2: hit.y });
      }
      props.onSelectFrame(hit.frame);
    } else if (mode === 'range' && props.onChangeFitRange) {
      const vx = toValX(pt.x);
      if (Math.abs(vx - rangeStartXRef.current) > (dom.x1 - dom.x0) * 0.03) {
        props.onChangeFitRange({ x0: rangeStartXRef.current, x1: vx });
      }
    }
  }

  function onPointerUp(): void {
    dragModeRef.current = 'none';
  }

  return (
    <div ref={hostRef} className="chart-canvas-host">
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
    </div>
  );
}
