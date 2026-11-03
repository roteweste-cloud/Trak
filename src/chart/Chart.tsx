/**
 * Diagramm auf einem Canvas. Zwei Finger zoomen: waagerechtes Spreizen zoomt die x-Achse,
 * senkrechtes die y-Achse, schräges beide; die Mitte der zwei Finger schiebt. Ein Finger liest
 * ab (und springt im Video zum Bild), je nach Modus auch Bereich oder Tangente.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { FitResult } from '../analysis';
import { compileExpression, parseExpression, slopeAt } from '../analysis';
import type { DataSeries } from '../core/types';
import { patchChart, type ChartState, type Curve } from './store';
import {
  extent,
  formatTick,
  niceStep,
  padExtent,
  panDomain,
  ticks,
  zoomDomain,
  type AxisSetting,
  type Domain,
} from './scale';

export const chartCanvases = new Map<number, HTMLCanvasElement>();

export interface LegendEntry {
  color: string;
  dashed: boolean;
  text: string;
}

interface Props {
  chart: ChartState;
  series: DataSeries[];
  /** Beschriftung der Fit- und Funktionskurven (nur in der Vollbildansicht). */
  legend?: LegendEntry[];
  frame: number;
  activeTrackId: string | null;
  fit: { trackId: string; result: FitResult } | null;
  onCursor: (frame: number) => void;
  onActivate: () => void;
}

const ML = 66;
const MB = 46;
const MT = 14;
const MR = 16;

function axisRange(setting: AxisSetting, e: { min: number; max: number } | null): [number, number] {
  if (!setting.auto && setting.max > setting.min) return [setting.min, setting.max];
  const p = padExtent(e);
  return [p.min, p.max];
}

export function baseDomain(chart: ChartState, series: DataSeries[]): Domain {
  const xs: number[] = [];
  const ys: number[] = [];
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const s of series) {
    const cx = s.columns[chart.x];
    const cy = s.columns[chart.y];
    if (!cx || !cy) continue;
    const ex = extent(cx.values);
    const ey = extent(cy.values);
    if (ex) { xmin = Math.min(xmin, ex.min); xmax = Math.max(xmax, ex.max); }
    if (ey) { ymin = Math.min(ymin, ey.min); ymax = Math.max(ymax, ey.max); }
  }
  void xs;
  void ys;
  const ex = xmin <= xmax ? { min: xmin, max: xmax } : null;
  const ey = ymin <= ymax ? { min: ymin, max: ymax } : null;
  const [x0, x1] = axisRange(chart.xAxis, ex);
  const [y0, y1] = axisRange(chart.yAxis, ey);
  return { x0, x1, y0, y1 };
}

export function curveFn(c: Curve): ((x: number) => number) | null {
  const p = parseExpression(c.text.replace(/^\s*[yfa-z]\w*\s*\(\s*[xt]\s*\)\s*=|^\s*[a-zA-Z]\w*\s*=/, ''));
  if (!p.ok) return null;
  const names = Object.keys(c.params);
  const useT = p.variables.includes('t') && !p.variables.includes('x');
  const fn = compileExpression(p.ast, [useT ? 't' : 'x', ...names]);
  const vals = names.map((n) => c.params[n].value);
  return (x: number) => fn([x, ...vals]);
}

export function Chart(props: Props) {
  const { chart, series } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 400, h: 240, dpr: 1 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<
    | { kind: 'none' }
    | { kind: 'cursor' }
    | { kind: 'tangent' }
    | { kind: 'range'; edge: 'new' | 'x0' | 'x1' | 'move'; anchor: number; start: { x0: number; x1: number } | null }
    | { kind: 'pinch'; mode: 'x' | 'y' | 'xy'; d0: { dx: number; dy: number; dist: number }; mid0: { x: number; y: number }; dom0: Domain }
  >({ kind: 'none' });
  const lastTap = useRef(0);
  const propsRef = useRef(props);
  propsRef.current = props;
  const paintRef = useRef<() => void>(() => undefined);

  const base = baseDomain(chart, series);
  const dom = chart.view ?? base;

  function plotRect() {
    const { w, h } = size.current;
    const ml = w < 420 ? 54 : ML;
    return { l: ml, t: MT, w: Math.max(30, w - ml - MR), h: Math.max(30, h - MT - MB) };
  }
  const X = (x: number, p = plotRect(), d = dom) => p.l + ((x - d.x0) / (d.x1 - d.x0)) * p.w;
  const Y = (y: number, p = plotRect(), d = dom) => p.t + p.h - ((y - d.y0) / (d.y1 - d.y0)) * p.h;
  const invX = (sx: number, p = plotRect(), d = dom) => d.x0 + ((sx - p.l) / p.w) * (d.x1 - d.x0);
  const invY = (sy: number, p = plotRect(), d = dom) => d.y0 + ((p.t + p.h - sy) / p.h) * (d.y1 - d.y0);

  function paint(): void {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h, dpr } = size.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    const p = plotRect();
    const d = dom;
    if (!(d.x1 > d.x0) || !(d.y1 > d.y0)) return;

    // Teilstriche
    const stepFor = (setting: AxisSetting, range: number, px: number): number => {
      const auto = niceStep(range, Math.max(3, px / 80));
      if (setting.step && setting.step > 0 && range / setting.step <= 80) return setting.step;
      return auto;
    };
    const xs = stepFor(chart.xAxis, d.x1 - d.x0, p.w);
    const ys = stepFor(chart.yAxis, d.y1 - d.y0, p.h);
    const xt = ticks(d.x0, d.x1, xs);
    const yt = ticks(d.y0, d.y1, ys);
    const xMinor = chart.xAxis.minor > 0 && xs === chart.xAxis.step ? chart.xAxis.minor : 0;
    const yMinor = chart.yAxis.minor > 0 && ys === chart.yAxis.step ? chart.yAxis.minor : 0;

    ctx.save();
    ctx.beginPath();
    ctx.rect(p.l, p.t, p.w, p.h);
    ctx.clip();
    if (chart.grid) {
      ctx.lineWidth = 1;
      if (xMinor) {
        ctx.strokeStyle = '#eef2f6';
        ctx.beginPath();
        for (const v of ticks(d.x0 - xs, d.x1 + xs, xs / (xMinor + 1))) {
          const sx = Math.round(X(v)) + 0.5;
          ctx.moveTo(sx, p.t);
          ctx.lineTo(sx, p.t + p.h);
        }
        ctx.stroke();
      }
      if (yMinor) {
        ctx.strokeStyle = '#eef2f6';
        ctx.beginPath();
        for (const v of ticks(d.y0 - ys, d.y1 + ys, ys / (yMinor + 1))) {
          const sy = Math.round(Y(v)) + 0.5;
          ctx.moveTo(p.l, sy);
          ctx.lineTo(p.l + p.w, sy);
        }
        ctx.stroke();
      }
      ctx.strokeStyle = '#d5dde7';
      ctx.beginPath();
      for (const v of xt) {
        const sx = Math.round(X(v)) + 0.5;
        ctx.moveTo(sx, p.t);
        ctx.lineTo(sx, p.t + p.h);
      }
      for (const v of yt) {
        const sy = Math.round(Y(v)) + 0.5;
        ctx.moveTo(p.l, sy);
        ctx.lineTo(p.l + p.w, sy);
      }
      ctx.stroke();
    }
    // Nulllinien
    ctx.strokeStyle = '#8a97a8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (d.x0 < 0 && d.x1 > 0) {
      ctx.moveTo(Math.round(X(0)) + 0.5, p.t);
      ctx.lineTo(Math.round(X(0)) + 0.5, p.t + p.h);
    }
    if (d.y0 < 0 && d.y1 > 0) {
      ctx.moveTo(p.l, Math.round(Y(0)) + 0.5);
      ctx.lineTo(p.l + p.w, Math.round(Y(0)) + 0.5);
    }
    ctx.stroke();

    // Bereich für die Anpassung
    if (chart.range) {
      const a = X(Math.min(chart.range.x0, chart.range.x1));
      const b = X(Math.max(chart.range.x0, chart.range.x1));
      ctx.fillStyle = 'rgba(255,196,0,.18)';
      ctx.fillRect(a, p.t, b - a, p.h);
      ctx.strokeStyle = '#e0a800';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a, p.t);
      ctx.lineTo(a, p.t + p.h);
      ctx.moveTo(b, p.t);
      ctx.lineTo(b, p.t + p.h);
      ctx.stroke();
    }

    // Eigene Funktionen
    for (const c of chart.curves) {
      if (!c.visible) continue;
      const f = curveFn(c);
      if (!f) continue;
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 2.6;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      let pen = false;
      const n = Math.max(80, Math.round(p.w / 2));
      for (let i = 0; i <= n; i++) {
        const x = d.x0 + ((d.x1 - d.x0) * i) / n;
        const y = f(x);
        if (!Number.isFinite(y) || Math.abs(y) > 1e12) { pen = false; continue; }
        const sx = X(x);
        const sy = Y(y);
        if (!pen) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
        pen = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Anpassungskurve
    const pf = propsRef.current.fit;
    if (pf) {
      ctx.strokeStyle = '#7b2dd6';
      ctx.lineWidth = 3;
      ctx.beginPath();
      let pen = false;
      const n = Math.max(120, Math.round(p.w / 2));
      for (let i = 0; i <= n; i++) {
        const x = d.x0 + ((d.x1 - d.x0) * i) / n;
        const y = pf.result.evaluate(x);
        if (!Number.isFinite(y) || Math.abs(y) > 1e12) { pen = false; continue; }
        if (!pen) ctx.moveTo(X(x), Y(y));
        else ctx.lineTo(X(x), Y(y));
        pen = true;
      }
      ctx.stroke();
    }

    // Messdaten
    for (const s of series) {
      const cx = s.columns[chart.x];
      const cy = s.columns[chart.y];
      if (!cx || !cy) continue;
      const n = cx.values.length;
      const stride = Math.max(1, Math.floor(n / 1500));
      if (chart.lines) {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i < n; i += stride) {
          const xv = cx.values[i];
          const yv = cy.values[i];
          if (!Number.isFinite(xv) || !Number.isFinite(yv)) { pen = false; continue; }
          if (!pen) ctx.moveTo(X(xv), Y(yv));
          else ctx.lineTo(X(xv), Y(yv));
          pen = true;
        }
        ctx.stroke();
      }
      for (let i = 0; i < n; i += stride) {
        const xv = cx.values[i];
        const yv = cy.values[i];
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
        const sx = X(xv);
        const sy = Y(yv);
        if (sx < p.l - 8 || sx > p.l + p.w + 8 || sy < p.t - 8 || sy > p.t + p.h + 8) continue;
        const unsure = s.unsure[i] === 1;
        ctx.beginPath();
        ctx.arc(sx, sy, unsure ? 3.6 : 3.2, 0, Math.PI * 2);
        if (unsure) {
          ctx.strokeStyle = '#e53935';
          ctx.lineWidth = 1.8;
          ctx.stroke();
        } else {
          ctx.fillStyle = s.color;
          ctx.fill();
        }
      }
      // aktuelles Bild
      const cur = s.frames.indexOf(propsRef.current.frame);
      if (cur >= 0) {
        const xv = cx.values[cur];
        const yv = cy.values[cur];
        if (Number.isFinite(xv) && Number.isFinite(yv)) {
          const sx = X(xv);
          const sy = Y(yv);
          if (chart.x === 't') {
            ctx.strokeStyle = 'rgba(30,40,60,.35)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(sx, p.t);
            ctx.lineTo(sx, p.t + p.h);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.beginPath();
          ctx.arc(sx, sy, 8, 0, Math.PI * 2);
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#102030';
          ctx.fillStyle = s.color;
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // Tangente
    if (chart.tangent) {
      const tg = chart.tangent;
      const span = (d.x1 - d.x0) * 0.35;
      ctx.strokeStyle = '#d81b60';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(X(tg.x - span), Y(tg.y - tg.slope * span));
      ctx.lineTo(X(tg.x + span), Y(tg.y + tg.slope * span));
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X(tg.x), Y(tg.y), 5, 0, Math.PI * 2);
      ctx.fillStyle = '#d81b60';
      ctx.fill();
    }
    ctx.restore();

    // Rahmen, Beschriftung
    ctx.strokeStyle = '#5b6b7f';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(p.l + 0.5, p.t + 0.5, p.w, p.h);
    ctx.fillStyle = '#1d2b3c';
    ctx.font = '13px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const v of xt) {
      const sx = X(v);
      ctx.beginPath();
      ctx.moveTo(sx, p.t + p.h);
      ctx.lineTo(sx, p.t + p.h + 5);
      ctx.stroke();
      ctx.fillText(formatTick(v, xs), sx, p.t + p.h + 7);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const v of yt) {
      const sy = Y(v);
      ctx.beginPath();
      ctx.moveTo(p.l - 5, sy);
      ctx.lineTo(p.l, sy);
      ctx.stroke();
      ctx.fillText(formatTick(v, ys), p.l - 8, sy);
    }
    const first = series.find((s) => s.columns[chart.x] && s.columns[chart.y]);
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    if (first) {
      const cx = first.columns[chart.x];
      const cy = first.columns[chart.y];
      ctx.fillText(`${cx.label} in ${cx.unit}`, p.l + p.w / 2, h - 6);
      ctx.save();
      ctx.translate(14, p.t + p.h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${cy.label} in ${cy.unit}`, 0, 0);
      ctx.restore();
    }
    if (series.length > 1) {
      ctx.textAlign = 'left';
      let ly = p.t + 16;
      for (const s of series) {
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(p.l + 14, ly - 4, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1d2b3c';
        ctx.font = '13px system-ui, sans-serif';
        ctx.fillText(s.name, p.l + 24, ly);
        ly += 18;
      }
    }
    const legend = propsRef.current.legend;
    if (legend && legend.length) {
      ctx.font = '600 15px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const lh = 24;
      const maxText = p.w - 70;
      const lines = legend.map((e) => {
        let t = e.text;
        while (t.length > 4 && ctx.measureText(t).width > maxText) t = t.slice(0, -2);
        return t === e.text ? t : `${t}…`;
      });
      const bw = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 54;
      const bx = p.l + p.w - bw - 8;
      const by = p.t + 8;
      ctx.fillStyle = 'rgba(255,255,255,.9)';
      ctx.fillRect(bx, by, bw, lines.length * lh + 8);
      ctx.strokeStyle = '#c3cfdd';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw, lines.length * lh + 8);
      lines.forEach((t, i) => {
        const e = legend[i];
        const yy = by + 8 + i * lh + 14;
        ctx.strokeStyle = e.color;
        ctx.lineWidth = 3;
        ctx.setLineDash(e.dashed ? [6, 4] : []);
        ctx.beginPath();
        ctx.moveTo(bx + 8, yy - 5);
        ctx.lineTo(bx + 32, yy - 5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#1d2b3c';
        ctx.fillText(t, bx + 40, yy);
      });
    }
  }

  paintRef.current = paint;

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    chartCanvases.set(chart.id, canvas);
    const apply = (): void => {
      const r = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size.current = { w: Math.max(80, r.width), h: Math.max(80, r.height), dpr };
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      paintRef.current();
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
      chartCanvases.delete(chart.id);
    };
  }, [chart.id]);

  useEffect(() => {
    paint();
  });

  function local(e: PointerEvent): { x: number; y: number } {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function nearest(sx: number, sy: number): { frame: number; s: DataSeries; i: number } | null {
    let best: { frame: number; s: DataSeries; i: number; d: number } | null = null;
    for (const s of series) {
      const cx = s.columns[chart.x];
      const cy = s.columns[chart.y];
      if (!cx || !cy) continue;
      for (let i = 0; i < cx.values.length; i++) {
        const xv = cx.values[i];
        const yv = cy.values[i];
        if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
        const dx = X(xv) - sx;
        const dy = Y(yv) - sy;
        const d = dx * dx + dy * dy * 0.12;
        if (!best || d < best.d) best = { frame: s.frames[i], s, i, d };
      }
    }
    return best;
  }

  function setTangent(sx: number): void {
    const act = series.find((s) => s.trackId === propsRef.current.activeTrackId) ?? series[0];
    if (!act) return;
    const cx = act.columns[chart.x];
    const cy = act.columns[chart.y];
    if (!cx || !cy) return;
    const x = invX(sx);
    // Halbbreite: etwa 4 Messpunkte
    let spanSum = 0;
    let cnt = 0;
    for (let i = 1; i < cx.values.length; i++) {
      const dxv = Math.abs(cx.values[i] - cx.values[i - 1]);
      if (Number.isFinite(dxv) && dxv > 0) { spanSum += dxv; cnt++; }
    }
    const half = cnt ? (spanSum / cnt) * 3.5 : (dom.x1 - dom.x0) * 0.03;
    const r = slopeAt(cx.values, cy.values, x, half);
    if (r) patchChart(chart.id, { tangent: { x, y: r.y, slope: r.slope } });
  }

  function onDown(e: PointerEvent): void {
    propsRef.current.onActivate();
    const canvas = canvasRef.current!;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* manche Browser lehnen das ab; die Geste funktioniert auch so */
    }
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      const mode: 'x' | 'y' | 'xy' = dy < dx * 0.45 ? 'x' : dx < dy * 0.45 ? 'y' : 'xy';
      gesture.current = {
        kind: 'pinch',
        mode,
        d0: { dx: Math.max(12, dx), dy: Math.max(12, dy), dist: Math.max(12, Math.hypot(dx, dy)) },
        mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        dom0: { ...dom },
      };
      return;
    }
    if (pointers.current.size > 2) return;
    const now = performance.now();
    const double = now - lastTap.current < 320;
    lastTap.current = now;
    if (double && chart.mode === 'cursor') {
      patchChart(chart.id, { view: null });
      return;
    }
    if (chart.mode === 'cursor') {
      gesture.current = { kind: 'cursor' };
      const n = nearest(pt.x, pt.y);
      if (n) propsRef.current.onCursor(n.frame);
    } else if (chart.mode === 'tangent') {
      gesture.current = { kind: 'tangent' };
      setTangent(pt.x);
    } else {
      const x = invX(pt.x);
      const r = chart.range;
      if (r) {
        const a = X(Math.min(r.x0, r.x1));
        const b = X(Math.max(r.x0, r.x1));
        if (Math.abs(pt.x - a) < 26) {
          gesture.current = { kind: 'range', edge: 'x0', anchor: x, start: r };
          return;
        }
        if (Math.abs(pt.x - b) < 26) {
          gesture.current = { kind: 'range', edge: 'x1', anchor: x, start: r };
          return;
        }
        if (pt.x > a && pt.x < b) {
          gesture.current = { kind: 'range', edge: 'move', anchor: x, start: r };
          return;
        }
      }
      gesture.current = { kind: 'range', edge: 'new', anchor: x, start: null };
      patchChart(chart.id, { range: { x0: x, x1: x } });
    }
  }

  function onMove(e: PointerEvent): void {
    if (!pointers.current.has(e.pointerId)) return;
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    const g = gesture.current;
    if (g.kind === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dx = Math.max(12, Math.abs(a.x - b.x));
      const dy = Math.max(12, Math.abs(a.y - b.y));
      const dist = Math.max(12, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const fx = g.mode === 'x' ? dx / g.d0.dx : g.mode === 'xy' ? dist / g.d0.dist : 1;
      const fy = g.mode === 'y' ? dy / g.d0.dy : g.mode === 'xy' ? dist / g.d0.dist : 1;
      const p = plotRect();
      const d0 = g.dom0;
      // Datenpunkt unter der Anfangsmitte
      const px = invX(g.mid0.x, p, d0);
      const py = invY(g.mid0.y, p, d0);
      let nd = zoomDomain(d0, px, py, Math.max(0.02, Math.min(500, fx)), Math.max(0.02, Math.min(500, fy)));
      // Mitte bewegt sich: verschieben
      const moveX = ((mid.x - g.mid0.x) / p.w) * (nd.x1 - nd.x0);
      const moveY = ((mid.y - g.mid0.y) / p.h) * (nd.y1 - nd.y0);
      nd = panDomain(nd, -moveX, moveY);
      patchChart(chart.id, { view: nd });
      return;
    }
    if (g.kind === 'cursor') {
      const n = nearest(pt.x, pt.y);
      if (n) propsRef.current.onCursor(n.frame);
    } else if (g.kind === 'tangent') {
      setTangent(pt.x);
    } else if (g.kind === 'range') {
      const x = invX(pt.x);
      if (g.edge === 'new') patchChart(chart.id, { range: { x0: g.anchor, x1: x } });
      else if (g.start) {
        const lo = Math.min(g.start.x0, g.start.x1);
        const hi = Math.max(g.start.x0, g.start.x1);
        if (g.edge === 'x0') patchChart(chart.id, { range: { x0: x, x1: hi } });
        else if (g.edge === 'x1') patchChart(chart.id, { range: { x0: lo, x1: x } });
        else patchChart(chart.id, { range: { x0: lo + (x - g.anchor), x1: hi + (x - g.anchor) } });
      }
    }
  }

  function onUp(e: PointerEvent): void {
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g.kind === 'pinch') {
      if (pointers.current.size < 2) gesture.current = { kind: 'none' };
      return;
    }
    if (g.kind === 'range') {
      const r = chart.range;
      const c = charts_range_norm(r);
      if (c && c.x1 - c.x0 < (dom.x1 - dom.x0) * 0.004) patchChart(chart.id, { range: null });
      else if (c) patchChart(chart.id, { range: c });
    }
    gesture.current = { kind: 'none' };
  }

  function charts_range_norm(r: ChartState['range']): { x0: number; x1: number } | null {
    if (!r) return null;
    return { x0: Math.min(r.x0, r.x1), x1: Math.max(r.x0, r.x1) };
  }

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const sx = e.clientX - r.left;
      const sy = e.clientY - r.top;
      const f = Math.exp(-e.deltaY * 0.0018);
      const px = invX(sx);
      const py = invY(sy);
      patchChart(chart.id, {
        view: zoomDomain(dom, px, py, e.altKey ? 1 : f, e.shiftKey ? 1 : f),
      });
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  });

  return (
    <div className="chart-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="chart-canvas"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      />
    </div>
  );
}
