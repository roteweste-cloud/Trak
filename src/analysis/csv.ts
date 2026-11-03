import type { DataSeries } from '../core/types';

function fmt(v: number): string {
  if (!Number.isFinite(v)) return '';
  const a = Math.abs(v);
  const s = a !== 0 && (a < 1e-4 || a >= 1e7) ? v.toExponential(6) : String(Number(v.toPrecision(9)));
  return s.replace('.', ',');
}

/** Excel-tauglich (deutsch): Semikolon, Dezimalkomma, BOM. */
export function toCsv(series: DataSeries[], columnIds: string[]): string {
  const lines: string[] = [];
  for (const s of series) {
    const ids = columnIds.filter((id) => s.columns[id]);
    lines.push(`Objekt;${s.name}`);
    lines.push(['Bild', ...ids.map((id) => `${s.columns[id].label} in ${s.columns[id].unit}`)].join(';'));
    for (let i = 0; i < s.frames.length; i++) {
      lines.push([String(s.frames[i]), ...ids.map((id) => fmt(s.columns[id].values[i]))].join(';'));
    }
    lines.push('');
  }
  return '﻿' + lines.join('\r\n');
}
