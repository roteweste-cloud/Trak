// Messungen für den Geräte-Check (?check): Was kann dieses Gerät, und wie schnell ist es?

import { LiveCamera, recordingFormat } from '../camera/live-recorder.ts';
import { median, quantile } from '../core/math.ts';
import { FrameReader } from '../media/frame-reader.ts';
import { realTime, type Source } from '../media/real-time.ts';
import { readTimeline } from '../media/timeline.ts';
import { canFullscreen, fromHomeScreen } from '../ui/fullscreen.ts';
import { analysisSize } from '../vision/frame.ts';
import { VisionClient } from '../workers/vision-client.ts';

const yes = (v: unknown): string => (v ? 'ja' : 'nein');
const ms = (v: number): string => (v * 1000).toFixed(1);
const sec = (from: number): string => ((performance.now() - from) / 1000).toFixed(1);
const LONG_SIDE = 'OffscreenCanvas' in window ? 640 : 480;

export function aboutDevice(): string[] {
  const gl = document.createElement('canvas');
  return [
    `Trak ${__TRAK_VERSION__}`,
    `Browser: ${navigator.userAgent}`,
    `Bildschirm: ${screen.width}×${screen.height} ×${devicePixelRatio}, Fenster ${innerWidth}×${innerHeight}, Finger ${navigator.maxTouchPoints}`,
    `Kerne: ${navigator.hardwareConcurrency ?? '?'}`,
    `Vollbild: ${yes(canFullscreen)}, vom Home-Bildschirm: ${yes(fromHomeScreen)}`,
    `Bildmeldung (rVFC): ${yes('requestVideoFrameCallback' in HTMLVideoElement.prototype)}, WebCodecs: ${yes('VideoDecoder' in window)}, OffscreenCanvas: ${yes('OffscreenCanvas' in window)}`,
    `WebGL2: ${yes(gl.getContext('webgl2'))}, Offline: ${yes('serviceWorker' in navigator && navigator.serviceWorker.controller)}`,
    `Aufnahme: ${'MediaRecorder' in window ? (recordingFormat() ?? 'Standardformat') : 'nein'}`,
  ];
}

export async function checkCamera(video: HTMLVideoElement, tell: (s: string) => void): Promise<string[]> {
  const out: string[] = [];
  const cam = await LiveCamera.open(video);
  try {
    tell('Bildrate der Kamera wird gemessen');
    const fps = await cam.measure(video);
    const s = cam.track.getSettings();
    const can = cam.track.getCapabilities?.();
    out.push(`Kamera: ${s.width}×${s.height}, eingestellt ${s.frameRate ?? '?'}/s, geliefert ${fps.toFixed(1)}/s, möglich laut Browser bis ${can?.frameRate?.max ?? '?'}/s`);
    tell('4 Sekunden Aufnahme: Gerät bitte langsam schwenken');
    cam.start();
    await new Promise((r) => setTimeout(r, 4000));
    const { file } = await cam.stop();
    cam.close();
    video.srcObject = null;
    out.push(...(await checkFile(file, 'direkt', tell)));
  } finally {
    cam.close();
    video.srcObject = null;
  }
  return out;
}

export async function checkFile(file: Blob, source: Source, tell: (s: string) => void): Promise<string[]> {
  const tl = await readTimeline(file);
  if (!tl) return [`Datei: ${file.type || 'ohne Typ'}, ${(file.size / 1e6).toFixed(1)} MB, nicht lesbar`];
  const steps = Array.from(tl.times.slice(1), (t, i) => t - tl.times[i]!);
  const rt = realTime(tl, source, null);
  const real = rt.usable.slice(1).map((v, k) => rt.times[v]! - rt.times[rt.usable[k]!]!);
  const out = [
    `Datei: ${tl.container} ${tl.codec}, ${tl.width}×${tl.height}, ${(file.size / 1e6).toFixed(1)} MB, ${tl.times.length} Bilder in ${tl.end.toFixed(2)} s, Gerät ${tl.device ?? 'nicht vermerkt'}`,
    `Bildabstand in der Datei (ms): Mitte ${ms(median(steps))}, 5 % unter ${ms(quantile(steps, 0.05))}, 5 % über ${ms(quantile(steps, 0.95))}, größter ${ms(Math.max(...steps))}`,
    `Echte Zeit: ${rt.fps.toFixed(2)} Bilder/s, Zeitlupe ${yes(rt.slomo)}, unklar ${yes(rt.unsure)}, brauchbar ${rt.usable.length}, Abstand (ms) Mitte ${ms(median(real))}, größter ${ms(Math.max(...real))}`,
  ];
  tell('Bilder werden gelesen');
  const wanted = rt.usable.slice(0, 240);
  const size = analysisSize(tl.width, tl.height, LONG_SIDE);
  const v = document.createElement('video');
  // Safari spielt nur Videos ab, die auf der Seite liegen
  v.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px';
  document.body.append(v);
  const reader = new FrameReader(v);
  const vision = new VisionClient();
  try {
    let t0 = performance.now();
    await reader.open(file, tl);
    out.push(`Öffnen: ${sec(t0)} s`);
    t0 = performance.now();
    await vision.ask({ kind: 'start' });
    // Wie in der App: Jedes Bild geht gleich weiter, sonst reicht der Speicher alter iPads nicht
    const places = new Map(Array.from(wanted, (i, k) => [i, k]));
    const sent: Promise<unknown>[] = [];
    const onFrame = (i: number, img: ImageData): void => {
      const buf = img.data.buffer as ArrayBuffer;
      sent.push(vision.ask({ kind: 'frame', place: places.get(i)!, w: img.width, h: img.height, index: i, time: rt.times[i]!, rgba: buf }, [buf]));
    };
    const lost = await reader.read({ wanted, width: size.w, height: size.h, onFrame });
    out.push(`Lesen: ${sent.length} von ${wanted.length} Bildern (${size.w}×${size.h}) in ${sec(t0)} s, verloren ${lost.length}`);
    tell('Objekt wird gesucht');
    t0 = performance.now();
    await Promise.all(sent);
    const d = await vision.ask({ kind: 'decide' });
    out.push(`Suchen: ${sec(t0)} s, Bahn ${d.tracks.length ? 'gefunden' : 'keine'}, sicher ${yes(d.sure)}, Kamera bewegt ${yes(d.shifts.some((s) => s))}`);
  } finally {
    vision.reset();
    reader.close();
    v.remove();
  }
  return out;
}
