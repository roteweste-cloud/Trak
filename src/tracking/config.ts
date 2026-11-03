/** Einstellungen des Trackers. Längen in Arbeits-Pixeln, Zeiten in Sekunden. */
export interface TrackerConfig {
  /** Rand um das Objekt in der Schablone (Anteil der Objektgröße). */
  templateMargin: number;
  /** Gewicht der Vorlage außerhalb des Objektrahmens (Hintergrund). */
  marginWeight: number;
  /** Suche in den ersten Bildern (Anteil der Bildbreite), solange noch keine Geschwindigkeit bekannt ist. */
  bootstrapRadius: number;
  bootstrapSteps: number;
  /** NCC ab der ein Bild als Treffer zählt. */
  matchThreshold: number;
  /** NCC für 'ok'. */
  okThreshold: number;
  /** Mindestabstand zur zweitbesten Spitze für 'ok'. */
  okDominance: number;
  /** Nach dieser Zeit ohne Treffer sucht der Tracker mit wachsendem Radius. */
  predictSec: number;
  /** Danach gilt das Objekt als verloren. */
  lostSec: number;
  /** Mindest-NCC zum Wiederfinden nach Verdeckung. */
  reacquireThreshold: number;
  /** Ruck in Objektgrößen pro s³ (Kalman-Prozessrauschen). */
  jerkSizeFactor: number;
  /** Messrauschen in Pixeln. */
  measurementSigma: number;
  /** Nachführrate der adaptiven Schablone. */
  adaptiveRate: number;
  /** Gewicht der Nähe zur Vorhersage in der Bewertung. */
  proximityWeight: number;
  /** Gewicht der Farbübereinstimmung. */
  colorWeight: number;
}

export const DEFAULT_CONFIG: TrackerConfig = {
  templateMargin: 0.3,
  marginWeight: 0.3,
  bootstrapRadius: 0.14,
  bootstrapSteps: 3,
  matchThreshold: 0.55,
  okThreshold: 0.68,
  okDominance: 0.07,
  predictSec: 0.35,
  lostSec: 1.2,
  reacquireThreshold: 0.7,
  jerkSizeFactor: 25,
  measurementSigma: 0.6,
  adaptiveRate: 0.08,
  proximityWeight: 0.2,
  colorWeight: 0.25,
};
