// Diagramm: Punkte sind echte Bilder, die Linie ist gerechnet. Wischen bewegt Video und Diagramm gemeinsam.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { clamp } from '../../core/math.ts';

export interface Curve {
  key: string;
  /** Farbname einer Größe im Lireo-Design */
  color: string;
  /** gerechnete Linie, an Stößen getrennt */
  lines: { t: number; v: number }[][];
  /** echte Bilder */
  dots: { t: number; v: number }[];
  /** Punktform und Strichart des Objekts */
  shape: number;
  /** zweite Achse (rechts) */
  right?: boolean;
  dash?: string;
}

export interface Overlay {
  color: string;
  line: { t: number; v: number }[];
}

export interface Slope {
  t0: number;
  t1: number;
  v0: number;
  v1: number;
  dt: string;
  dv: string;
}

export interface ChartProps {
  curves: Curve[];
  xLabel: ComponentChildren;
  yLabel: ComponentChildren;
  yLabelRight?: ComponentChildren;
  /** Beschriftung für Vorleseprogramme */
  title: string;
  cursor: number;
  /** Punkte, die am Zeiger hervorgehoben werden */
  marks: { t: number; v: number; color: string; right?: boolean }[];
  fit?: Overlay | null;
  slope?: Slope | null;
  /** gleiche Einheiten auf beiden Achsen (Bahnkurve) */
  square?: boolean;
  onScrub(t: number): void;
}

/** Runde Teilstriche */
export function ticks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / Math.max(1, count);
  const p = 10 ** Math.floor(Math.log10(raw));
  const s = [1, 2, 2.5, 5, 10].find((k) => k * p >= raw * 0.999)! * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / s - 1e-9) * s; v <= hi + 1e-9 * s; v += s) out.push(Math.abs(v) < 1e-9 * s ? 0 : v);
  return out;
}

export function label(v: number, step: number): string {
  // So viele Nachkommastellen, dass der Abstand der Striche genau dargestellt wird (2,5 → eine)
  let digits = 0;
  while (digits < 4 && Math.abs(step * 10 ** digits - Math.round(step * 10 ** digits)) > 1e-6) digits++;
  return v.toFixed(digits).replace('.', ',').replace('-', '−');
}

function range(list: number[], zero: boolean): [number, number] {
  let lo = zero ? 0 : Infinity;
  let hi = zero ? 0 : -Infinity;
  for (const v of list) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (hi - lo < 1e-9) hi = lo + 1;
  const pad = 0.07 * (hi - lo);
  return [lo < 0 || !zero ? lo - pad : 0, hi > 0 || !zero ? hi + pad : 0];
}

export function Chart(p: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = host.current!;
    const measure = (): void => setSize({ w: el.clientWidth, h: el.clientHeight });
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, []);

  const hasRight = p.curves.some((c) => c.right);
  const pad = { l: 58, r: hasRight ? 58 : 16, t: 26, b: 34 };
  const w = Math.max(40, size.w - pad.l - pad.r);
  const h = Math.max(30, size.h - pad.t - pad.b);

  const frame = useMemo(() => {
    const values = (right: boolean): number[] =>
      p.curves.filter((c) => !!c.right === right).flatMap((c) => [...c.lines.flat().map((q) => q.v), ...c.dots.map((q) => q.v)]);
    const times = p.curves.flatMap((c) => [...c.lines.flat().map((q) => q.t), ...c.dots.map((q) => q.t)]);
    let x = p.square ? range(times, true) : ([Math.min(0, ...times), Math.max(1e-3, ...times)] as [number, number]);
    let y = range(values(false), true);
    if (p.square) {
      const unit = Math.max((x[1] - x[0]) / w, (y[1] - y[0]) / h);
      x = [x[0], x[0] + unit * w];
      y = [y[0], y[0] + unit * h];
    }
    return { x, y, y2: range(values(true), true) };
  }, [p.curves, p.square, w, h]);

  const X = (t: number): number => pad.l + ((t - frame.x[0]) / (frame.x[1] - frame.x[0])) * w;
  const scaleY = (r: [number, number]) => (v: number): number => pad.t + h - ((v - r[0]) / (r[1] - r[0])) * h;
  const Y = scaleY(frame.y);
  const Y2 = scaleY(frame.y2);
  const xt = ticks(frame.x[0], frame.x[1], clamp(Math.round(w / 80), 2, 10));
  const yt = ticks(frame.y[0], frame.y[1], clamp(Math.round(h / 36), 2, 8));
  const y2t = hasRight ? ticks(frame.y2[0], frame.y2[1], clamp(Math.round(h / 36), 2, 8)) : [];
  const gap = (t: number[]): number => (t.length > 1 ? t[1]! - t[0]! : 1);

  const shapes = useMemo(
    () =>
      p.curves.map((c) => {
        const y = c.right ? Y2 : Y;
        const line = c.lines
          .filter((s) => s.length > 1)
          .map((s) => s.map((q, i) => `${i ? 'L' : 'M'}${X(q.t).toFixed(1)} ${y(q.v).toFixed(1)}`).join(''))
          .join('');
        // Bei 120 Bildern/s lägen die Punkte ineinander: so viele zeigen, dass sie einzeln erkennbar bleiben
        const every = Math.max(1, Math.ceil((c.dots.length * 7) / w));
        const dots = c.dots.filter((_, i) => i % every === 0).map((q) => dot(c.shape, X(q.t), y(q.v), 3)).join('');
        return { c, line, dots };
      }),
    [p.curves, frame, w, h],
  );

  const go = (e: PointerEvent): void => {
    if (e.type === 'pointermove' && !e.buttons) return;
    const el = host.current!;
    if (e.type === 'pointerdown') el.setPointerCapture(e.pointerId);
    const x = e.clientX - el.getBoundingClientRect().left;
    p.onScrub(frame.x[0] + clamp((x - pad.l) / w, 0, 1) * (frame.x[1] - frame.x[0]));
  };

  const cx = X(p.cursor);
  return (
    <div ref={host} class="tk-plot" onPointerDown={go} onPointerMove={go}>
      {size.w > 0 && (
        <svg class="lr-plot" width={size.w} height={size.h} role="img" aria-label={p.title}>
          <g class="tk-grid">
            {xt.map((t) => (
              <line key={t} x1={X(t)} x2={X(t)} y1={pad.t} y2={pad.t + h} />
            ))}
            {yt.map((v) => (
              <line key={v} x1={pad.l} x2={pad.l + w} y1={Y(v)} y2={Y(v)} />
            ))}
          </g>
          <g class="tk-axis">
            <line x1={pad.l} x2={pad.l + w} y1={Y(clamp(0, ...frame.y))} y2={Y(clamp(0, ...frame.y))} />
            <line x1={X(clamp(0, ...frame.x))} x2={X(clamp(0, ...frame.x))} y1={pad.t} y2={pad.t + h} />
          </g>
          {xt.map((t) => (
            <text key={t} x={X(t)} y={pad.t + h + 17} text-anchor="middle">
              {label(t, gap(xt))}
            </text>
          ))}
          {yt.map((v) => (
            <text key={v} x={pad.l - 7} y={Y(v) + 4.5} text-anchor="end">
              {label(v, gap(yt))}
            </text>
          ))}
          {y2t.map((v) => (
            <text key={v} x={pad.l + w + 7} y={Y2(v) + 4.5}>
              {label(v, gap(y2t))}
            </text>
          ))}
          {shapes.map(({ c, line, dots }) => (
            <g key={c.key} style={{ color: `var(--lr-q-${c.color}-card)` }}>
              <path class="tk-dots" d={dots} />
              <path class="tk-line" d={line} stroke-dasharray={c.dash} />
            </g>
          ))}
          {p.fit && p.fit.line.length > 1 && (
            <path class="tk-fit" d={p.fit.line.map((q, i) => `${i ? 'L' : 'M'}${X(q.t).toFixed(1)} ${Y(q.v).toFixed(1)}`).join('')} />
          )}
          {p.slope && <SlopeMark s={p.slope} X={X} Y={Y} right={pad.l + w} />}
          {!p.square && <line class="tk-cursor" x1={cx} x2={cx} y1={pad.t} y2={pad.t + h} />}
          {p.marks.map((m, i) => (
            <circle key={i} class="tk-mark" cx={X(m.t)} cy={(m.right ? Y2 : Y)(m.v)} r={6.5} style={{ fill: `var(--lr-q-${m.color}-card)` }} />
          ))}
          <text class="tk-label" x={pad.l - 6} y={15}>
            {p.yLabel}
          </text>
          {p.yLabelRight && (
            <text class="tk-label" x={pad.l + w + 50} y={15} text-anchor="end">
              {p.yLabelRight}
            </text>
          )}
          <text class="tk-label" x={pad.l + w} y={pad.t + h + 31} text-anchor="end">
            {p.xLabel}
          </text>
        </svg>
      )}
    </div>
  );
}

function SlopeMark({ s, X, Y, right }: { s: Slope; X(t: number): number; Y(v: number): number; right: number }) {
  const [x0, x1, y0, y1] = [X(s.t0), X(s.t1), Y(s.v0), Y(s.v1)];
  const tight = x1 + 90 > right;
  return (
    <g class="tk-slope">
      <path d={`M${x0} ${y0}L${x1} ${y0}L${x1} ${y1}Z`} />
      <path class="tk-tangent" d={`M${x0 - (x1 - x0) * 0.35} ${y0 - (y1 - y0) * 0.35}L${x1 + (x1 - x0) * 0.35} ${y1 + (y1 - y0) * 0.35}`} />
      <text x={(x0 + x1) / 2} y={y0 + (y1 <= y0 ? 16 : -7)} text-anchor="middle">
        {s.dt}
      </text>
      <text x={tight ? x0 - 7 : x1 + 7} y={(y0 + y1) / 2 + 4} text-anchor={tight ? 'end' : 'start'}>
        {s.dv}
      </text>
    </g>
  );
}

function dot(shape: number, x: number, y: number, r: number): string {
  const p = (...q: number[]): string =>
    q.reduce((s, v, i) => s + (i % 2 ? ` ${(y + v * r).toFixed(1)}` : `${i ? 'L' : 'M'}${(x + v * r).toFixed(1)}`), '') + 'Z';
  if (shape === 1) return p(-0.9, -0.9, 0.9, -0.9, 0.9, 0.9, -0.9, 0.9);
  if (shape === 2) return p(0, -1.25, 1.2, 0.9, -1.2, 0.9);
  if (shape === 3) return p(0, -1.35, 1.35, 0, 0, 1.35, -1.35, 0);
  return `M${(x - r).toFixed(1)} ${y.toFixed(1)}A${r} ${r} 0 1 0 ${(x + r).toFixed(1)} ${y.toFixed(1)}A${r} ${r} 0 1 0 ${(x - r).toFixed(1)} ${y.toFixed(1)}Z`;
}
