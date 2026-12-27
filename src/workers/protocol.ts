// Was Seite und Rechenprozess einander schicken.

import type { Known } from '../vision/follow.ts';
import type { Similarity } from '../vision/similarity.ts';

/** Bahn in der Form, in der sie gespeichert und gezeichnet wird; NaN = nicht zu sehen */
export interface PlainTrack {
  x: Float32Array;
  y: Float32Array;
  /** Vertrauen 0…1 */
  q: Float32Array;
  rx: number;
  ry: number;
}

export interface Decision {
  /** beste Bahnen zuerst */
  tracks: PlainTrack[];
  sure: boolean;
  /** Bezugsbild → Bild i; null = Kamera stand still */
  shifts: (Similarity | null)[];
}

export type Ask =
  | { kind: 'start' }
  | { kind: 'frame'; /** Platz in der Messung */ place: number; w: number; h: number; index: number; time: number; rgba: ArrayBuffer }
  | { kind: 'decide' }
  | { kind: 'pick'; taps: Known[]; others: PlainTrack[] }
  | { kind: 'match'; w: number; h: number; before: ArrayBuffer; now: ArrayBuffer };

export interface Answers {
  start: null;
  frame: null;
  decide: Decision;
  pick: PlainTrack | null;
  /** Lage des neuen Bildes gegenüber dem alten; null = Kamera steht anders */
  match: Similarity | null;
}

export interface Request {
  id: number;
  ask: Ask;
}

export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };
