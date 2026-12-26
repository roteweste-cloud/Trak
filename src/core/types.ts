/**
 * Gemeinsame Schnittstellen. Zuerst lesen.
 *
 * Koordinatenräume:
 *  - "Pixel": Anzeige-Pixel des Videos nach Rotation. Ursprung oben links, y nach unten,
 *    Pixelmitte bei +0,5. Alle gespeicherten Messpunkte liegen in diesem Raum, nie in
 *    Welt-Einheiten: So wirkt eine spätere Änderung von Maßstab oder Achsen sofort auf alle Daten.
 *  - "Welt": Meter im vom Nutzer festgelegten Koordinatensystem, y nach oben.
 *
 * Zeit: Jede Zeit stammt aus VideoMeta.timestamps (echte Präsentationszeit je Bild).
 * Eine Zeit wird nie aus einer nominellen Bildrate berechnet.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------------------
// Video
// ---------------------------------------------------------------------------------------

export interface SlowMoMetadata {
  /**
   * 'native-hfr': Datei enthält echte >= 75 B/s (evtl. mit elst-Rampe, die Trak für Physik-Zeit ignoriert).
   * 'rendered-30fps': Datei hat <= 31 B/s (typischer Fotos-Export einer iPad-Zeitlupe).
   * 'none': Normale Aufnahme (z. B. 30/60 B/s).
   */
  kind: 'native-hfr' | 'rendered-30fps' | 'none';
  /** Aus QuickTime-Metadaten ausgelesene Sensor-Bildrate (falls vorhanden, z. B. 120). */
  taggedCaptureFps?: number;
  /** True, wenn die Datei eine QuickTime-elst-Zeitlupenrampe enthielt. */
  hadElstRamp?: boolean;
}

export interface VideoMeta {
  name: string;
  width: number;
  height: number;
  frameCount: number;
  /** Präsentationszeit jedes Bildes in Sekunden, erstes Bild = 0. */
  timestamps: Float64Array;
  /** Median der Bildabstände (nur Anzeige). */
  nominalFps: number;
  /** Bildabstände schwanken um mehr als 5 % gegenüber dem Median. */
  isVariableFrameRate: boolean;
  durationSec: number;
  /** Woher die Zeitstempel stammen: aus dem Container oder durch Abspielen gemessen. */
  timestampSource: 'container' | 'measured' | 'synthetic';
  /** Auf dem Gerät erzeugt (Aufnahme oder Beispiel). */
  origin: 'file' | 'recording' | 'demo';
  /** Optional: Erkannte Zeitlupen-Eigenschaften aus Container/Metadaten. */
  slowMo?: SlowMoMetadata;
  /** Optional: Genutzte Dekodier-Strategie (für Diagnose). */
  decodeStrategy?: 'webcodecs' | 'video-retimed' | 'video' | 'native' | 'synthetic';
}

/**
 * Zeitlupen werden oft als 30-fps-Datei gespeichert. Dann gilt
 * Echtzeit = Videozeit / timeScale (timeScale 4: Video läuft 4× langsamer als die Wirklichkeit).
 */
export interface TimeBase {
  timeScale: number;
  zeroFrame: number;
  startFrame: number;
  endFrame: number;
}

/** RGBA-Bild in Arbeitsauflösung für den Tracker. `scale` = Original-Pixel je Arbeits-Pixel. */
export interface PixelFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  scale: number;
}

export type DisplayImage = CanvasImageSource & { width: number; height: number };

/** Erkennung und Verfolgen außerhalb der Web-Seite (iPad-App). Rahmen und Orte in Video-Pixeln. */
export interface EngineDetection {
  box: Rect;
  kind: ObjectKind;
  confidence: number;
  hint: string | null;
  color: { mean: [number, number, number]; tol: number };
}

export interface EngineRunRequest {
  startFrame: number;
  /** +1 vorwärts, −1 rückwärts */
  direction: 1 | -1;
  endFrame: number;
  box: Rect;
  kind: ObjectKind;
  color: EngineDetection['color'] | null;
  rangeStart: number;
  rangeEnd: number;
}

export interface EnginePoint {
  frame: number;
  x: number;
  y: number;
  status: TrackStatus;
  confidence: number;
}

export interface EngineRunResult {
  end: 'finished' | 'lost' | 'cancelled';
  lostFrame: number | null;
}

export interface TrackingEngine {
  detect(frame: number, tap: Vec2, range: { start: number; end: number }): Promise<EngineDetection | null>;
  /** Punkte kommen gebündelt, noch während der Lauf geht. */
  track(req: EngineRunRequest, onPoints: (points: EnginePoint[]) => void): Promise<EngineRunResult>;
  cancel(): void;
}

export interface FrameSource {
  meta: VideoMeta;
  /** Gesetzt, wenn die App Erkennung und Verfolgen selbst übernimmt. */
  engine?: TrackingEngine;
  /** Kennung des Videos in der Bibliothek der iPad-App. */
  nativeId?: string;
  /** Bild zum Anzeigen. Das zurückgegebene Objekt gehört der Quelle: nicht schließen. */
  getImage(index: number): Promise<DisplayImage>;
  /** Pixel für den Tracker, höchstens maxWidth breit. */
  getPixels(index: number, maxWidth: number): Promise<PixelFrame>;
  /** Hinweis, wenn die Quelle zeitlich nicht verlässlich ist. */
  warning?: string | null;
  close(): void;
}

// ---------------------------------------------------------------------------------------
// Tracking
// ---------------------------------------------------------------------------------------

export type ObjectKind = 'ball' | 'cart' | 'point';

export type TrackStatus = 'ok' | 'uncertain' | 'predicted' | 'lost' | 'manual';

export interface TrackPoint {
  x: number;
  y: number;
  status: TrackStatus;
  /** 0..1 */
  confidence: number;
}

export interface Track {
  id: string;
  name: string;
  color: string;
  kind: ObjectKind;
  massKg: number;
  /** Länge frameCount; null = kein Messpunkt. */
  points: (TrackPoint | null)[];
  /** Größe des Objekts in Pixeln (Rahmen), für Anzeige und Wiederaufnahme. */
  size: Vec2 | null;
}

export interface DetectedObject {
  box: Rect;
  kind: ObjectKind;
  confidence: number;
  hint: string | null;
}

// ---------------------------------------------------------------------------------------
// Koordinatensystem
// ---------------------------------------------------------------------------------------

export interface Calibration {
  /** Zwei Punkte (Pixel) mit bekanntem Abstand. */
  p1: Vec2;
  p2: Vec2;
  lengthM: number;
  /** Ursprung des Koordinatensystems (Pixel). */
  origin: Vec2;
  /** Drehung der x-Achse gegen den Uhrzeigersinn in Radiant (Bildschirm: nach oben positiv). */
  angleRad: number;
  /** Erdbeschleunigung entlang der Achsen (nur für E_pot): Standard senkrecht nach unten. */
  flipX: boolean;
  flipY: boolean;
}

// ---------------------------------------------------------------------------------------
// Auswertung
// ---------------------------------------------------------------------------------------

export interface DataColumn {
  id: string;
  label: string;
  unit: string;
  /** Länge n, NaN bei fehlenden Werten. */
  values: Float64Array;
}

export interface DataSeries {
  trackId: string;
  name: string;
  color: string;
  frames: Int32Array;
  /** 1 = unsicherer oder nur vorhergesagter Punkt */
  unsure: Uint8Array;
  columns: Record<string, DataColumn>;
}
