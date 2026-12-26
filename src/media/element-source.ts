/**
 * Bildquelle über ein <video>-Element. Die Zeit jedes Bildes kommt NICHT aus currentTime,
 * sondern aus der Zeitleiste der Datei (mp4.ts) bzw. aus einem messenden Durchlauf.
 * Gesprungen wird in die Mitte des Bildabstands; mit requestVideoFrameCallback wird geprüft,
 * ob wirklich das gewünschte Bild angezeigt wird.
 */
import type { DisplayImage, FrameSource, PixelFrame, SlowMoMetadata, VideoMeta } from '../core/types';
import { describeTimes, readMp4Timeline } from './mp4';
import { retimeHighFpsForVideoElement } from './mp4-retime';

const DISPLAY_MAX = 1280;

function cacheBudgetBytes(): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const isTouchApple =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && !('deviceMemory' in nav));
  // iPad Air 2 hat 2 GB RAM: kleineres Canvas-Budget schützt vor Safari-Jetsam-Abstürzen
  if (isTouchApple || (nav.deviceMemory && nav.deviceMemory <= 3)) return 36 * 1024 * 1024;
  return 96 * 1024 * 1024;
}

function releaseCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

export interface OpenOptions {
  name: string;
  origin: 'file' | 'recording';
  onProgress?: (fraction: number, label: string) => void;
}

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, md: { mediaTime: number }) => void) => number;
};

function waitEvent(el: EventTarget, ok: string, bad = 'error', timeoutMs = 20000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeoutMs);
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onBad = () => {
      cleanup();
      reject(new Error('error'));
    };
    function cleanup() {
      clearTimeout(t);
      el.removeEventListener(ok, onOk);
      el.removeEventListener(bad, onBad);
    }
    el.addEventListener(ok, onOk);
    el.addEventListener(bad, onBad);
  });
}

function makeVideo(url: string): HTMLVideoElement {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.setAttribute('playsinline', '');
  v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  v.src = url;
  document.body.appendChild(v);
  return v;
}

/** Duration von MediaRecorder-WebM ist anfangs Infinity: einmal ans Ende springen. */
async function fixDuration(v: HTMLVideoElement): Promise<void> {
  if (Number.isFinite(v.duration) && v.duration > 0) return;
  v.currentTime = 1e101;
  try {
    await waitEvent(v, 'durationchange', 'error', 4000);
  } catch {
    /* weiter */
  }
  v.currentTime = 0;
  try {
    await waitEvent(v, 'seeked', 'error', 4000);
  } catch {
    /* weiter */
  }
}

/** Misst die Bildzeiten durch langsames Abspielen (für Dateien, die der Parser nicht liest). */
export async function scanTimeline(
  v: HTMLVideoElement,
  onProgress?: (f: number) => void,
): Promise<Float64Array | null> {
  const rv = v as VideoWithRvfc;
  if (!rv.requestVideoFrameCallback) return null;
  await fixDuration(v);
  const dur = Number.isFinite(v.duration) ? v.duration : 0;
  const times: number[] = [];
  v.currentTime = 0;
  try {
    await waitEvent(v, 'seeked', 'error', 5000);
  } catch {
    /* ok */
  }
  v.playbackRate = 0.25;
  return new Promise((resolve) => {
    let finished = false;
    const limit = setTimeout(() => finish(), Math.max(8000, (dur || 20) * 6000));
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(limit);
      v.pause();
      v.playbackRate = 1;
      resolve(times.length > 2 ? Float64Array.from(times) : null);
    };
    const tick = (_now: number, md: { mediaTime: number }): void => {
      if (finished) return;
      const last = times[times.length - 1];
      if (last === undefined || md.mediaTime > last + 1e-6) times.push(md.mediaTime);
      if (dur > 0) onProgress?.(Math.min(1, md.mediaTime / dur));
      rv.requestVideoFrameCallback!(tick);
    };
    rv.requestVideoFrameCallback!(tick);
    v.addEventListener('ended', finish, { once: true });
    v.play().catch(() => finish());
  });
}

export class ElementSource implements FrameSource {
  meta: VideoMeta;
  warning: string | null = null;
  private readonly video: HTMLVideoElement;
  private readonly url: string;
  private readonly times: Float64Array;
  private readonly cache = new Map<number, HTMLCanvasElement>();
  private readonly dw: number;
  private readonly dh: number;
  private readonly maxEntries: number;
  private chain: Promise<unknown> = Promise.resolve();
  private checked = 0;
  private mismatches = 0;
  private scratch: HTMLCanvasElement | null = null;

  private constructor(video: HTMLVideoElement, url: string, times: Float64Array, meta: VideoMeta, warning: string | null) {
    this.video = video;
    this.url = url;
    this.times = times;
    this.meta = meta;
    this.warning = warning;
    this.dw = Math.min(meta.width, DISPLAY_MAX);
    this.dh = Math.round((this.dw * meta.height) / meta.width);
    this.maxEntries = Math.max(6, Math.floor(cacheBudgetBytes() / (this.dw * this.dh * 4)));
  }

  static async open(file: Blob, opt: OpenOptions): Promise<ElementSource> {
    opt.onProgress?.(0.05, 'Zeiten der Bilder werden gelesen …');
    let source: 'container' | 'measured' = 'container';
    let warning: string | null = null;
    const tl = await readMp4Timeline(file);

    // Zero-Copy-HFR-Retimer für Safari 15 (iPad Air 2 ohne WebCodecs):
    // Streckt echte >= 75-B/s-Videos für <video> auf 30 B/s (33,3-ms-Raster), ohne mdat zu kopieren.
    let videoBlob: Blob = file;
    let seekTimes: Float64Array | null = tl ? (tl.playbackTimes ?? tl.times) : null;
    let decodeStrategy: 'video' | 'video-retimed' = 'video';
    if (tl && !tl.fragmented) {
      const retimed = await retimeHighFpsForVideoElement(file, tl, 30);
      if (retimed) {
        videoBlob = retimed.blob;
        seekTimes = retimed.seekTimes;
        decodeStrategy = 'video-retimed';
      }
    }

    const loadVideoElement = async (blob: Blob): Promise<{ video: HTMLVideoElement; url: string }> => {
      const url = URL.createObjectURL(blob);
      const video = makeVideo(url);
      try {
        await waitEvent(video, 'loadeddata');
        if (!video.videoWidth || !video.videoHeight) throw new Error('open');
        return { video, url };
      } catch {
        video.remove();
        URL.revokeObjectURL(url);
        throw new Error('open');
      }
    };

    opt.onProgress?.(0.15, 'Video wird geöffnet …');
    let loaded: { video: HTMLVideoElement; url: string };
    try {
      loaded = await loadVideoElement(videoBlob);
    } catch {
      if (videoBlob !== file) {
        // Fallback auf Originaldatei, falls Safari das gepatchte Blob ablehnt
        decodeStrategy = 'video';
        seekTimes = tl ? (tl.playbackTimes ?? tl.times) : null;
        loaded = await loadVideoElement(file);
      } else {
        throw new Error('open');
      }
    }
    const { video, url } = loaded;

    let times: Float64Array | null = tl ? tl.times : null;
    if (!times || times.length < 2) {
      source = 'measured';
      opt.onProgress?.(0.25, 'Bildzeiten werden durch Abspielen gemessen …');
      times = await scanTimeline(video, (f) => opt.onProgress?.(0.25 + f * 0.7, 'Bildzeiten werden durch Abspielen gemessen …'));
      if (!times) {
        video.remove();
        URL.revokeObjectURL(url);
        throw new Error('timeline');
      }
      seekTimes = times;
    }
    const t0 = times[0];
    const zeroed = new Float64Array(times.length);
    for (let i = 0; i < times.length; i++) zeroed[i] = times[i] - t0;
    const stats = describeTimes(zeroed);
    if (source === 'measured') {
      warning =
        'Die Zeiten dieses Videos wurden beim Abspielen gemessen. Prüfe die Bildrate: Bei einer Aufnahme vom iPad nimmt die Kamera-App im Zeitlupenmodus genauere Videos auf.';
    }
    const slowMo: SlowMoMetadata =
      stats.fps >= 75
        ? { kind: 'native-hfr', taggedCaptureFps: tl?.taggedCaptureFps, hadElstRamp: tl?.hadElstRamp }
        : opt.origin === 'file' && stats.fps <= 31
          ? { kind: 'rendered-30fps', taggedCaptureFps: tl?.taggedCaptureFps, hadElstRamp: tl?.hadElstRamp }
          : { kind: 'none', taggedCaptureFps: tl?.taggedCaptureFps, hadElstRamp: tl?.hadElstRamp };
    const meta: VideoMeta = {
      name: opt.name,
      width: video.videoWidth,
      height: video.videoHeight,
      frameCount: zeroed.length,
      timestamps: zeroed,
      nominalFps: stats.fps,
      isVariableFrameRate: stats.variable,
      durationSec: stats.duration,
      timestampSource: source,
      origin: opt.origin,
      slowMo,
      decodeStrategy,
    };
    opt.onProgress?.(1, 'Fertig');
    // Hinweis: seekTimes bleiben für das bildgenaue Springen im <video>-Element erhalten
    return new ElementSource(video, url, seekTimes ?? times, meta, warning);
  }

  private verify(i: number, mediaTime: number): void {
    const gap = i + 1 < this.times.length ? this.times[i + 1] - this.times[i] : this.times[i] - this.times[Math.max(0, i - 1)];
    this.checked++;
    if (Math.abs(mediaTime - this.times[i]) > Math.max(0.6 * gap, 0.0005)) this.mismatches++;
    if (this.checked >= 6 && this.mismatches / this.checked > 0.25 && !this.warning) {
      this.warning =
        'Dieses Gerät springt nicht in jedem Fall auf das richtige Bild. Zeiten und Orte können um ein Bild abweichen.';
    }
  }

  private seekTo(i: number): Promise<void> {
    const run = this.chain.then(() => this.doSeek(i));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private doSeek(i: number): Promise<void> {
    const v = this.video as VideoWithRvfc;
    const t = this.times[i];
    const next = i + 1 < this.times.length ? this.times[i + 1] : t + (t - this.times[Math.max(0, i - 1)]);
    const target = t + Math.min(next - t, 0.05) * 0.5;
    if (Math.abs(v.currentTime - target) < 1e-9 && !v.seeking) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        v.removeEventListener('seeked', onSeeked);
        resolve();
      };
      const onSeeked = (): void => {
        if (v.requestVideoFrameCallback) {
          const wait = setTimeout(finish, 120);
          v.requestVideoFrameCallback((_n, md) => {
            clearTimeout(wait);
            this.verify(i, md.mediaTime);
            finish();
          });
        } else finish();
      };
      const guard = setTimeout(finish, 4000);
      v.addEventListener('seeked', onSeeked);
      v.currentTime = target;
    });
  }

  async getImage(index: number): Promise<DisplayImage> {
    const i = Math.max(0, Math.min(this.meta.frameCount - 1, index));
    const hit = this.cache.get(i);
    if (hit) {
      this.cache.delete(i);
      this.cache.set(i, hit);
      return hit;
    }
    await this.seekTo(i);
    const c = document.createElement('canvas');
    c.width = this.dw;
    c.height = this.dh;
    c.getContext('2d')!.drawImage(this.video, 0, 0, this.dw, this.dh);
    this.cache.set(i, c);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value as number;
      const oldCanvas = this.cache.get(oldest);
      this.cache.delete(oldest);
      if (oldCanvas) releaseCanvas(oldCanvas);
    }
    return c;
  }

  async getPixels(index: number, maxWidth: number): Promise<PixelFrame> {
    const img = (await this.getImage(index)) as HTMLCanvasElement;
    const w = Math.min(maxWidth, img.width);
    const h = Math.round((w * img.height) / img.width);
    if (!this.scratch) {
      this.scratch = document.createElement('canvas');
    }
    const s = this.scratch;
    if (s.width !== w || s.height !== h) {
      s.width = w;
      s.height = h;
    }
    const ctx = s.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: data.data, scale: this.meta.width / w };
  }

  close(): void {
    for (const c of this.cache.values()) releaseCanvas(c);
    this.cache.clear();
    if (this.scratch) {
      releaseCanvas(this.scratch);
      this.scratch = null;
    }
    this.video.removeAttribute('src');
    this.video.load();
    this.video.remove();
    URL.revokeObjectURL(this.url);
  }
}
