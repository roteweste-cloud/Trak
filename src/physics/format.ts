/** Deutsche Zahlenformatierung und Eingabe-Parsing (Komma als Dezimaltrennzeichen). */

export function formatDe(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '–';
  if (Math.abs(value) < 1e-12) value = 0;
  return value.toFixed(digits).replace('.', ',');
}

export function formatSmart(value: number, sigDigits = 3): string {
  if (!Number.isFinite(value)) return '–';
  if (Math.abs(value) < 1e-10) return '0';
  const abs = Math.abs(value);
  if (abs >= 1000 || abs < 0.001) {
    return value.toExponential(Math.max(1, sigDigits - 1)).replace('.', ',');
  }
  const fixed = Number(value.toPrecision(sigDigits)).toString();
  return fixed.replace('.', ',');
}

export function parseDeNumber(text: string): number {
  const cleaned = text.trim().replace(/\s+/g, '').replace(',', '.');
  if (!cleaned) return NaN;
  const v = Number(cleaned);
  return Number.isFinite(v) ? v : NaN;
}
