import type { DisplayImage, FrameSource, PixelFrame, VideoMeta } from '../core/types';
import { renderFrame, type Scene } from '../sim/scene';

/** Eingebautes Beispiel: Bilder werden aus einer Szene gerechnet, keine Videodatei nötig. */
export class SyntheticSource implements FrameSource {
  meta: VideoMeta;
  warning: string | null = null;
  readonly scene: Scene;
  private cache = new Map<number, HTMLCanvasElement>();

  constructor(scene: Scene) {
    this.scene = scene;
    const ts = new Float64Array(scene.frames);
    for (let i = 0; i < scene.frames; i++) ts[i] = i / scene.fps;
    this.meta = {
      name: scene.title,
      width: scene.width,
      height: scene.height,
      frameCount: scene.frames,
      timestamps: ts,
      nominalFps: scene.fps,
      isVariableFrameRate: false,
      durationSec: scene.frames / scene.fps,
      timestampSource: 'synthetic',
      origin: 'demo',
    };
  }

  async getImage(index: number): Promise<DisplayImage> {
    const i = Math.max(0, Math.min(this.meta.frameCount - 1, index));
    const hit = this.cache.get(i);
    if (hit) return hit;
    const f = renderFrame(this.scene, i);
    const c = document.createElement('canvas');
    c.width = f.width;
    c.height = f.height;
    c.getContext('2d')!.putImageData(new ImageData(f.data as Uint8ClampedArray<ArrayBuffer>, f.width, f.height), 0, 0);
    this.cache.set(i, c);
    if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value as number);
    return c;
  }

  async getPixels(index: number, maxWidth: number): Promise<PixelFrame> {
    const f = renderFrame(this.scene, Math.max(0, Math.min(this.meta.frameCount - 1, index)));
    if (f.width <= maxWidth) return f;
    const k = f.width / maxWidth;
    const w = Math.round(maxWidth);
    const h = Math.round(f.height / k);
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = Math.min(f.width - 1, Math.floor(x * k));
        const sy = Math.min(f.height - 1, Math.floor(y * k));
        const so = (sy * f.width + sx) * 4;
        const o = (y * w + x) * 4;
        out[o] = f.data[so];
        out[o + 1] = f.data[so + 1];
        out[o + 2] = f.data[so + 2];
        out[o + 3] = 255;
      }
    }
    return { width: w, height: h, data: out, scale: f.width / w };
  }

  close(): void {
    this.cache.clear();
  }
}
