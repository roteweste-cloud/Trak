// Misst, welches Bild der Browser wirklich zeichnet, wenn er eine Bildzeit meldet.

import { FrameReader } from '../../../src/media/frame-reader.ts';
import { stretchVideo } from '../../../src/media/stretch.ts';
import { readTimeline } from '../../../src/media/timeline.ts';
import { drawNumber, FRAMES, readNumber } from './nummer.ts';

const video = document.querySelector('video')!;
const report: Record<string, unknown> = { browser: navigator.userAgent };

/** Rohdaten: je Meldung [gemeldetes Bild, Abspielzeit davor und danach in Bildern, gezeichnetes Bild, Dauer ms, Anzeige später um ms] */
async function raw(file: Blob, rate: number): Promise<{ frame: number[][]; screen: number[][] }> {
  const tl = (await readTimeline(file))!;
  const { file: slow } = (await stretchVideo(file, tl, 4))!;
  const fps = 30;
  video.src = URL.createObjectURL(slow);
  video.load();
  await new Promise((r) => video.addEventListener('loadeddata', r, { once: true }));
  const c = document.createElement('canvas');
  c.width = 480;
  c.height = 270;
  const g = c.getContext('2d', { alpha: false })!;
  const frame: number[][] = [];
  const screen: number[][] = [];
  const round = (v: number): number => Math.round(v * 100) / 100;
  const look = (): number[] => {
    const a = video.currentTime * fps;
    const t = performance.now();
    g.drawImage(video, 0, 0, 480, 270);
    const img = g.getImageData(0, 0, 480, 270);
    const b = video.currentTime * fps;
    return [round(a), round(b), readNumber(img), round(performance.now() - t)];
  };
  let on = true;
  const cb = (now: number, m: { mediaTime: number; expectedDisplayTime: number; presentationTime: number; presentedFrames: number }): void => {
    if (!on) return;
    (video as unknown as { requestVideoFrameCallback(f: typeof cb): void }).requestVideoFrameCallback(cb);
    frame.push([round(m.mediaTime * fps), ...look(), round(m.expectedDisplayTime - now), m.presentedFrames]);
  };
  (video as unknown as { requestVideoFrameCallback(f: typeof cb): void }).requestVideoFrameCallback(cb);
  video.playbackRate = rate;
  await video.play();
  // Zwischen den Meldungen: Was zeigt der Browser unabhängig davon?
  let k = 0;
  const tick = (): void => {
    if (!on) return;
    requestAnimationFrame(tick);
    if (++k % 3 === 0) screen.push(look());
  };
  tick();
  await new Promise((r) => {
    video.addEventListener('ended', r, { once: true });
    setTimeout(r, 60000);
  });
  on = false;
  return { frame, screen };
}

/** Wie in der App: Stimmt die Nummer jedes gelesenen Bildes? */
async function app(file: Blob): Promise<unknown> {
  const tl = (await readTimeline(file))!;
  const reader = new FrameReader(video);
  const t0 = performance.now();
  await reader.open(file, tl);
  const off: [number, number][] = [];
  let read = 0;
  const lost = await reader.read({
    wanted: Array.from({ length: FRAMES }, (_, i) => i),
    width: 480,
    height: 270,
    onFrame: (i, img) => {
      read++;
      const n = readNumber(img);
      if (n !== i) off.push([i, n]);
    },
  });
  reader.close();
  return { read, lost: lost.length, wrong: off.length, off, seconds: Math.round(performance.now() - t0) / 1000 };
}

async function run(): Promise<void> {
  const r = await fetch('./pruef.mp4');
  if (!r.ok) return;
  const file = await r.blob();
  const only = new URLSearchParams(location.search).get('nur');
  for (const [name, job] of [
    ['app', () => app(file)],
    ['app2', () => app(file)],
    ['roh1', () => raw(file, 1)],
    ['roh05', () => raw(file, 0.5)],
    ['roh03', () => raw(file, 0.3)],
  ] as [string, () => Promise<unknown>][]) {
    if (only && !name.startsWith(only)) continue;
    try {
      report[name] = await job();
    } catch (e) {
      report[name] = String(e);
    }
  }
  await fetch('/ergebnis', { method: 'POST', body: JSON.stringify(report) }).catch(() => undefined);
  document.querySelector('#stand')!.textContent = 'fertig';
}

Object.assign(window, { drawNumber, FRAMES, report });
void run();
