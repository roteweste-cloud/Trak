import type { Prepared } from './image';

/**
 * Hintergrundbild als Median über mehrere Bilder. Bei fester Kamera (Stativ, Normalfall im
 * Unterricht) ist alles, was davon abweicht, das bewegte Objekt: unabhängig von Drehung,
 * Unschärfe und Muster des Objekts.
 */
export class Background {
  constructor(
    readonly width: number,
    readonly height: number,
    readonly gray: Float32Array,
    readonly meanLum: number,
  ) {}

  static build(frames: Prepared[]): Background | null {
    if (frames.length < 3) return null;
    const { width, height } = frames[0];
    if (frames.some((f) => f.width !== width || f.height !== height)) return null;
    const n = width * height;
    const out = new Float32Array(n);
    const k = frames.length;
    const buf = new Float32Array(k);
    const gains = frames.map((f) => frames[0].meanLum / (f.meanLum || 1));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < k; j++) buf[j] = frames[j].gray[i] * gains[j];
      // Einfügesortierung, k ist klein
      for (let a = 1; a < k; a++) {
        const v = buf[a];
        let b = a - 1;
        while (b >= 0 && buf[b] > v) {
          buf[b + 1] = buf[b];
          b--;
        }
        buf[b + 1] = v;
      }
      out[i] = buf[k >> 1];
    }
    let sum = 0;
    for (let i = 0; i < n; i++) sum += out[i];
    return new Background(width, height, out, sum / n);
  }

  /** Weicht das Pixel (x, y) vom Hintergrund ab? gain gleicht Lampenflackern aus. */
  isForeground(img: Prepared, x: number, y: number, gain: number, threshold = 22): boolean {
    const i = y * this.width + x;
    return Math.abs(img.gray[i] * gain - this.gray[i]) > threshold;
  }

  gainFor(img: Prepared): number {
    return this.meanLum / (img.meanLum || 1);
  }

  /** Anteil Vordergrund in einer Ellipse um (cx, cy) mit Halbachsen hw, hh. */
  foregroundFraction(img: Prepared, cx: number, cy: number, hw: number, hh: number): number {
    const gain = this.gainFor(img);
    let n = 0;
    let fg = 0;
    const x0 = Math.max(0, Math.floor(cx - hw));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + hw));
    const y0 = Math.max(0, Math.floor(cy - hh));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + hh));
    const step = Math.max(1, Math.floor(Math.min(hw, hh) / 6));
    for (let y = y0; y <= y1; y += step) {
      for (let x = x0; x <= x1; x += step) {
        const nx = (x - cx) / hw;
        const ny = (y - cy) / hh;
        if (nx * nx + ny * ny > 1) continue;
        n++;
        if (this.isForeground(img, x, y, gain)) fg++;
      }
    }
    return n ? fg / n : 0;
  }
}
