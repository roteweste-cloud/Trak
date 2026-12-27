// Energie und Impuls aus der gerechneten Kurve.

import type { Motion } from './motion.ts';

export const G = 9.81;

export interface Moment {
  /** Geschwindigkeit in x (nach rechts) und y (nach oben), m/s */
  vx: number;
  vy: number;
  v: number;
  /** Höhe über der Nullhöhe in m */
  h: number;
}

/** Ort in Metern im Bild, y nach oben, bezogen auf das Bezugsbild */
export function momentAt(m: Motion, t: number, zero: number): Moment | null {
  const p = m.place(t);
  if (!p) return null;
  return { vx: p.vx, vy: p.vy, v: Math.hypot(p.vx, p.vy), h: p.y - zero };
}

export interface Energies {
  kin: number;
  pot: number;
  sum: number;
}

export function energiesAt(m: Motion, t: number, mass: number, zero: number): Energies | null {
  const s = momentAt(m, t, zero);
  if (!s) return null;
  const kin = 0.5 * mass * s.v * s.v;
  const pot = mass * G * s.h;
  return { kin, pot, sum: kin + pot };
}

/** Impuls in Bewegungsrichtung (gerade Bahn, Bogen) oder sein Betrag (Wurf) */
export function momentumAt(m: Motion, t: number, mass: number): number | null {
  if (m.kind === 'wurf') {
    const s = m.place(t);
    return s && mass * Math.hypot(s.vx, s.vy);
  }
  const v = m.channels[0]!.at(t, 1);
  return v === null ? null : mass * v;
}
