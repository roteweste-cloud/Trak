// Ausschnitte in voller Auflösung, immer in den Koordinaten des Referenzbilds und ohne Flackern.

import { gainAt } from './background.ts';
import type { Look } from './session.ts';

/** Drei Farbebenen eines Ausschnitts */
export interface Patch {
  w: number;
  h: number;
  y: Float32Array;
  b: Float32Array;
  r: Float32Array;
}

export const newPatch = (w: number, h: number): Patch => ({
  w,
  h,
  y: new Float32Array(w * h),
  b: new Float32Array(w * h),
  r: new Float32Array(w * h),
});

/** Liest den Ausschnitt mit linker oberer Ecke (x0, y0). Außerhalb des Bildes steht NaN in `y`. */
export function readPatch(l: Look, x0: number, y0: number, out: Patch): void {
  const { frame: f, shift: s, gain } = l;
  const { w, h, hw, hh } = f;
  for (let j = 0, o = 0; j < out.h; j++) {
    const Y = y0 + j + 0.5;
    let k = 1 / gainAt(gain, Y / 2);
    for (let i = 0; i < out.w; i++, o++) {
      const X = x0 + i + 0.5;
      let u = X;
      let v = Y;
      if (s) {
        u = s.a * X - s.b * Y + s.tx;
        v = s.b * X + s.a * Y + s.ty;
        k = 1 / gainAt(gain, v / 2);
      }
      if (u < 0 || v < 0 || u > w || v > h) {
        out.y[o] = NaN;
        out.b[o] = out.r[o] = 0;
        continue;
      }
      const fu = Math.max(0, Math.min(w - 1.001, u - 0.5));
      const fv = Math.max(0, Math.min(h - 1.001, v - 0.5));
      const iu = fu | 0;
      const iv = fv | 0;
      const au = fu - iu;
      const av = fv - iv;
      const p = iv * w + iu;
      const im = f.y;
      out.y[o] =
        k * ((1 - av) * ((1 - au) * im[p]! + au * im[p + 1]!) + av * ((1 - au) * im[p + w]! + au * im[p + w + 1]!));
      const cu = Math.max(0, Math.min(hw - 1.001, u / 2 - 0.5));
      const cv = Math.max(0, Math.min(hh - 1.001, v / 2 - 0.5));
      const ju = cu | 0;
      const jv = cv | 0;
      const bu = cu - ju;
      const bv = cv - jv;
      const q = jv * hw + ju;
      const c0 = (1 - bu) * (1 - bv);
      const c1 = bu * (1 - bv);
      const c2 = (1 - bu) * bv;
      const c3 = bu * bv;
      out.b[o] = k * (c0 * f.cb[q]! + c1 * f.cb[q + 1]! + c2 * f.cb[q + hw]! + c3 * f.cb[q + hw + 1]! - 128);
      out.r[o] = k * (c0 * f.cr[q]! + c1 * f.cr[q + 1]! + c2 * f.cr[q + hw]! + c3 * f.cr[q + hw + 1]! - 128);
    }
  }
}

const TILE = 16;
const SAMPLES = 13;

/**
 * Hintergrund in voller Auflösung, Kachel für Kachel erst bei Bedarf. Es zählen nur Bilder, in denen das
 * Objekt gerade woanders ist: So verschwindet es auch dann, wenn es lange an einer Stelle ruhte.
 */
export class LocalBackground {
  private tiles = new Map<number, Patch>();
  private readonly looks: readonly Look[];
  /** Ist das Objekt in Bild i weit genug von (x, y) weg? */
  private readonly clear: (i: number, x: number, y: number, r: number) => boolean;
  private readonly tmp: Patch[] = [];

  constructor(looks: readonly Look[], clear: (i: number, x: number, y: number, r: number) => boolean) {
    this.looks = looks;
    this.clear = clear;
  }

  private tile(tx: number, ty: number): Patch {
    const key = (ty + 64) * 4096 + tx + 64;
    const old = this.tiles.get(key);
    if (old) return old;
    const x0 = tx * TILE;
    const y0 = ty * TILE;
    const free: number[] = [];
    for (let i = 0; i < this.looks.length; i++)
      if (this.clear(i, x0 + TILE / 2, y0 + TILE / 2, TILE * 0.71)) free.push(i);
    const from = free.length >= 3 ? free : this.looks.map((_, i) => i);
    const n = Math.min(SAMPLES, from.length);
    while (this.tmp.length < n) this.tmp.push(newPatch(TILE, TILE));
    for (let k = 0; k < n; k++) readPatch(this.looks[from[Math.floor(((k + 0.5) * from.length) / n)]!]!, x0, y0, this.tmp[k]!);
    const out = newPatch(TILE, TILE);
    const buf = new Float32Array(n);
    for (const plane of ['y', 'b', 'r'] as const)
      for (let o = 0; o < TILE * TILE; o++) {
        let m = 0;
        for (let k = 0; k < n; k++) {
          const p = this.tmp[k]!;
          if (Number.isNaN(p.y[o]!)) continue;
          const v = p[plane][o]!;
          let q = m++;
          while (q > 0 && buf[q - 1]! > v) {
            buf[q] = buf[q - 1]!;
            q--;
          }
          buf[q] = v;
        }
        out[plane][o] = m ? (m & 1 ? buf[m >> 1]! : (buf[(m >> 1) - 1]! + buf[m >> 1]!) / 2) : NaN;
      }
    this.tiles.set(key, out);
    return out;
  }

  read(x0: number, y0: number, out: Patch): void {
    for (let ty = Math.floor(y0 / TILE); ty * TILE < y0 + out.h; ty++)
      for (let tx = Math.floor(x0 / TILE); tx * TILE < x0 + out.w; tx++) {
        const t = this.tile(tx, ty);
        const ax = tx * TILE - x0;
        const ay = ty * TILE - y0;
        const i0 = Math.max(0, -ax);
        const i1 = Math.min(TILE, out.w - ax);
        for (let j = Math.max(0, -ay); j < Math.min(TILE, out.h - ay); j++) {
          const p = j * TILE;
          const q = (ay + j) * out.w + ax;
          for (let i = i0; i < i1; i++) {
            out.y[q + i] = t.y[p + i]!;
            out.b[q + i] = t.b[p + i]!;
            out.r[q + i] = t.r[p + i]!;
          }
        }
      }
  }
}
