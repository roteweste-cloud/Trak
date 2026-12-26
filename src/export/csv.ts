/**
 * CSV-Export im deutschen Tabellenformat (UTF-8-BOM, Semikolon, Dezimalkomma)
 * – öffnet sich direkt sauber in Excel, Apple Numbers und GeoGebra.
 */
import type { DataSeries } from '../core/types';
import { formatDe } from '../physics/format';

export function buildCsv(series: DataSeries[], includeOberstufe: boolean): string {
  const baseCols = ['t', 's', 'x', 'y', 'v', 'a'];
  const extraCols = ['vx', 'vy', 'ax', 'ay', 'ekin', 'epot', 'eges', 'p'];
  const colIds = includeOberstufe ? [...baseCols, ...extraCols] : baseCols;

  const lines: string[] = [];
  for (const s of series) {
    if (series.length > 1) lines.push(`# ${s.trackName}`);
    const header = colIds
      .map((id) => {
        const c = s.columns[id];
        return c ? `${c.shortLabel} [${c.unit}]` : id;
      })
      .join(';');
    lines.push(header);

    for (let i = 0; i < s.frames.length; i++) {
      const row = colIds.map((id) => {
        const val = s.columns[id]?.values[i];
        return val !== undefined && Number.isFinite(val) ? formatDe(val, 4) : '';
      });
      lines.push(row.join(';'));
    }
    if (series.length > 1) lines.push('');
  }
  return '\uFEFF' + lines.join('\r\n');
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
