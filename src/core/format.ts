// Zahlen, wie sie im Heft stehen: Dezimalkomma, sinnvolle Stellen.

export function fmt(v: number, digits: number): string {
  if (!Number.isFinite(v)) return '–';
  const s = v.toFixed(digits);
  return (/^-0(\.0*)?$/.test(s) ? s.slice(1) : s).replace('.', ',').replace('-', '−');
}

/** Drei zählende Ziffern, höchstens drei Nachkommastellen */
export function fmt3(v: number): string {
  const a = Math.abs(v);
  return fmt(v, a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3);
}

/** „12,5“ oder „12.5“ → 12.5 */
export function parseNumber(s: string): number | null {
  const v = Number(s.replace('−', '-').replace(',', '.'));
  return s.trim() !== '' && Number.isFinite(v) ? v : null;
}
