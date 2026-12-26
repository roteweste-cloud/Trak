/**
 * Bildquelle über WebCodecs (VideoDecoder) für iPadOS 16.4+ (H.264), iPadOS 17.4+ (HEVC)
 * und Desktop-Browser. Dekodiert direkt aus dem MP4/MOV-Container ohne <video>.currentTime-Raten
 * → 100 % bildgenau auch bei 120/240 B/s und deutlich schnelleres Tracking.
 * Auf älteren Geräten (z. B. iPad Air 2 / iPadOS 15) greift automatisch ElementSource.
 */
import type { DisplayImage, FrameSource, PixelFrame, SlowMoMetadata, VideoMeta } from '../core/types';
import type { OpenOptions } from './element-source';
import { describeTimes, readMp4Timeline, type Mp4Timeline } from './mp4';
import { readMp4TrackSamples, type Mp4TrackSamples } from './mp4-samples';

const DISPLAY_MAX = 1280;

function cacheBudgetBytes(): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const isTouchApple =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && !('deviceMemory' in nav));
  if (isTouchApple || (nav.deviceMemory && nav.deviceMemory <= 3)) return 36 * 1024 * 1024;
  return 96 * 1024 * 1024;
}

function releaseCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

function buildSlowMoMeta(tl: Mp4Timeline, fps: number, origin: 'file' | 'recording'): SlowMoMetadata {
  if (fps >= 75) {
    return { kind: 'native-hfr', taggedCaptureFps: tl.taggedCaptureFps, hadElstRamp: tl.hadElstRamp };
  }
  if (origin === 'file' && fps <= 31) {
    return { kind: 'rendered-30fps', taggedCaptureFps: tl.taggedCaptureFps, hadElstRamp: tl.hadElstRamp };
  }
  return { kind: 'none', taggedCaptureFps: tl.taggedCaptureFps, hadElstRamp: tl.hadElstRamp };
}

export class WebCodecsSource implements FrameSource {
  meta: VideoMeta;
  warning: string | null = null;
  private readonly file: Blob;
  private readonly track: Mp4TrackSamples;
  private readonly config: VideoDecoderConfig;
  private readonly cache = new Map<number, HTMLCanvasElement>();
  private readonly dw: number;
  private readonly dh: number;
  private readonly maxEntries: number;
  private chain: Promise<unknown> = Promise.resolve();
  private scratch: HTMLCanvasElement | null = null;
  private closed = false;

  private constructor(file: Blob, track: Mp4TrackSamples, config: VideoDecoderConfig, meta: VideoMeta) {
    this.file = file;
    this.track = track;
    this.config = config;
    this.meta = meta;
    this.dw = Math.min(meta.width, DISPLAY_MAX);
    this.dh = Math.round((this.dw * meta.height) / meta.width);
    this.maxEntries = Math.max(6, Math.floor(cacheBudgetBytes() / (this.dw * this.dh * 4)));
  }

  static isSupported(): boolean {
    return typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
  }

  static async tryOpen(file: Blob, opt: OpenOptions): Promise<WebCodecsSource | null> {
    if (!WebCodecsSource.isSupported()) return null;
    const tl = await readMp4Timeline(file);
    if (!tl || tl.fragmented || tl.times.length < 2) return null;
    const track = await readMp4TrackSamples(file, tl);
    if (!track || track.samples.length !== tl.times.length) return null;

    const config: VideoDecoderConfig = {
      codec: track.codec,
      description: track.description,
      codedWidth: track.codedWidth,
      codedHeight: track.codedHeight,
      hardwareAcceleration: 'prefer-hardware',
    };
    const sup = await VideoDecoder.isConfigSupported(config).catch(() => ({ supported: false }));
    if (!sup.supported) return null;

    opt.onProgress?.(0.5, 'Hardware-Decoder wird vorbereitet …');

    const t0 = tl.times[0];
    const zeroed = new Float64Array(tl.times.length);
    for (let i = 0; i < tl.times.length; i++) zeroed[i] = tl.times[i] - t0;
    const stats = describeTimes(zeroed);
    const swap = track.rotationDeg === 90 || track.rotationDeg === 270;
    const width = swap ? track.codedHeight : track.codedWidth;
    const height = swap ? track.codedWidth : track.codedHeight;

    const meta: VideoMeta = {
      name: opt.name,
      width,
      height,
      frameCount: zeroed.length,
      timestamps: zeroed,
      nominalFps: stats.fps,
      isVariableFrameRate: stats.variable,
      durationSec: stats.duration,
      timestampSource: 'container',
      origin: opt.origin,
      slowMo: buildSlowMoMeta(tl, stats.fps, opt.origin),
      decodeStrategy: 'webcodecs',
    };

    const src = new WebCodecsSource(file, track, config, meta);
    // Probe-Dekodierung von Bild 0, um sicherzustellen, dass der Codec auf diesem Gerät real dekodiert
    try {
      await src.getImage(0);
    } catch {
      src.close();
      return null;
    }
    opt.onProgress?.(1, 'Fertig');
    return src;
  }

  private drawRotated(frame: VideoFrame): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = this.dw;
    c.height = this.dh;
    const ctx = c.getContext('2d')!;
    const rot = this.track.rotationDeg;
    if (rot === 0) {
      ctx.drawImage(frame, 0, 0, this.dw, this.dh);
    } else {
      ctx.save();
      if (rot === 90) {
        ctx.translate(this.dw, 0);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(frame, 0, 0, this.dh, this.dw);
      } else if (rot === 180) {
        ctx.translate(this.dw, this.dh);
        ctx.rotate(Math.PI);
        ctx.drawImage(frame, 0, 0, this.dw, this.dh);
      } else {
        ctx.translate(0, this.dh);
        ctx.rotate(-Math.PI / 2);
        ctx.drawImage(frame, 0, 0, this.dh, this.dw);
      }
      ctx.restore();
    }
    return c;
  }

  private putCache(displayIdx: number, canvas: HTMLCanvasElement): void {
    const prev = this.cache.get(displayIdx);
    if (prev && prev !== canvas) releaseCanvas(prev);
    this.cache.delete(displayIdx);
    this.cache.set(displayIdx, canvas);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value as number;
      const oldCanvas = this.cache.get(oldest);
      this.cache.delete(oldest);
      if (oldCanvas) releaseCanvas(oldCanvas);
    }
  }

  private decodeGopFor(displayIdx: number): Promise<HTMLCanvasElement> {
    const run = this.chain.then(() => this.doDecodeGop(displayIdx));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doDecodeGop(targetDisplay: number): Promise<HTMLCanvasElement> {
    const hit = this.cache.get(targetDisplay);
    if (hit) return hit;

    const samples = this.track.samples;
    const targetDecode = this.track.displayToDecode[targetDisplay];

    // Letzten Keyframe <= targetDecode finden
    let keyIdx = targetDecode;
    while (keyIdx > 0 && !samples[keyIdx].isKey) keyIdx--;

    // Bei B-Frames ggf. ein paar Samples nach targetDecode mitfüttern, bis targetDisplay ausgegeben wird
    const endDecode = Math.min(samples.length - 1, targetDecode + 6);
    const targetTsUs = samples[targetDecode].timestampUs;

    // Alle benötigten Chunks in einem Slice-Block laden (schneller als viele kleine Reads)
    const minOff = samples[keyIdx].offset;
    let maxEnd = minOff;
    for (let i = keyIdx; i <= endDecode; i++) {
      const e = samples[i].offset + samples[i].size;
      if (e > maxEnd) maxEnd = e;
    }
    const gopBuf = await this.file.slice(minOff, maxEnd).arrayBuffer();

    return new Promise<HTMLCanvasElement>((resolve, reject) => {
      let result: HTMLCanvasElement | null = null;
      let failed: Error | null = null;

      const dec = new VideoDecoder({
        output: (frame) => {
          try {
            // Zuordnung über timestampUs (oder nächstliegendes Sample im GOP)
            let matchedDisplay = -1;
            for (let i = keyIdx; i <= endDecode; i++) {
              if (Math.abs(samples[i].timestampUs - frame.timestamp) <= 10) {
                matchedDisplay = samples[i].displayIndex;
                break;
              }
            }
            if (matchedDisplay === targetDisplay || Math.abs(frame.timestamp - targetTsUs) <= 10) {
              const canvas = this.drawRotated(frame);
              this.putCache(targetDisplay, canvas);
              result = canvas;
            } else if (matchedDisplay >= 0 && Math.abs(matchedDisplay - targetDisplay) <= 4 && !this.cache.has(matchedDisplay)) {
              // Nachbarbilder im selben GOP direkt mitcachen für flüssiges Vor-/Zurücksteppen
              this.putCache(matchedDisplay, this.drawRotated(frame));
            }
          } finally {
            frame.close();
          }
        },
        error: (err) => {
          failed = err instanceof Error ? err : new Error(String(err));
        },
      });

      try {
        dec.configure(this.config);
        for (let i = keyIdx; i <= endDecode; i++) {
          const s = samples[i];
          const data = new Uint8Array(gopBuf, s.offset - minOff, s.size);
          dec.decode(
            new EncodedVideoChunk({
              type: s.isKey ? 'key' : 'delta',
              timestamp: s.timestampUs,
              duration: s.durationUs,
              data,
            }),
          );
        }
        dec
          .flush()
          .then(() => {
            try {
              dec.close();
            } catch {
              /* ignore */
            }
            if (failed) reject(failed);
            else if (result) resolve(result);
            else reject(new Error('frame-missing'));
          })
          .catch((err) => {
            try {
              dec.close();
            } catch {
              /* ignore */
            }
            reject(err);
          });
      } catch (err) {
        try {
          dec.close();
        } catch {
          /* ignore */
        }
        reject(err);
      }
    });
  }

  async getImage(index: number): Promise<DisplayImage> {
    if (this.closed) throw new Error('closed');
    const i = Math.max(0, Math.min(this.meta.frameCount - 1, index));
    const hit = this.cache.get(i);
    if (hit) {
      this.cache.delete(i);
      this.cache.set(i, hit);
      return hit;
    }
    return this.decodeGopFor(i);
  }

  async getPixels(index: number, maxWidth: number): Promise<PixelFrame> {
    const img = (await this.getImage(index)) as HTMLCanvasElement;
    const w = Math.min(maxWidth, img.width);
    const h = Math.round((w * img.height) / img.width);
    if (!this.scratch) this.scratch = document.createElement('canvas');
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
    this.closed = true;
    for (const c of this.cache.values()) releaseCanvas(c);
    this.cache.clear();
    if (this.scratch) {
      releaseCanvas(this.scratch);
      this.scratch = null;
    }
  }
}
