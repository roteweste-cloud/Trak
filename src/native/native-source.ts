/**
 * Bildquelle der iPad-App: Zeiten, Bilder und Verfolgen kommen aus dem nativen Teil.
 * Bilder holt die Seite als JPEG über trak://app/__frame/<video>/<index>; die App springt dabei
 * auf die gespeicherte Zeit des Bildes (Toleranz 0), die Seite muss also nichts prüfen.
 */
import type {
  DisplayImage,
  EngineDetection,
  EnginePoint,
  EngineRunRequest,
  EngineRunResult,
  FrameSource,
  PixelFrame,
  TrackStatus,
  TrackingEngine,
  Vec2,
  VideoMeta,
} from '../core/types';
import { describeTimes } from '../media/mp4';
import { call, onEvent } from './bridge';

const DISPLAY_MAX = 1600;
const CACHE_ENTRIES = 24;
const STATUS: TrackStatus[] = ['ok', 'uncertain', 'predicted', 'lost', 'manual'];

interface NativeMeta {
  id: string;
  name: string;
  width: number;
  height: number;
  frameCount: number;
  timestamps: number[];
}

class NativeEngine implements TrackingEngine {
  private runId: string | null = null;

  constructor(private readonly id: string) {}

  async detect(frame: number, tap: Vec2, range: { start: number; end: number }): Promise<EngineDetection | null> {
    return call<EngineDetection | null>('detect', { id: this.id, frame, x: tap.x, y: tap.y, rangeStart: range.start, rangeEnd: range.end });
  }

  async track(req: EngineRunRequest, onPoints: (points: EnginePoint[]) => void): Promise<EngineRunResult> {
    const runId = `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
    this.runId = runId;
    let received = 0;
    const off = onEvent('track', (raw) => {
      const e = raw as { runId: string; points: number[][] };
      if (e.runId !== runId) return;
      received++;
      onPoints(e.points.map((p) => ({ frame: p[0], x: p[1], y: p[2], status: STATUS[p[3]] ?? 'ok', confidence: p[4] })));
    });
    try {
      const res = await call<{ end: EngineRunResult['end']; lostFrame: number | null; batches: number }>('track', {
        id: this.id,
        runId,
        startFrame: req.startFrame,
        direction: req.direction,
        endFrame: req.endFrame,
        box: req.box,
        kind: req.kind,
        color: req.color,
        rangeStart: req.rangeStart,
        rangeEnd: req.rangeEnd,
      });
      // Ereignisse und Antwort kommen über getrennte Wege: warten, bis alle Bündel da sind.
      const until = performance.now() + 3000;
      while (received < res.batches && performance.now() < until) await new Promise((r) => setTimeout(r, 10));
      return { end: res.end, lostFrame: res.lostFrame };
    } finally {
      off();
      if (this.runId === runId) this.runId = null;
    }
  }

  cancel(): void {
    if (this.runId) void call('cancel', { runId: this.runId }).catch(() => undefined);
  }
}

export class NativeSource implements FrameSource {
  meta: VideoMeta;
  warning: string | null = null;
  engine: TrackingEngine;
  readonly nativeId: string;
  private readonly cache = new Map<number, ImageBitmap>();
  private readonly inflight = new Map<number, Promise<ImageBitmap>>();
  private readonly dw: number;

  private constructor(m: NativeMeta, origin: VideoMeta['origin']) {
    this.nativeId = m.id;
    this.engine = new NativeEngine(m.id);
    const ts = Float64Array.from(m.timestamps);
    const stats = describeTimes(ts);
    this.meta = {
      name: m.name,
      width: m.width,
      height: m.height,
      frameCount: ts.length,
      timestamps: ts,
      nominalFps: stats.fps,
      isVariableFrameRate: stats.variable,
      durationSec: stats.duration,
      timestampSource: 'container',
      origin,
    };
    this.dw = Math.min(m.width, DISPLAY_MAX);
  }

  static async open(id: string): Promise<NativeSource> {
    const m = await call<NativeMeta>('openVideo', { id });
    return new NativeSource(m, m.name.startsWith('Aufnahme-') ? 'recording' : 'file');
  }

  private fetchFrame(i: number): Promise<ImageBitmap> {
    const url = new URL(`__frame/${this.nativeId}/${i}?w=${this.dw}`, document.baseURI).href;
    return fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error('frame');
        return r.blob();
      })
      .then((b) => createImageBitmap(b));
  }

  async getImage(index: number): Promise<DisplayImage> {
    const i = Math.max(0, Math.min(this.meta.frameCount - 1, index));
    const hit = this.cache.get(i);
    if (hit) {
      this.cache.delete(i);
      this.cache.set(i, hit);
      return hit;
    }
    let p = this.inflight.get(i);
    if (!p) {
      p = this.fetchFrame(i).finally(() => this.inflight.delete(i));
      this.inflight.set(i, p);
    }
    const bmp = await p;
    this.cache.set(i, bmp);
    while (this.cache.size > CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value as number;
      this.cache.delete(oldest);
    }
    return bmp;
  }

  /** Nur Ausweichweg: in der App läuft das Verfolgen nativ und braucht keine Pixel in der Seite. */
  async getPixels(index: number, maxWidth: number): Promise<PixelFrame> {
    const img = await this.getImage(index);
    const w = Math.min(maxWidth, img.width);
    const h = Math.round((w * img.height) / img.width);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, w, h);
    return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data, scale: this.meta.width / w };
  }

  close(): void {
    this.cache.clear();
  }
}
