// Welche echte Zeit gehört zu welcher Stelle der Datei?

import { restoreClock } from './camera-clock.ts';
import { median } from '../core/math.ts';
import { appleSlomo, uniformSlomo } from './slomo-time.ts';
import type { VideoTimeline } from './timeline.ts';

/** direkt: in Trak gefilmt · slomo: aus der Kamera-App · datei: selbst gewählt · beispiel */
export type Source = 'direkt' | 'slomo' | 'datei' | 'beispiel';

/** Was der Nutzer über die Zeitlupe gesagt hat: 1 = normal, sonst Bilder/s der Aufnahme */
export type SlomoChoice = 1 | 120 | 240 | null;

export interface RealTime {
  /** Nummern der brauchbaren Bilder */
  usable: number[];
  /** echte Zeit jedes Bildes der Datei (s) */
  times: Float64Array;
  /** Nur der Nutzer weiß, ob das eine Zeitlupe ist. */
  unsure: boolean;
  /** gefilmte Bilder je echter Sekunde */
  fps: number;
  slomo: boolean;
  /** Beim Filmen kam das Gerät nicht mit: Zeiten ohne erkennbaren Takt oder viele verlorene Bilder */
  shaky?: boolean;
}

/** Eine Zeitlupe, die iPadOS auf 30 Bilder/s umgerechnet hat, enthält in den Übergängen ungleiche Bildabstände. */
function looksConverted(tl: VideoTimeline): boolean {
  if (tl.fps > 32 || !/apple|ipad|iphone/i.test(tl.device ?? '')) return false;
  const map = appleSlomo(tl.end, 0.25);
  if (!map) return false;
  const step = 1 / tl.fps;
  let odd = 0;
  let inRamp = 0;
  for (let i = 1; i < tl.times.length; i++) {
    const d = tl.times[i]! - tl.times[i - 1]!;
    if (Math.abs(d - step) < 0.12 * step) continue;
    odd++;
    const t = tl.times[i]!;
    if (Math.abs(t - map.slow[0]) < 0.7 || Math.abs(t - map.slow[1]) < 0.5) inRamp++;
  }
  return odd >= 3 && inRamp >= 0.8 * odd;
}

export function realTime(tl: VideoTimeline, source: Source, choice: SlomoChoice): RealTime {
  const n = tl.times.length;
  const all = Array.from({ length: n }, (_, i) => i);
  const plain = (times: Float64Array, usable = all, unsure = false): RealTime => ({ usable, times, unsure, fps: tl.fps, slomo: false });

  if (source === 'direkt') {
    const clock = restoreClock(tl.times);
    // Die ersten Bilder kommen, bevor die Kamera gleichmäßig läuft
    const usable = all.filter((i) => tl.times[i]! - tl.times[0]! > 0.3);
    const enough = usable.length > 12 ? usable : all;
    if (clock) return { ...plain(clock.times, enough), fps: 1 / clock.period, shaky: clock.dropped > 0.3 * (n + clock.dropped) };
    const gaps = enough.slice(1).map((i) => tl.times[i]! - tl.times[i - 1]!);
    const usual = median(gaps);
    return { ...plain(tl.times, enough), shaky: median(gaps.map((g) => Math.abs(g - usual))) > 0.08 * usual };
  }
  if (source === 'beispiel' || tl.fps > 45) return plain(tl.times);

  // Die Kamera hat vermerkt, mit wie vielen Bildern sie gefilmt hat (Android)
  if (choice === null && tl.captureFps && tl.captureFps > 1.5 * tl.fps) {
    const rate = tl.fps / tl.captureFps;
    const map = uniformSlomo(tl.end, rate);
    return { usable: all, times: tl.times.map((t) => map.toReal(t)), unsure: false, fps: tl.captureFps, slomo: true };
  }
  const slow = choice ?? (source === 'slomo' || looksConverted(tl) ? 120 : 1);
  if (slow > 1) {
    const map = appleSlomo(tl.end, slow === 240 ? 0.125 : 0.25);
    if (map) {
      const usable = all.filter((i) => tl.times[i]! >= map.slow[0] && tl.times[i]! <= map.slow[1]);
      return { usable, times: tl.times.map((t) => map.toReal(t)), unsure: false, fps: tl.fps / map.rate, slomo: true };
    }
  }
  return plain(tl.times, all, choice === null && source === 'datei');
}
