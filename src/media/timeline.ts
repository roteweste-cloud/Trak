// Gemeinsames Ergebnis der Datei-Leser: Wann wird welches Bild gezeigt?

import { median } from '../core/math.ts';
import { readMp4 } from './mp4-read.ts';
import { readWebm } from './webm-read.ts';

export interface VideoTimeline {
  container: 'mp4' | 'webm';
  /** Anzeigezeit jedes Bildes in Dateizeit (s), aufsteigend. */
  times: Float64Array;
  /** Ende des letzten Bildes in Dateizeit (s). */
  end: number;
  /** Größe, wie das Video angezeigt wird (Drehung eingerechnet). */
  width: number;
  height: number;
  codec: string;
  /** Übliche Bildrate, aus dem mittleren Abstand der Bilder. */
  fps: number;
  fragmented: boolean;
  /** Bildrate bei der Aufnahme, falls die Kamera sie vermerkt hat (Android-Zeitlupe). */
  captureFps?: number;
  /** Aufnahmegerät laut Datei, z. B. „Apple iPad Air 2“. */
  device?: string;
  /** Bytebereich, den das Strecken ändert (moov bei MP4, TimestampScale bei WebM). */
  head: { offset: number; size: number };
}

export function fpsOf(times: ArrayLike<number>): number {
  if (times.length < 2) return 0;
  const d = new Float64Array(times.length - 1);
  for (let i = 1; i < times.length; i++) d[i - 1] = times[i]! - times[i - 1]!;
  const m = median(d);
  return m > 0 ? 1 / m : 0;
}

/** Bildzeiten einer Videodatei; null, wenn das Format unbekannt oder beschädigt ist. */
export async function readTimeline(file: Blob): Promise<VideoTimeline | null> {
  try {
    return (await readMp4(file)) ?? (await readWebm(file));
  } catch {
    return null;
  }
}
