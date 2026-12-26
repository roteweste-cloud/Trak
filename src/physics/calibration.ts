/**
 * Koordinatensystem, Maßstab und Kamera-Ausgleich (Video-Pixel <-> Meter).
 * Standard-Ursprung liegt automatisch auf dem ersten Messpunkt, damit s(0) = 0 gilt.
 */
import type { Calibration, CameraShift, Track, Vec2 } from '../core/types';

export function defaultCalibration(width: number, height: number): Calibration {
  return {
    p1: { x: width * 0.22, y: height * 0.78 },
    p2: { x: width * 0.72, y: height * 0.78 },
    lengthM: 1,
    origin: { x: width * 0.15, y: height * 0.8 },
    angleRad: 0,
    flipX: false,
    flipY: false,
    isSet: false,
    customOrigin: false,
  };
}

export function scalePixelLength(cal: Calibration | null): number {
  if (!cal) return 0;
  return Math.hypot(cal.p2.x - cal.p1.x, cal.p2.y - cal.p1.y);
}

export function hasValidScale(cal: Calibration | null): boolean {
  return !!cal && cal.isSet && cal.lengthM > 0 && scalePixelLength(cal) >= 5;
}

/** Meter pro Pixel (oder 1, wenn noch kein Maßstab gesetzt ist -> Anzeige in Pixeln). */
export function metersPerPixel(cal: Calibration | null): number {
  if (!hasValidScale(cal)) return 1;
  return cal!.lengthM / scalePixelLength(cal!);
}

/** Rechnet einen Punkt in Video-Pixeln (inkl. Kamera-Ausgleich) in Weltkoordinaten um. */
export function pixelToWorld(
  p: Vec2,
  frameIdx: number,
  cal: Calibration,
  shift: CameraShift | null,
): Vec2 {
  const sx = shift && frameIdx < shift.dx.length ? shift.dx[frameIdx] : 0;
  const sy = shift && frameIdx < shift.dy.length ? shift.dy[frameIdx] : 0;
  // Ursprung & Maßstab sind auf Frame 0 verankert; Punkt wird in Frame-0-Raum stabilisiert
  const dxPx = p.x - sx - cal.origin.x;
  const dyPx = -(p.y - sy - cal.origin.y); // Mathematik/Physik: +y nach oben!

  const c = Math.cos(cal.angleRad);
  const s = Math.sin(cal.angleRad);
  const rx = dxPx * c + dyPx * s;
  const ry = -dxPx * s + dyPx * c;

  const mpp = metersPerPixel(cal);
  return {
    x: rx * mpp * (cal.flipX ? -1 : 1),
    y: ry * mpp * (cal.flipY ? -1 : 1),
  };
}

export function worldToPixel(
  w: Vec2,
  frameIdx: number,
  cal: Calibration,
  shift: CameraShift | null,
): Vec2 {
  const mpp = metersPerPixel(cal);
  const rx = (w.x / mpp) * (cal.flipX ? -1 : 1);
  const ry = (w.y / mpp) * (cal.flipY ? -1 : 1);
  const c = Math.cos(cal.angleRad);
  const s = Math.sin(cal.angleRad);
  const dxPx = rx * c - ry * s;
  const dyPx = rx * s + ry * c;
  const sx = shift && frameIdx < shift.dx.length ? shift.dx[frameIdx] : 0;
  const sy = shift && frameIdx < shift.dy.length ? shift.dy[frameIdx] : 0;
  return {
    x: cal.origin.x + dxPx + sx,
    y: cal.origin.y - dyPx + sy,
  };
}

/**
 * Bestimmt den ersten gültigen stabilisierten Messpunkt eines Tracks (für Auto-Ursprung s(0)=0).
 */
export function firstTrackOrigin(track: Track | null, shift: CameraShift | null): Vec2 | null {
  if (!track) return null;
  for (let f = 0; f < track.points.length; f++) {
    const p = track.points[f];
    if (p && p.status !== 'lost') {
      const sx = shift && f < shift.dx.length ? shift.dx[f] : 0;
      const sy = shift && f < shift.dy.length ? shift.dy[f] : 0;
      return { x: p.x - sx, y: p.y - sy };
    }
  }
  return null;
}

/**
 * Berechnet den optimalen Achsenwinkel (z. B. für schiefe Ebene) aus Start- und Endpunkt der Bahn.
 */
export function estimateTrackAxisAngle(track: Track, shift: CameraShift | null): number | null {
  const pts: Vec2[] = [];
  for (let f = 0; f < track.points.length; f++) {
    const p = track.points[f];
    if (p && p.status !== 'lost') {
      const sx = shift && f < shift.dx.length ? shift.dx[f] : 0;
      const sy = shift && f < shift.dy.length ? shift.dy[f] : 0;
      pts.push({ x: p.x - sx, y: p.y - sy });
    }
  }
  if (pts.length < 3) return null;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const dx = last.x - first.x;
  const dy = -(last.y - first.y); // +y nach oben
  if (Math.hypot(dx, dy) < 15) return null;
  return Math.atan2(dy, dx);
}
