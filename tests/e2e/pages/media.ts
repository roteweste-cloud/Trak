// Prüfseite: Videos mit eingezeichneter Bildnummer herstellen, über Traks Videoweg lesen, Nummern vergleichen.

import { LiveCamera } from '../../../src/camera/live-recorder.ts';
import { restoreClock } from '../../../src/media/camera-clock.ts';
import { FrameReader } from '../../../src/media/frame-reader.ts';
import { appleSlomo } from '../../../src/media/slomo-time.ts';
import { stretchVideo } from '../../../src/media/stretch.ts';
import { readTimeline } from '../../../src/media/timeline.ts';
import { encodeMp4 } from '../../scenes/encode.ts';

const W = 1280;
const H = 720;
const BITS = 12;

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** Bildnummer als Reihe schwarzer und weißer Felder, dazu Bewegung und Rauschen */
function drawNumbered(ctx: Ctx, i: number): void {
  ctx.fillStyle = '#8a93a5';
  ctx.fillRect(0, 0, W, H);
  for (let k = 0; k < 400; k++) {
    ctx.fillStyle = `rgba(${(k * 97 + i * 31) % 255},${(k * 57 + i * 17) % 255},120,.25)`;
    ctx.fillRect((k * 131 + i * 7) % W, 200 + ((k * 71) % 500), 14, 14);
  }
  for (let b = 0; b < BITS; b++) {
    ctx.fillStyle = (i >> b) & 1 ? '#fff' : '#000';
    ctx.fillRect(40 + b * 100, 40, 100, 100);
  }
  ctx.fillStyle = '#e33';
  ctx.beginPath();
  ctx.arc((i * 23) % W, 450, 40, 0, 7);
  ctx.fill();
}

function readNumber(img: ImageData): number {
  let n = 0;
  for (let b = 0; b < BITS; b++) {
    const x = Math.round(((90 + b * 100) / W) * img.width);
    const y = Math.round((90 / H) * img.height);
    if (img.data[(y * img.width + x) * 4]! > 127) n |= 1 << b;
  }
  return n;
}

interface Result {
  fps: number;
  frames: number;
  wrong: number;
  missing: number;
  seconds: number;
  factor?: number;
}

async function readAll(file: Blob, wanted?: number[]): Promise<Result> {
  const tl = (await readTimeline(file))!;
  const reader = new FrameReader(document.querySelector('video')!);
  await reader.open(file, tl);
  let wrong = 0;
  let frames = 0;
  const t0 = performance.now();
  const missing = await reader.read({
    wanted: wanted ?? Array.from(tl.times.keys()),
    width: 480,
    height: 270,
    onFrame: (i, img) => {
      frames++;
      if (readNumber(img) !== i) wrong++;
    },
  });
  const seconds = (performance.now() - t0) / 1000;
  reader.close();
  return { fps: tl.fps, frames, wrong, missing: missing.length, seconds };
}

const uniform = (n: number, fps: number): Float64Array => Float64Array.from({ length: n }, (_, i) => i / fps);

const api = {
  async video(fps: number, n: number, container: { fragmented?: boolean; moovLast?: boolean }, wanted?: number[]) {
    const times = uniform(n, fps);
    const bytes = await encodeMp4({ width: W, height: H, times, bitrate: 12e6, container, draw: (i, c) => drawNumbered(c, i) });
    const file = new File([bytes as BlobPart], 'test.mp4', { type: 'video/mp4' });
    const tl = (await readTimeline(file))!;
    let error = Math.abs(tl.times.length - n);
    for (let i = 0; i < Math.min(n, tl.times.length); i++) error = Math.max(error, Math.abs(tl.times[i]! - times[i]!));
    const s = fps > 45 ? await stretchVideo(file, tl, fps / 30) : null;
    const slow = s ? (await readTimeline(s.file))! : null;
    return { ...(await readAll(file, wanted)), error, factor: s?.factor ?? 1, slowFps: slow?.fps ?? 0, size: [tl.width, tl.height] };
  },

  /** Umgerechnete Zeitlupe: Datei nach Apples Zeitplan bauen, dann echte Zeiten zurückrechnen */
  async slomo(recorded: number) {
    const guess = appleSlomo(3.1 * recorded - 1.114, 0.25)!;
    const n = Math.round(guess.toFile(guess.recorded) * 30);
    const real = (i: number): number => guess.toReal(i / 30);
    const bytes = await encodeMp4({
      width: W,
      height: H,
      times: uniform(n, 30),
      bitrate: 8e6,
      container: { moovLast: true },
      draw: (i, c) => drawNumbered(c, Math.round(real(i) * 120)),
    });
    const file = new Blob([bytes as BlobPart], { type: 'video/mp4' });
    const tl = (await readTimeline(file))!;
    const map = appleSlomo(tl.end, 0.25)!;
    const wanted = Array.from(tl.times.keys()).filter((i) => tl.times[i]! >= map.slow[0] && tl.times[i]! <= map.slow[1]);
    const reader = new FrameReader(document.querySelector('video')!);
    await reader.open(file, tl);
    let worst = 0;
    let frames = 0;
    const missing = await reader.read({
      wanted,
      width: 480,
      height: 270,
      onFrame: (i, img) => {
        frames++;
        worst = Math.max(worst, Math.abs(map.toReal(tl.times[i]!) - readNumber(img) / 120));
      },
    });
    reader.close();
    return { frames, missing: missing.length, worst, recorded: map.recorded };
  },

  /** Filmt mit der (simulierten) Kamera des Browsers */
  async live(seconds: number) {
    const v = document.querySelector('video')!;
    const cam = await LiveCamera.open(v);
    const fps = await cam.measure(v);
    cam.start();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const rec = await cam.stop();
    cam.close();
    v.srcObject = null;
    const tl = await readTimeline(rec.file);
    if (!tl) throw new Error(`Aufnahme nicht lesbar: ${rec.file.type}, ${rec.file.size} Byte`);
    const clock = restoreClock(tl.times);
    const settings = { width: tl.width, height: tl.height, container: tl.container, codec: tl.codec };
    let frames = 0;
    const reader = new FrameReader(v);
    await reader.open(rec.file, tl);
    const missing = await reader.read({ wanted: Array.from(tl.times.keys()), width: 480, height: 270, onFrame: () => frames++ });
    reader.close();
    return {
      type: rec.file.type,
      ...settings,
      fps,
      fileFps: tl.fps,
      images: tl.times.length,
      read: frames,
      missing: missing.length,
      dropped: clock?.dropped,
      jitterMs: clock ? clock.jitter * 1000 : null,
      clockFps: clock ? 1 / clock.period : null,
    };
  },
};

export type MediaLab = typeof api;
(window as unknown as { lab: MediaLab }).lab = api;
