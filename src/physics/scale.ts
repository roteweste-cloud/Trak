// Maßstab: zwei angetippte Punkte und ihre wirkliche Entfernung.

export interface Scale {
  /** Punkte im Bezugsbild (Bildpunkte der Analyse) */
  a: [number, number];
  b: [number, number];
  metres: number;
}

/** Meter je Bildpunkt; ohne Maßstab null */
export function metresPerPixel(s: Scale | null): number | null {
  if (!s) return null;
  const d = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
  return d > 1 ? s.metres / d : null;
}
