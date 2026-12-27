// Tabelle als CSV, so wie deutsches Excel, Numbers und LibreOffice sie lesen: Semikolon und Dezimalkomma.

import type { Resolved } from '../ui/series.ts';

export interface Table {
  head: string[];
  rows: { t: number; cells: (number | null)[] }[];
}

/** Eine Zeile je Bild; Größen aus der gerechneten Kurve, Orte aus den Messpunkten */
export function tableOf(list: Resolved[], several: boolean): Table {
  // Zeilen sind die Bilder dieses Videos; frühere Versuche haben andere Bildzeiten und werden dort abgelesen
  const now = list.filter((r) => !r.past);
  const times: number[] = [];
  for (const t of (now.length ? now : list).flatMap((r) => r.m.t.map((q) => q + r.shift)).sort((a, b) => a - b)) if (!times.length || t - times[times.length - 1]! > 5e-4) times.push(t);
  const exact = (r: Resolved, t: number): number | undefined => {
    if (r.d.order > 0 || r.d.needsMass || r.dots.length !== r.m.t.length) return undefined;
    const i = r.m.t.findIndex((q) => Math.abs(q + r.shift - t) < 5e-4);
    return r.dots[i]?.v;
  };
  return {
    head: ['t in s', ...list.map((r) => `${r.d.symbol.filter(Boolean).join('_')} in ${r.d.unit}${several ? ` (${r.name})` : ''}`)],
    rows: times.map((t) => ({ t, cells: list.map((r) => exact(r, t) ?? r.at(t)) })),
  };
}

const number = (v: number | null, digits: number): string => (v === null || !Number.isFinite(v) ? '' : v.toFixed(digits).replace('.', ','));

export const csvOf = (t: Table): string =>
  '\ufeff' + [t.head.join(';'), ...t.rows.map((r) => [number(r.t, 4), ...r.cells.map((c) => number(c, 4))].join(';'))].join('\r\n');
