// Holt Bilder aus einem Video, jedes mit seiner richtigen Nummer.
//
// Das Video läuft einmal sichtbar durch, `requestVideoFrameCallback` meldet jedes gezeigte Bild. Einzelsprünge
// (currentTime) sind auf alten iPads zehnmal langsamer und bleiben für Reste. Lücken werden nie aufgefüllt:
// Was auch der zweite Durchlauf nicht liefert, fehlt ehrlich in der Messung.

import { nearestIndex } from '../core/math.ts';
import { stretchVideo } from './stretch.ts';
import type { VideoTimeline } from './timeline.ts';

/** Bilder pro Sekunde, die auch ein 60-Hz-Bildschirm sicher einzeln zeigt. */
const CALM = 30;
const BRISK = 45;

/** Rechenzeit, die je Sekunde für das Auslesen der Bilder zur Verfügung steht (ms) */
const ROOM = 920;

interface FrameMeta {
  mediaTime: number;
}
type Callback = (now: number, meta: FrameMeta) => void;

export interface ReadOptions {
  /** Gesuchte Bildnummern, aufsteigend. */
  wanted: ArrayLike<number>;
  width: number;
  height: number;
  onFrame: (index: number, image: ImageData) => void;
  onProgress?: (share: number) => void;
  signal?: AbortSignal;
  /** true: Ein schneller Durchlauf genügt, Lücken sind erlaubt (Bewegungssuche). */
  rough?: boolean;
  /** Tempo des groben Durchlaufs in Bildern der Datei pro Sekunde. */
  roughFps?: number;
}

export class ReadAborted extends Error {
  constructor() {
    super('Lesen abgebrochen');
    this.name = 'ReadAborted';
  }
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function once(target: EventTarget, type: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => (): void => {
      clearTimeout(timer);
      target.removeEventListener(type, hit);
      resolve(ok);
    };
    const hit = done(true);
    const timer = setTimeout(done(false), ms);
    target.addEventListener(type, hit);
  });
}

/** Zusammenhängende Abschnitte; kleine Lücken werden mitgelesen, weil ein Sprung länger dauert. */
export function runsOf(indices: number[], bridge: number): [number, number][] {
  const runs: [number, number][] = [];
  for (const i of indices) {
    const last = runs[runs.length - 1];
    if (last && i - last[1] <= bridge) last[1] = i;
    else runs.push([i, i]);
  }
  return runs;
}

/** Stichprobe gleich? Zwei verschiedene Kamerabilder sind wegen des Rauschens nie exakt gleich. */
function sameImage(a: ImageData, b: ImageData): boolean {
  const x = new Uint32Array(a.data.buffer, a.data.byteOffset, a.data.length >> 2);
  const y = new Uint32Array(b.data.buffer, b.data.byteOffset, b.data.length >> 2);
  for (let i = 0; i < x.length; i += 37) if (x[i] !== y[i]) return false;
  return true;
}

export class FrameReader {
  readonly video: HTMLVideoElement;
  private times: Float64Array = new Float64Array(0);
  private factor = 1;
  private shownFps = CALM;
  private url = '';
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D | null = null;

  constructor(video: HTMLVideoElement) {
    this.video = video;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    video.preload = 'auto';
    video.disableRemotePlayback = true;
  }

  /** Öffnet eine Datei. Schnelle Aufnahmen werden dabei so gestreckt, dass jedes Bild gezeigt wird. */
  async open(file: Blob, tl: VideoTimeline): Promise<void> {
    this.close();
    let shown = file;
    this.factor = 1;
    if (tl.fps > BRISK) {
      const s = await stretchVideo(file, tl, tl.fps / CALM).catch(() => null);
      if (s) {
        shown = s.file;
        this.factor = s.factor;
      }
    }
    if (await this.load(shown)) {
      this.times = tl.times;
      this.shownFps = tl.fps / this.factor;
      return;
    }
    // Der Browser mag die geänderte Datei nicht: Original nehmen und langsam abspielen.
    if (shown !== file && (await this.load(file))) {
      this.factor = 1;
      this.times = tl.times;
      this.shownFps = tl.fps;
      return;
    }
    throw new Error('Dieses Video kann der Browser nicht abspielen.');
  }

  private async load(file: Blob): Promise<boolean> {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(file);
    const v = this.video;
    v.src = this.url;
    v.load();
    const until = performance.now() + 12000;
    while (performance.now() < until) {
      if (v.error) return false;
      if (v.readyState >= 2 && v.videoWidth > 0) return true;
      await Promise.race([once(v, 'loadeddata', 250), once(v, 'error', 250)]);
    }
    return v.readyState >= 1 && v.videoWidth > 0;
  }

  close(): void {
    this.video.pause();
    if (this.url) {
      this.video.removeAttribute('src');
      this.video.load();
      URL.revokeObjectURL(this.url);
      this.url = '';
    }
  }

  /** Dateizeit (ungestreckt) → Zeit im angezeigten Video */
  toShown(fileTime: number): number {
    return fileTime * this.factor;
  }

  private indexAt(shownTime: number): number {
    return nearestIndex(this.times, shownTime / this.factor);
  }

  private grab(w: number, h: number): ImageData {
    if (!this.ctx || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      // Ohne „willReadFrequently“: Dann darf die Grafikkarte verkleinern.
      this.ctx = this.canvas.getContext('2d', { alpha: false })!;
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'medium';
    }
    this.ctx.drawImage(this.video, 0, 0, w, h);
    return this.ctx.getImageData(0, 0, w, h);
  }

  /** Liest die gesuchten Bilder. Ergebnis: Nummern, die nicht zu bekommen waren. */
  async read(o: ReadOptions): Promise<number[]> {
    const open = new Set<number>(Array.from(o.wanted));
    const total = open.size;
    if (total === 0) return [];
    const emit = (i: number, image: ImageData): void => {
      if (!open.delete(i)) return;
      o.onFrame(i, image);
      o.onProgress?.(1 - open.size / total);
    };
    const left = (): number[] => [...open].sort((a, b) => a - b);

    if (o.rough) {
      const all = left();
      const rate = (o.roughFps ?? 90) / this.shownFps;
      await this.play(all[0]!, all[all.length - 1]!, rate, false, o, open, emit);
      this.video.pause();
      return left();
    }

    for (const [round, fps] of [CALM, CALM, CALM / 2].entries()) {
      // Reste aus wenigen Einzelbildern lohnen keinen weiteren Durchlauf.
      if (round > 0 && open.size <= 4) break;
      for (const [a, b] of runsOf(left(), 20)) {
        await this.play(a, b, fps / this.shownFps, round === 0, o, open, emit, round > 0);
      }
      if (open.size === 0) break;
    }
    this.video.pause();
    for (const i of left().slice(0, 40)) {
      if (o.signal?.aborted) throw new ReadAborted();
      const image = await this.single(i, o);
      if (image) emit(i, image);
    }
    return left();
  }

  /** Spielt Bild a bis b ab und reicht die gesuchten weiter. */
  private async play(
    a: number,
    b: number,
    startRate: number,
    mayHurry: boolean,
    o: ReadOptions,
    open: Set<number>,
    emit: (i: number, image: ImageData) => void,
    acceptTwins = false,
  ): Promise<void> {
    const v = this.video;
    const n = this.times.length;
    if (!('requestVideoFrameCallback' in v)) return;
    const request = (cb: Callback): number =>
      (v as unknown as { requestVideoFrameCallback(cb: Callback): number }).requestVideoFrameCallback(cb);

    const from = Math.max(0, this.toShown(this.times[Math.max(0, a - 2)]!) - 0.001);
    v.pause();
    if (Math.abs(v.currentTime - from) > 0.002) {
      const seeked = once(v, 'seeked', 4000);
      v.currentTime = from;
      await seeked;
    }
    const setRate = (r: number): void => {
      try {
        v.playbackRate = Math.min(8, Math.max(0.1, r));
      } catch {
        /* Rate nicht erlaubt: normales Tempo */
      }
    };
    let rate = startRate;
    setRate(rate);

    await new Promise<void>((resolve, reject) => {
      let finished = false;
      let pending: { i: number; image: ImageData } | null = null;
      let lastIndex = -1;
      let calm = 0;
      let seen = 0;
      let busy = 0;
      let alive = performance.now();
      let nudges = 0;

      const flush = (): void => {
        if (pending) emit(pending.i, pending.image);
        pending = null;
      };
      const finish = (error?: Error): void => {
        if (finished) return;
        finished = true;
        clearInterval(guard);
        v.removeEventListener('ended', onEnd);
        v.pause();
        if (error) reject(error);
        else {
          flush();
          resolve();
        }
      };
      const onEnd = (): void => finish();

      const onFrame: Callback = (_now, meta) => {
        if (finished) return;
        if (o.signal?.aborted) return finish(new ReadAborted());
        request(onFrame);
        const t0 = performance.now();
        alive = t0;
        const i = this.indexAt(meta.mediaTime);
        if (i > b + 1 || (i > b && !pending)) return finish();
        const useful = open.has(i) || pending !== null;
        if (useful && i !== lastIndex) {
          const image = this.grab(o.width, o.height);
          // Zeichnet der Browser schon das nächste Bild, kommt dasselbe Bild gleich noch einmal unter der
          // richtigen Nummer. Deshalb wird jedes Bild erst weitergegeben, wenn das nächste anders aussieht.
          if (pending && !acceptTwins && !o.rough && sameImage(pending.image, image)) pending = null;
          else flush();
          pending = open.has(i) ? { i, image } : null;
        }
        const missed = lastIndex >= 0 && i > lastIndex + 1;
        lastIndex = i;
        const took = performance.now() - t0;
        busy = busy ? busy * 0.85 + took * 0.15 : took;
        // Zu langsam für dieses Tempo: gleich langsamer abspielen statt später alles noch einmal
        const slowest = busy > 0 ? ROOM / (busy * this.shownFps) : Infinity;
        if (!o.rough && ++seen >= 10 && rate > slowest * 1.1 && rate > 0.3) {
          rate = Math.max(0.3, slowest);
          mayHurry = false;
          setRate(rate);
        } else if (mayHurry) {
          calm = missed ? 0 : calm + 1;
          if (missed && rate > startRate) {
            rate = startRate;
            mayHurry = false;
            setRate(rate);
          } else if (calm >= 12 && busy < 9 && rate === startRate) {
            rate = startRate * (BRISK / CALM);
            setRate(rate);
          }
        }
        if (i >= n - 1) finish();
      };

      const guard = setInterval(() => {
        if (o.signal?.aborted) return finish(new ReadAborted());
        if (document.hidden) {
          alive = performance.now(); // Seite im Hintergrund: abwarten, danach geht es weiter
          return;
        }
        if (performance.now() - alive < 1500) return;
        if (v.ended || ++nudges > 3) return finish();
        alive = performance.now();
        v.play().catch(() => undefined);
      }, 250);

      v.addEventListener('ended', onEnd);
      request(onFrame);
      v.play().catch(() => undefined);
    });
  }

  /** Ein einzelnes Bild durch Springen holen. */
  private async single(i: number, o: ReadOptions): Promise<ImageData | null> {
    const v = this.video;
    const t = this.toShown(this.times[i]!);
    const next = i + 1 < this.times.length ? this.toShown(this.times[i + 1]!) : t + 1 / this.shownFps;
    let seen: number | null = null;
    if ('requestVideoFrameCallback' in v) {
      (v as unknown as { requestVideoFrameCallback(cb: Callback): number }).requestVideoFrameCallback((_n, m) => {
        seen = this.indexAt(m.mediaTime);
      });
    }
    const seeked = once(v, 'seeked', 3000);
    v.currentTime = (t + next) / 2;
    if (!(await seeked)) return null;
    for (let k = 0; k < 12 && seen === null; k++) await wait(16);
    if (seen !== null && seen !== i) return null;
    return this.grab(o.width, o.height);
  }

  /** Zeigt ein Bild scharf an (für die ruhende Zeitmarke). */
  async show(fileTime: number): Promise<void> {
    const seeked = once(this.video, 'seeked', 1500);
    this.video.currentTime = this.toShown(fileTime) + 0.25 / this.shownFps;
    await seeked;
  }
}
