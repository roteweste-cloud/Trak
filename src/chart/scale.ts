/** Skalen, Teilstriche und Zoom-Rechnung der Diagramme (rein rechnerisch, ohne DOM). */

export interface Domain {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Einstellung einer Achse. auto: Bereich aus den Daten; step null: Schrittweite automatisch. */
export interface AxisSetting {
  auto: boolean;
  min: number;
  max: number;
  step: number | null;
  /** Unterteilungen zwischen zwei Hauptstrichen (0 = keine, 4 = fünf Teile) */
  minor: number;
}

export function defaultAxis(): AxisSetting {
  return { auto: true, min: 0, max: 1, step: null, minor: 0 };
}

/** Schöne Schrittweite (1, 2, 5 · 10ⁿ) für etwa `target` Striche. */
export function niceStep(range: number, target = 6): number {
  if (!(range > 0) || !Number.isFinite(range)) return 1;
  const raw = range / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  const nice = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10;
  return nice * mag;
}

export function ticks(min: number, max: number, step: number): number[] {
  if (!(step > 0)) return [];
  const out: number[] = [];
  const first = Math.ceil(min / step - 1e-9);
  const last = Math.floor(max / step + 1e-9);
  if (last - first > 400) return [];
  for (let i = first; i <= last; i++) out.push(round(i * step, step));
  return out;
}

function round(v: number, step: number): number {
  const d = Math.max(0, 3 - Math.floor(Math.log10(step)));
  return Number(v.toFixed(Math.min(d + 2, 12)));
}

export function formatTick(v: number, step: number): string {
  if (Math.abs(v) < step * 1e-9) return '0';
  const dec = Math.max(0, Math.min(8, -Math.floor(Math.log10(step) + 1e-9)));
  const a = Math.abs(v);
  if (a >= 1e6 || (a < 1e-4 && a > 0)) return v.toExponential(1).replace('.', ',');
  return v.toFixed(dec).replace('.', ',').replace('-', '−');
}

export function extent(values: ArrayLike<number>): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return min <= max ? { min, max } : null;
}

export function padExtent(e: { min: number; max: number } | null, frac = 0.06): { min: number; max: number } {
  if (!e) return { min: 0, max: 1 };
  let { min, max } = e;
  if (max - min < 1e-12) {
    const a = Math.max(1, Math.abs(min) * 0.1);
    return { min: min - a, max: max + a };
  }
  const p = (max - min) * frac;
  min -= p;
  max += p;
  return { min, max };
}

/** Zoom um einen Datenpunkt (px, py): Faktor > 1 vergrößert. */
export function zoomDomain(d: Domain, px: number, py: number, fx: number, fy: number): Domain {
  return {
    x0: px - (px - d.x0) / fx,
    x1: px + (d.x1 - px) / fx,
    y0: py - (py - d.y0) / fy,
    y1: py + (d.y1 - py) / fy,
  };
}

export function panDomain(d: Domain, dx: number, dy: number): Domain {
  return { x0: d.x0 + dx, x1: d.x1 + dx, y0: d.y0 + dy, y1: d.y1 + dy };
}

export const MIN_SPAN = 1e-9;

export function clampSpan(d: Domain): Domain {
  if (d.x1 - d.x0 < MIN_SPAN || d.y1 - d.y0 < MIN_SPAN) return d;
  return d;
}
