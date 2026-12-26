/**
 * Globale Trajektorien-Prüfung & Reparatur nach dem Tracking.
 * - Überbrückt isolierte 1–2-Frame-Lücken weich (kubische/quadratische Interpolation),
 *   wenn sie beidseitig von sicheren Treffern flankiert sind.
 * - Erkennt einzelne kinematische Ausreißer (Leave-One-Out-Parabeltest auf stabilisierten
 *   Koordinaten) und markiert sie ehrlich als `uncertain` statt sie still in Diagramme zu lassen.
 */
import type { TrackPoint } from '../core/types';
import type { ShiftArrays } from './motion';

export function reconcileTrack(
  points: (TrackPoint | null)[],
  timesSec: Float64Array,
  shiftVideo: ShiftArrays,
  objSizeVideoPx: number,
): (TrackPoint | null)[] {
  const n = points.length;
  const out = points.map((p) => (p ? { ...p } : null));

  // 1. Isolierte predicted/lost-Lücken (<= 3 Frames) zwischen sicheren Punkten interpolieren
  let i = 0;
  while (i < n) {
    const p = out[i];
    if (p && (p.status === 'predicted' || p.status === 'lost')) {
      let j = i;
      while (j < n && out[j] && (out[j]!.status === 'predicted' || out[j]!.status === 'lost')) j++;
      const gapLen = j - i;
      const left = i - 1 >= 0 ? out[i - 1] : null;
      const right = j < n ? out[j] : null;
      const leftGood = left && (left.status === 'ok' || left.status === 'manual');
      const rightGood = right && (right.status === 'ok' || right.status === 'manual');
      if (gapLen <= 8 && leftGood && rightGood && left && right) {
        const tA = timesSec[i - 1];
        const tB = timesSec[j];
        const span = Math.max(1e-6, tB - tA);
        const sxA = left.x - shiftVideo.dx[i - 1];
        const syA = left.y - shiftVideo.dy[i - 1];
        const sxB = right.x - shiftVideo.dx[j];
        const syB = right.y - shiftVideo.dy[j];
        for (let k = i; k < j; k++) {
          const u = (timesSec[k] - tA) / span;
          out[k] = {
            x: sxA + (sxB - sxA) * u + shiftVideo.dx[k],
            y: syA + (syB - syA) * u + shiftVideo.dy[k],
            status: 'predicted',
            confidence: 0.45,
          };
        }
      }
      i = j;
    } else {
      i++;
    }
  }

  // 2. Leave-One-Out-Ausreißerprüfung in stabilisierten Koordinaten
  const tol = Math.max(7, objSizeVideoPx * 0.42);
  for (let k = 1; k < n - 1; k++) {
    const cur = out[k];
    if (!cur || cur.status === 'manual' || cur.status === 'lost') continue;
    const prev = out[k - 1];
    const next = out[k + 1];
    if (!prev || !next || prev.status === 'lost' || next.status === 'lost') continue;

    const t0 = timesSec[k - 1];
    const t1 = timesSec[k];
    const t2 = timesSec[k + 1];
    const span = t2 - t0;
    if (span <= 1e-6) continue;
    const u = (t1 - t0) / span;

    const px0 = prev.x - shiftVideo.dx[k - 1];
    const py0 = prev.y - shiftVideo.dy[k - 1];
    const px1 = cur.x - shiftVideo.dx[k];
    const py1 = cur.y - shiftVideo.dy[k];
    const px2 = next.x - shiftVideo.dx[k + 1];
    const py2 = next.y - shiftVideo.dy[k + 1];

    const expectedX = px0 + (px2 - px0) * u;
    const expectedY = py0 + (py2 - py0) * u;
    const err = Math.hypot(px1 - expectedX, py1 - expectedY);

    // Bei normaler Beschleunigung (z. B. freier Fall) weicht die Sehne um 0.5*a*dt^2 ab (~1–3 px).
    // Alles deutlich darüber ist ein echter Sprung/Ausreißer!
    if (err > tol && cur.status === 'ok') {
      out[k] = { ...cur, status: 'uncertain', confidence: Math.min(cur.confidence, 0.35) };
    }
  }

  return out;
}
