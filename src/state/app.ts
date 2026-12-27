// Zustand der Oberfläche: Welche Ansicht, welcher Schritt, welche Messung.

import { computed, signal } from '@preact/signals';
import type { Known } from '../vision/follow.ts';
import type { Similarity } from '../vision/similarity.ts';
import type { PlainTrack } from '../workers/protocol.ts';
import type { SlomoChoice, Source } from '../media/real-time.ts';
import { analyseMotion, type Kind, type Motion, type Spot } from '../physics/motion.ts';
import { metresPerPixel, type Scale } from '../physics/scale.ts';

export type View = 'start' | 'kamera' | 'warten' | 'messung';
export type Step = 1 | 2 | 3 | 4;
/** laeuft: wird gesucht · sicher: ohne Rückfrage weiter · fraglich: „Passt das?“ · nichts: Nutzer muss tippen */
export type Finding = 'laeuft' | 'sicher' | 'fraglich' | 'nichts';

export interface Film {
  source: Source;
  choice: SlomoChoice;
  /** Größe des Bildes, in dem ausgewertet wird */
  w: number;
  h: number;
  /** ausgewertete Bilder: Nummer in der Datei, Zeit in der Datei, echte Zeit */
  index: number[];
  fileTimes: number[];
  times: number[];
  shifts: (Similarity | null)[];
  fps: number;
  slomo: boolean;
}

export interface Body {
  id: number;
  track: PlainTrack;
  taps: Known[];
  /** Art der Bahn von Hand gewählt */
  kind: Kind | null;
  /** Masse in kg */
  mass: number | null;
}

export const view = signal<View>('start');
export const step = signal<Step>(1);
export const film = signal<Film | null>(null);
/** erstes Bild in voller Auflösung, zum Setzen des Maßstabs */
export const still = signal<HTMLCanvasElement | null>(null);
export const progress = signal<{ text: string; share: number } | null>(null);
export const finding = signal<Finding>('laeuft');
export const askSlomo = signal(false);

export const ends = signal<[number, number][]>([]);
export const scale = signal<Scale | null>(null);
/** true: Es soll ohne Maßstab (in Bildpunkten) weitergehen. */
export const noScale = signal(false);
export const scaleKept = signal(false);

export const bodies = signal<Body[]>([]);
export const active = signal(0);
/** von Hand gesetzte Grenzen in Videozeit */
export const trim = signal<{ from: number | null; to: number | null }>({ from: null, to: null });

/** Werkzeuge in den Diagrammen; jede neue Messung beginnt ohne */
export const showSlope = signal(false);
export const showFit = signal(false);
/** Ausgleichskurve je Diagramm; ohne Eintrag wählt Trak */
export const fitKind = signal<Record<string, 'gerade' | 'parabel'>>({});

/** gezeigte Stelle in echter Videozeit */
export const now = signal(0);
export const playing = signal(false);
/** Es wird gerade ein Punkt gesetzt: kein Vollbildwechsel, keine Meldungen */
export const aiming = signal(false);

export const toast = signal<string | null>(null);
let toastTimer = 0;
export function say(text: string, ms = 2500): void {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.value = null), ms);
}

export function spotsOf(t: PlainTrack, times: readonly number[]): Spot[] {
  const out: Spot[] = [];
  for (let i = 0; i < t.x.length; i++) out.push({ t: times[i]!, x: t.x[i]!, y: t.y[i]!, q: t.q[i]! });
  return out;
}

/** Bewegungen aller Objekte; gleiche Reihenfolge wie `bodies` */
export const motions = computed<(Motion | null)[]>(() => {
  const f = film.value;
  if (!f) return [];
  const mpp = metresPerPixel(scale.value);
  const { from, to } = trim.value;
  return bodies.value.map((b) => analyseMotion(spotsOf(b.track, f.times), { scale: mpp, kind: b.kind, from, to }));
});
export const motion = computed<Motion | null>(() => motions.value[active.value] ?? null);

/** Nummer des gezeigten Bildes innerhalb der Messung */
export const shownFrame = computed(() => {
  const t = film.value?.times;
  if (!t?.length) return 0;
  let best = 0;
  for (let i = 1; i < t.length; i++) if (Math.abs(t[i]! - now.value) < Math.abs(t[best]! - now.value)) best = i;
  return best;
});
