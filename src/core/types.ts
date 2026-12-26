/** Gemeinsame Datentypen für Trak v2 (DOM-frei, zwischen Hauptthread und Web Worker geteilt). */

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

export type VideoOrigin = 'camera' | 'file' | 'demo';

export interface VideoInfo {
  name: string;
  origin: VideoOrigin;
  width: number;
  height: number;
  /** Echte Präsentationszeiten jedes Bildes im Originalvideo (in Sekunden, ab 0). */
  timestamps: Float64Array;
  /** Seek-Zeiten für das <video>-Element (bei retimtem High-FPS-Video gestreckt). */
  seekTimes: Float64Array;
  fps: number;
  durationSec: number;
  isVariableFrameRate: boolean;
  /** true, wenn das Video für Safari 15 per Zero-Copy-Retimer gestreckt wurde. */
  wasRetimed: boolean;
  /** true, wenn eine 30-B/s-Datei vermutlich eine iPad-Zeitlupe aus „Fotos“ ist. */
  maybeExportedSlowMo: boolean;
  /** true, wenn im Container eine QuickTime-Zeitlupenrampe vorhanden war. */
  hadSlowMoRamp: boolean;
  /** Aus QuickTime-Metadaten gelesene Kamera-Bildrate (falls vorhanden). */
  taggedCaptureFps?: number;
  /** Hinweis/Warnung zur Zeitachse, falls vorhanden. */
  warning: string | null;
}

/**
 * Kompakter Speicher für den zugeschnittenen Bewegungs-Ausschnitt.
 * RAM-Budget auf iPad Air 2: <= 45 MB (max. 240 Frames, 480 px Analyse-Breite, 960 px JPEG-Anzeige).
 */
export interface ClipFrames {
  /** Anzahl extrahierter Bilder. */
  count: number;
  /** Original-Videogröße in Pixeln (Referenzkoordinatenraum für alle Track-Punkte!). */
  width: number;
  height: number;
  /** Analyse-Auflösung für die Vision-Engine (<= 480 px breit). */
  analysisW: number;
  analysisH: number;
  /** Halbaufgelöste Chroma-Auflösung (analysisW >> 1, analysisH >> 1). */
  chromaW: number;
  chromaH: number;
  /** Skalierungsfaktor videoPx / analysisPx. */
  analysisScale: number;
  /** Echte physikalische Zeiten in Sekunden (ab 0 am Start des Ausschnitts, inkl. Zeitlupenfaktor). */
  timesSec: Float64Array;
  /** Effektive Bildrate im Ausschnitt. */
  effectiveFps: number;
  /** Komprimierte Anzeige-Bilder (JPEG <= 960 px breit) oder synthetische Canvas-Render-Funktion. */
  jpegs: Blob[];
  /** Analyse-Helligkeitsebenen (Y, 0..255) pro Frame. */
  yPlanes: Uint8Array[];
  /** Analyse-Farbebenen (Cb, 0..255, halbe Auflösung) pro Frame. */
  cbPlanes: Uint8Array[];
  /** Analyse-Farbebenen (Cr, 0..255, halbe Auflösung) pro Frame. */
  crPlanes: Uint8Array[];
}

/** Kamera-Bewegungsausgleich pro Frame relativ zu Frame 0 (in Video-Pixeln). */
export interface CameraShift {
  dx: Float32Array;
  dy: Float32Array;
  /** Maximale Gesamtverschiebung als Anteil der Bildbreite. */
  maxPanFraction: number;
  /** true, wenn die Kamera deutlich geschwenkt wurde (> 15 % Bildbreite). */
  panWarning: boolean;
}

/** Automatisch erkannter Vorschlag für ein bewegtes Objekt. */
export interface MotionProposal {
  id: number;
  frame: number;
  /** Rahmen in Video-Pixeln. */
  box: Rect;
  /** Schwerpunkt in Video-Pixeln. */
  center: Vec2;
  /** Qualitätsbewertung (0..1). */
  score: number;
}

export type TrackStatus = 'ok' | 'uncertain' | 'predicted' | 'manual' | 'lost';

export interface TrackPoint {
  /** Position in Video-Pixeln (Original-Bildkoordinaten, unstabilisiert zum Zeichnen aufs Bild). */
  x: number;
  y: number;
  status: TrackStatus;
  confidence: number;
}

export interface Track {
  id: string;
  name: string;
  color: string;
  massKg: number;
  /** Objektgröße in Video-Pixeln. */
  sizePx: Vec2 | null;
  points: (TrackPoint | null)[];
}

export interface Calibration {
  /** Endpunkte der blauen Maßstabslinie in Video-Pixeln. */
  p1: Vec2;
  p2: Vec2;
  /** Echte Länge der blauen Strecke in Metern. */
  lengthM: number;
  /** Koordinatenursprung in Video-Pixeln (Standard: erster Track-Punkt). */
  origin: Vec2;
  /** Drehwinkel der x-Achse in Radiant (gegen den Uhrzeigersinn, 0 = nach rechts). */
  angleRad: number;
  flipX: boolean;
  flipY: boolean;
  /** true, sobald der Schüler den Maßstab aktiv bestätigt/eingestellt hat. */
  isSet: boolean;
  /** true, wenn der Ursprung manuell verschoben wurde (sonst automatisch 1. Track-Punkt). */
  customOrigin: boolean;
}

export type SmoothingLevel = 'raw' | 'normal' | 'smooth';

export type MotionKind = 'horizontal' | 'vertical' | 'planar2d';

export interface SeriesColumn {
  id: string;
  label: string;
  shortLabel: string;
  unit: string;
  values: Float64Array;
}

export interface DataSeries {
  trackId: string;
  trackName: string;
  color: string;
  /** Indizes in ClipFrames (0..count-1). */
  frames: Int32Array;
  statuses: TrackStatus[];
  motionKind: MotionKind;
  columns: Record<string, SeriesColumn>;
}

export type FitModelId =
  | 'line'
  | 'quad'
  | 'const'
  | 'prop'
  | 'sine'
  | 'dsine'
  | 'exp'
  | 'power'
  | 'custom';

export interface FitResult {
  ok: true;
  model: FitModelId;
  params: string[];
  values: number[];
  errors: number[];
  r2: number;
  rmse: number;
  n: number;
  evalAt: (x: number) => number;
  formulaText: string;
  physicsHint: string[];
}

export interface FitError {
  ok: false;
  error: string;
}

export interface SlopeTriangle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type Screen = 'start' | 'record' | 'work';
export type AppStep = 'clip' | 'track' | 'analyze';
export type ChartPreset = 'ts' | 'tv' | 'ta' | 'xy' | 'tx' | 'ty' | 'ts_tv';
export type ChartTool = 'cursor' | 'slope' | 'fit' | 'table';
