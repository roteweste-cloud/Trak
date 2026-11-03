import type { TrackPoint } from '../core/types';

/**
 * Vergleicht Vorwärts- und Rückwärtslauf. Weichen beide stark ab, ist die Stelle unsicher.
 * Lücken des Vorwärtslaufs (vorhergesagt/verloren) werden mit dem Rückwärtslauf gefüllt,
 * aber als unsicher markiert.
 */
export function reconcile(
  fwd: (TrackPoint | null)[],
  bwd: (TrackPoint | null)[],
  size: number,
): { points: (TrackPoint | null)[]; disagreements: number; filled: number } {
  const tol = Math.max(2, size * 0.08);
  let disagreements = 0;
  let filled = 0;
  const out = fwd.map((f, i) => {
    const b = bwd[i] ?? null;
    const fOk = f && (f.status === 'ok' || f.status === 'uncertain' || f.status === 'manual');
    const bOk = b && (b.status === 'ok' || b.status === 'uncertain' || b.status === 'manual');
    if (f && f.status === 'manual') return f;
    if (fOk && bOk) {
      const d = Math.hypot(f!.x - b!.x, f!.y - b!.y);
      if (d > tol && f!.status === 'ok') {
        disagreements++;
        return { ...f!, status: 'uncertain' as const, confidence: Math.min(f!.confidence, 0.4) };
      }
      return f;
    }
    if (!fOk && bOk) {
      filled++;
      return { ...b!, status: 'uncertain' as const, confidence: Math.min(b!.confidence, 0.4) };
    }
    return f;
  });
  return { points: out, disagreements, filled };
}
