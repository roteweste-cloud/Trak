import type { Calibration, Vec2 } from '../core/types';

/** Meter je Pixel. 1, wenn noch kein Maßstab gesetzt ist (Werte dann in Pixeln). */
export function metersPerPixel(cal: Calibration | null): number {
  if (!cal) return 1;
  const d = Math.hypot(cal.p2.x - cal.p1.x, cal.p2.y - cal.p1.y);
  if (!(d > 0) || !(cal.lengthM > 0)) return 1;
  return cal.lengthM / d;
}

export function hasScale(cal: Calibration | null): boolean {
  if (!cal) return false;
  const d = Math.hypot(cal.p2.x - cal.p1.x, cal.p2.y - cal.p1.y);
  return d > 0 && cal.lengthM > 0;
}

export function defaultCalibration(width: number, height: number): Calibration {
  return {
    p1: { x: width * 0.25, y: height * 0.9 },
    p2: { x: width * 0.75, y: height * 0.9 },
    lengthM: 0,
    origin: { x: width * 0.1, y: height * 0.9 },
    angleRad: 0,
    flipX: false,
    flipY: false,
  };
}

export function pixelToWorld(p: Vec2, cal: Calibration | null): Vec2 {
  const s = metersPerPixel(cal);
  if (!cal) return { x: p.x * s, y: -p.y * s };
  const dx = p.x - cal.origin.x;
  const dy = -(p.y - cal.origin.y);
  const c = Math.cos(cal.angleRad);
  const sn = Math.sin(cal.angleRad);
  let x = (dx * c + dy * sn) * s;
  let y = (-dx * sn + dy * c) * s;
  if (cal.flipX) x = -x;
  if (cal.flipY) y = -y;
  return { x, y };
}

export function worldToPixel(w: Vec2, cal: Calibration | null): Vec2 {
  const s = metersPerPixel(cal);
  if (!cal) return { x: w.x / s, y: -w.y / s };
  let x = w.x;
  let y = w.y;
  if (cal.flipX) x = -x;
  if (cal.flipY) y = -y;
  x /= s;
  y /= s;
  const c = Math.cos(cal.angleRad);
  const sn = Math.sin(cal.angleRad);
  const dx = x * c - y * sn;
  const dy = x * sn + y * c;
  return { x: cal.origin.x + dx, y: cal.origin.y - dy };
}

/** Höhe über dem Ursprung in Metern (Bild-senkrecht, unabhängig von der Achsendrehung). */
export function heightOf(p: Vec2, cal: Calibration | null): number {
  const s = metersPerPixel(cal);
  const oy = cal ? cal.origin.y : 0;
  return -(p.y - oy) * s;
}
