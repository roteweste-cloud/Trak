// Gelerntes Aussehen eines Objekts und der Vergleich damit.

import { quantile } from '../core/math.ts';
import { newPatch, readPatch, type LocalBackground, type Patch } from './patches.ts';
import type { Look } from './session.ts';

/** Farbe je Bildpunkt, bezogen auf die Mitte des Objekts; `a` = Deckkraft 0…1, Farben schon damit malgenommen */
export interface Template extends Patch {
  a: Float32Array;
}

export interface Match {
  x: number;
  y: number;
  /** 1 = passt genau, 0 = passt so gut wie der Hintergrund, −1 = es ist der Hintergrund */
  q: number;
  /** sichtbarer Anteil des Objekts */
  seen: number;
}

/** Gewicht der Farbe gegenüber der Helligkeit */
const CHROMA = 2.2;

/**
 * Lernt das Aussehen aus mehreren Bildern, in denen die Lage bekannt ist.
 * Ergebnis null, wenn sich das Objekt nirgends vom Hintergrund abhebt.
 */
export function learn(
  looks: readonly Look[],
  bg: LocalBackground,
  at: readonly { i: number; x: number; y: number }[],
  rx: number,
  ry: number,
  noise: number,
  shape: Template | null = null,
): { template: Template; dx: number; dy: number } | null {
  const w = 2 * Math.ceil(rx) + 1;
  const h = 2 * Math.ceil(ry) + 1;
  const n = w * h;
  const shots: { im: Patch; back: Patch; diff: Float32Array }[] = [];
  const back = newPatch(w + 1, h + 1);
  for (const p of at) {
    const im = newPatch(w, h);
    const x0 = p.x - w / 2;
    const y0 = p.y - h / 2;
    readPatch(looks[p.i]!, x0, y0, im);
    const ix = Math.floor(x0);
    const iy = Math.floor(y0);
    bg.read(ix, iy, back);
    const backShift = newPatch(w, h);
    shiftPatch(back, x0 - ix, y0 - iy, backShift);
    const diff = new Float32Array(n);
    for (let o = 0; o < n; o++) {
      const d =
        (im.y[o]! - backShift.y[o]!) ** 2 + CHROMA * ((im.b[o]! - backShift.b[o]!) ** 2 + (im.r[o]! - backShift.r[o]!) ** 2);
      diff[o] = Number.isNaN(d) ? -1 : Math.sqrt(d);
    }
    shots.push({ im, back: backShift, diff });
  }
  const t: Template = { ...newPatch(w, h), a: new Float32Array(n) };
  const d = new Float32Array(n);
  for (let o = 0; o < n; o++) {
    const seen = shots.map((s) => s.diff[o]!).filter((x) => x >= 0);
    // Über wechselndem Hintergrund genügt es, wenn es sich in vielen Bildern abhebt
    d[o] = seen.length ? quantile(seen, 0.6) : 0;
  }
  removeShadow(shots, d, w, h, noise);
  // Glätten und Deckkraft bestimmen
  const top = quantile(d, 0.97);
  if (top < 3 * noise) return null;
  const lo = Math.max(2 * noise, 0.12 * top);
  const hi = Math.max(3.5 * noise, 0.3 * top);
  const mask = new Uint8Array(n);
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o++) {
      let s = 0;
      let c = 0;
      for (let q = -1; q <= 1; q++)
        for (let p = -1; p <= 1; p++) {
          if (i + p < 0 || i + p >= w || j + q < 0 || j + q >= h) continue;
          const g = (2 - Math.abs(p)) * (2 - Math.abs(q));
          s += g * d[o + q * w + p]!;
          c += g;
        }
      t.a[o] = Math.max(0, Math.min(1, (s / c - lo) / (hi - lo)));
      if (t.a[o]! > 0.25) mask[o] = 1;
    }
  if (shape) limitTo(mask, w, h, shape, 2);
  keepMainPart(mask, w, h);
  let sa = 0;
  let sx = 0;
  let sy = 0;
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o++) {
      if (!mask[o]) t.a[o] = 0;
      sa += t.a[o]!;
      sx += t.a[o]! * (i + 0.5 - w / 2);
      sy += t.a[o]! * (j + 0.5 - h / 2);
    }
  if (sa < 4) return null;
  solveEdge(t, mask, shots);
  return { template: t, dx: sx / sa, dy: sy / sa };
}

/**
 * Am Rand mischt sich das Objekt mit dem Hintergrund. Damit die Vorlage vor jedem Hintergrund passt, bekommt
 * der Rand die Farbe des Inneren und dazu die Deckkraft, die das gefilmte Gemisch am besten erklärt.
 */
function solveEdge(t: Template, mask: Uint8Array, shots: { im: Patch; back: Patch; diff: Float32Array }[]): void {
  const { w, h } = t;
  const n = w * h;
  // Tiefe unter dem Rand: 1 = Randpunkt
  const depth = new Uint8Array(n);
  let deepest = 0;
  for (let o = 0; o < n; o++) depth[o] = mask[o] ? 255 : 0;
  for (let d = 1; d < 120; d++) {
    let any = false;
    for (let j = 0, o = 0; j < h; j++)
      for (let i = 0; i < w; i++, o++) {
        if (depth[o] !== 255) continue;
        const out = (q: number, ok: boolean): boolean => !ok || depth[q]! < d;
        if (out(o - 1, i > 0) || out(o + 1, i < w - 1) || out(o - w, j > 0) || out(o + w, j < h - 1)) {
          depth[o] = d;
          any = true;
        }
      }
    if (!any) break;
    deepest = d;
  }
  const inner = Math.min(3, deepest);
  const mid = (o: number, k: 'y' | 'b' | 'r'): number => {
    const list = shots.flatMap((s) => (Number.isNaN(s.im.y[o]!) ? [] : [s.im[k][o]!]));
    return list.length ? quantile(list, 0.5) : 0;
  };
  const col = newPatch(w, h);
  for (let o = 0; o < n; o++)
    if (depth[o]! >= inner) for (const k of ['y', 'b', 'r'] as const) col[k][o] = mid(o, k);
  // Farbe des Inneren nach außen weitergeben, einen Ring über die Maske hinaus
  for (let o = 0; o < n; o++) if (!mask[o]) depth[o] = 0;
  const known = new Uint8Array(n);
  for (let o = 0; o < n; o++) known[o] = depth[o]! >= inner ? 1 : 0;
  for (let ring = 1; ring <= inner + 1; ring++) {
    const next: number[] = [];
    for (let j = 0, o = 0; j < h; j++)
      for (let i = 0; i < w; i++, o++) {
        if (known[o]) continue;
        let c = 0;
        let y = 0;
        let b = 0;
        let r = 0;
        for (let q = -1; q <= 1; q++)
          for (let p = -1; p <= 1; p++) {
            if (i + p < 0 || i + p >= w || j + q < 0 || j + q >= h) continue;
            const m = o + q * w + p;
            if (known[m] !== ring) continue;
            c++;
            y += col.y[m]!;
            b += col.b[m]!;
            r += col.r[m]!;
          }
        if (!c) continue;
        col.y[o] = y / c;
        col.b[o] = b / c;
        col.r[o] = r / c;
        next.push(o);
      }
    for (const o of next) known[o] = ring + 1;
  }
  for (let o = 0; o < n; o++) {
    let a = 0;
    if (depth[o]! >= inner) a = 1;
    else if (known[o]) {
      // Kleinste Quadrate über alle Bilder: Bild − Hintergrund = a · (Farbe − Hintergrund)
      let num = 0;
      let den = 0;
      for (const s of shots) {
        if (s.diff[o]! < 0) continue;
        const cy = col.y[o]! - s.back.y[o]!;
        const cb = col.b[o]! - s.back.b[o]!;
        const cr = col.r[o]! - s.back.r[o]!;
        num += cy * (s.im.y[o]! - s.back.y[o]!) + CHROMA * (cb * (s.im.b[o]! - s.back.b[o]!) + cr * (s.im.r[o]! - s.back.r[o]!));
        den += cy * cy + CHROMA * (cb * cb + cr * cr);
      }
      a = den > 0 ? Math.max(0, Math.min(1, num / den)) : 0;
      // Randpunkte mit ganz anderer Farbe (zweifarbiges Objekt) decken trotzdem
      if (depth[o]! >= 2 && a < 0.6) {
        a = 1;
        for (const k of ['y', 'b', 'r'] as const) col[k][o] = mid(o, k);
      }
      if (!mask[o] && a < 0.1) a = 0;
    }
    t.a[o] = a;
    t.y[o] = a * col.y[o]!;
    t.b[o] = a * col.b[o]!;
    t.r[o] = a * col.r[o]!;
  }
}

/**
 * Schatten sind durchsichtig: Ändert sich der Hintergrund, ändern sie sich mit. Das Objekt selbst nicht.
 * Wo das über mehrere Bilder erkennbar ist, zählt die Stelle nicht zum Objekt.
 */
function removeShadow(shots: { im: Patch; back: Patch; diff: Float32Array }[], d: Float32Array, w: number, h: number, noise: number): void {
  if (shots.length < 5) return;
  const cov = new Float32Array(w * h);
  const vari = new Float32Array(w * h);
  for (let o = 0; o < w * h; o++) {
    const use = shots.filter((s) => s.diff[o]! >= 0);
    if (use.length < 5) continue;
    let mi = 0;
    let mb = 0;
    for (const s of use) {
      mi += s.im.y[o]! / use.length;
      mb += s.back.y[o]! / use.length;
    }
    for (const s of use) {
      cov[o]! += ((s.im.y[o]! - mi) * (s.back.y[o]! - mb)) / use.length;
      vari[o]! += (s.back.y[o]! - mb) ** 2 / use.length;
    }
  }
  // Je Stelle: 0 = nicht entscheidbar, 1 = undurchsichtig, 2 = durchsichtig
  const kind = new Uint8Array(w * h);
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o++) {
      let c = 0;
      let v = 0;
      let n = 0;
      for (let q = Math.max(0, j - 1); q <= Math.min(h - 1, j + 1); q++)
        for (let p = Math.max(0, i - 1); p <= Math.min(w - 1, i + 1); p++) {
          c += cov[q * w + p]!;
          v += vari[q * w + p]!;
          n++;
        }
      if (d[o]! < 2 * noise || v / n < (4 * noise) ** 2) continue; // Hintergrund überall ähnlich
      kind[o] = c / v < 0.4 ? 1 : 2;
    }
  // Der Rand des Objekts ist immer halb durchsichtig und bleibt deshalb stehen.
  let gone = 0;
  let solid = 0;
  const drop: number[] = [];
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o++) {
      if (kind[o] === 1) solid++;
      if (kind[o] !== 2) continue;
      let near = false;
      for (let q = Math.max(0, j - 2); q <= Math.min(h - 1, j + 2) && !near; q++)
        for (let p = Math.max(0, i - 2); p <= Math.min(w - 1, i + 2); p++) if (kind[q * w + p] === 1) near = true;
      if (!near) {
        gone++;
        drop.push(o);
      }
    }
  if (solid >= 12 && gone > 0.35 * solid) for (const o of drop) d[o] = 0;
}

/** Löscht alles, was mehr als `grow` Bildpunkte außerhalb der bekannten Form liegt. */
function limitTo(mask: Uint8Array, w: number, h: number, shape: Template, grow: number): void {
  const ox = (shape.w - w) / 2;
  const oy = (shape.h - h) / 2;
  for (let j = 0, o = 0; j < h; j++)
    for (let i = 0; i < w; i++, o++) {
      if (!mask[o]) continue;
      let near = false;
      for (let q = -grow; q <= grow && !near; q++)
        for (let p = -grow; p <= grow; p++) {
          const x = Math.round(i + ox) + p;
          const y = Math.round(j + oy) + q;
          if (x >= 0 && y >= 0 && x < shape.w && y < shape.h && shape.a[y * shape.w + x]! > 0.3) {
            near = true;
            break;
          }
        }
      if (!near) mask[o] = 0;
    }
}

/** Behält die zusammenhängende Fläche mit den meisten Punkten nahe der Mitte. */
function keepMainPart(mask: Uint8Array, w: number, h: number): void {
  let best: number[] = [];
  let bestScore = 0;
  for (let s = 0; s < mask.length; s++) {
    if (mask[s] !== 1) continue;
    const part = [s];
    mask[s] = 2;
    let score = 0;
    for (let k = 0; k < part.length; k++) {
      const o = part[k]!;
      const i = o % w;
      const j = (o / w) | 0;
      score += Math.exp(-3 * (((i + 0.5 - w / 2) / w) ** 2 + ((j + 0.5 - h / 2) / h) ** 2) * 4);
      for (const [q, ok] of [[o - 1, i > 0], [o + 1, i < w - 1], [o - w, j > 0], [o + w, j < h - 1]] as const)
        if (ok && mask[q] === 1) {
          mask[q] = 2;
          part.push(q);
        }
    }
    if (score > bestScore) {
      bestScore = score;
      best = part;
    }
  }
  mask.fill(0);
  for (const o of best) mask[o] = 1;
}

function shiftPatch(s: Patch, ax: number, ay: number, out: Patch): void {
  for (const k of ['y', 'b', 'r'] as const)
    for (let j = 0, o = 0; j < out.h; j++)
      for (let i = 0; i < out.w; i++, o++) {
        const p = j * s.w + i;
        out[k][o] =
          (1 - ay) * ((1 - ax) * s[k][p]! + ax * s[k][p + 1]!) + ay * ((1 - ax) * s[k][p + s.w]! + ax * s[k][p + s.w + 1]!);
      }
}

/** Bewegungsunschärfe: Vorlage entlang (vx, vy) verwischen. Das Ergebnis ist entsprechend größer. */
export function smear(t: Template, vx: number, vy: number): Template {
  const len = Math.hypot(vx, vy);
  if (len < 1) return t;
  const px = Math.ceil(Math.abs(vx) / 2);
  const py = Math.ceil(Math.abs(vy) / 2);
  const w = t.w + 2 * px;
  const h = t.h + 2 * py;
  const out: Template = { ...newPatch(w, h), a: new Float32Array(w * h) };
  const steps = Math.max(2, Math.ceil(len / 1.2));
  for (let s = 0; s < steps; s++) {
    const u = (s + 0.5) / steps - 0.5;
    const ox = px + u * vx;
    const oy = py + u * vy;
    const ix = Math.floor(ox);
    const iy = Math.floor(oy);
    const ax = ox - ix;
    const ay = oy - iy;
    for (const [qx, qy, c] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]] as const) {
      const g = c / steps;
      if (g < 1e-6) continue;
      for (let j = 0; j < t.h; j++) {
        const Y = j + iy + qy;
        if (Y < 0 || Y >= h) continue;
        for (let i = 0, p = j * t.w; i < t.w; i++, p++) {
          const X = i + ix + qx;
          if (X < 0 || X >= w || t.a[p] === 0) continue;
          const q = Y * w + X;
          out.a[q]! += g * t.a[p]!;
          out.y[q]! += g * t.y[p]!;
          out.b[q]! += g * t.b[p]!;
          out.r[q]! += g * t.r[p]!;
        }
      }
    }
  }
  return out;
}

interface Ring {
  out: Int32Array;
  like: Int32Array;
}
const ringX = (p: number): number => (p & 1023) - 8;
const ringY = (p: number): number => (p >> 10) - 8;
const rings = new WeakMap<Template, Ring>();

/** Rund 24 Punkte im Abstand von etwa 3 Bildpunkten um das Objekt */
function ringOf(t: Template): Ring {
  const old = rings.get(t);
  if (old) return old;
  const { w, h, a } = t;
  const solid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && a[y * w + x]! > 0.5;
  const cx = w / 2;
  const cy = h / 2;
  const out: number[] = [];
  const like: number[] = [];
  for (let k = 0; k < 24; k++) {
    const dx = Math.cos((k * Math.PI) / 12);
    const dy = Math.sin((k * Math.PI) / 12);
    // Von außen nach innen bis zum Objekt gehen
    for (let r = Math.hypot(cx, cy); r > 0; r -= 0.5) {
      if (!solid(Math.floor(cx + r * dx), Math.floor(cy + r * dy))) continue;
      const x = Math.floor(cx + (r + 3.5) * dx);
      const y = Math.floor(cy + (r + 3.5) * dy);
      out.push(((y + 8) << 10) | (x + 8));
      const s = Math.max(0, r - 1.5);
      const q = Math.floor(cy + s * dy) * w + Math.floor(cx + s * dx);
      like.push(a[q]! > 0.5 ? q : Math.floor(cy + r * dy) * w + Math.floor(cx + r * dx));
      break;
    }
  }
  const ring = { out: Int32Array.from(out), like: Int32Array.from(like) };
  rings.set(t, ring);
  return ring;
}

/** Vergleicht ein Bild mit der Vorlage rund um eine vermutete Stelle. */
export class Matcher {
  private im = newPatch(1, 1);
  private bg = newPatch(1, 1);
  private x0 = 0;
  private y0 = 0;
  private t: Template | null = null;
  private pts = new Int32Array(0);
  private count = 0;
  /** Punkte knapp außerhalb des Objekts und die Vorlagenpunkte, deren Farbe dort nicht vorkommen sollte */
  private ring: Ring = { out: new Int32Array(0), like: new Int32Array(0) };
  private lastSeen = 0;
  /** Bildpunkte der Vorlage mit Deckkraft */
  private solid = 0;
  private readonly cap: number;

  private readonly faint: number;

  constructor(noise: number) {
    // Wo sich das Objekt kaum vom Hintergrund abhebt, darf Zufall nicht als Treffer zählen
    this.faint = 1.5 * noise * noise;
    this.cap = Math.max(18, 5 * noise) ** 2;
  }

  /** Bildausschnitt für eine Suche im Umkreis `r` laden */
  load(look: Look, back: LocalBackground, t: Template, x: number, y: number, r: number): void {
    const w = t.w + 2 * r + 2;
    const h = t.h + 2 * r + 2;
    if (this.im.w !== w || this.im.h !== h) {
      this.im = newPatch(w, h);
      this.bg = newPatch(w, h);
    }
    this.t = t;
    this.x0 = Math.floor(x - t.w / 2) - r;
    this.y0 = Math.floor(y - t.h / 2) - r;
    readPatch(look, this.x0, this.y0, this.im);
    back.read(this.x0, this.y0, this.bg);
    // Rund 260 Vergleichspunkte, damit auch große Objekte schnell gehen
    let n = 0;
    for (let o = 0; o < t.a.length; o++) if (t.a[o]! > 0.04) n++;
    this.solid = n;
    const skip = Math.max(1, Math.round(Math.sqrt(n / 260)));
    this.ring = ringOf(t);
    if (this.pts.length < n) this.pts = new Int32Array(n);
    this.count = 0;
    for (let j = 0; j < t.h; j += skip)
      for (let i = 0; i < t.w; i += skip) if (t.a[j * t.w + i]! > 0.04) this.pts[this.count++] = j * t.w + i;
  }

  /** Güte bei ganzzahliger Lage (i, j) im Suchfenster; `skip` > 1 vergleicht nur jeden wievielten Punkt */
  private score(i: number, j: number, skip: number): number {
    const { pts, count, cap } = this;
    const { y: iy, b: ib, r: ir, w: iw } = this.im;
    const { y: by, b: bb, r: br } = this.bg;
    const { y: ty, b: tb, r: tr, a: ta, w: tw } = this.t!;
    let eb = 0;
    let em = 0;
    let full = 0;
    let vis = 0;
    let all = 0;
    let n = 0;
    for (let k = 0; k < count; k += skip) {
      const p = pts[k]!;
      const tj = (p / tw) | 0;
      const o = (j + tj) * iw + i + p - tj * tw;
      const v = iy[o]!;
      const a = ta[p]!;
      all += a;
      if (v !== v) continue; // außerhalb des Bildes
      n++;
      const y0 = by[o]!;
      const b0 = bb[o]!;
      const r0 = br[o]!;
      const f = 1 - a;
      const my = ty[p]! + f * y0;
      const mb = tb[p]! + f * b0;
      const mr = tr[p]! + f * r0;
      const vb = ib[o]!;
      const vr = ir[o]!;
      let d1 = v - my;
      let d2 = vb - mb;
      let d3 = vr - mr;
      const eM = d1 * d1 + CHROMA * (d2 * d2 + d3 * d3);
      d1 = v - y0;
      d2 = vb - b0;
      d3 = vr - r0;
      const eB = d1 * d1 + CHROMA * (d2 * d2 + d3 * d3);
      d1 = my - y0;
      d2 = mb - b0;
      d3 = mr - r0;
      const c = d1 * d1 + CHROMA * (d2 * d2 + d3 * d3);
      const top = c > cap ? c : cap;
      eb += eB < top ? eB : top;
      em += eM < top ? eM : top;
      full += c;
      if (eM < 0.3 * c + 0.12 * cap) vis += a;
    }
    this.lastSeen = all > 0 ? vis / all : 0;
    if (n === 0) return -1;
    const q = (eb - em) / (full + n * this.faint);
    return q > 0.2 ? q - 0.45 * this.spill(i, j) : q;
  }

  /**
   * Anteil der Punkte rund um das Objekt, die genauso aussehen wie das Objekt selbst. Ist er hoch, liegt die
   * Stelle nur irgendwo in einer größeren gleichfarbigen Fläche (Hand, Pullover).
   */
  private spill(i: number, j: number): number {
    const { im, bg, ring } = this;
    const t = this.t!;
    let same = 0;
    let n = 0;
    for (let k = 0; k < ring.out.length; k++) {
      const p = ring.out[k]!;
      const x = i + ringX(p);
      const y = j + ringY(p);
      if (x < 0 || y < 0 || x >= im.w || y >= im.h) continue;
      const o = y * im.w + x;
      const v = im.y[o]!;
      if (v !== v) continue;
      const q = ring.like[k]!;
      const a = t.a[q]!;
      const ty = t.y[q]! / a;
      const tb = t.b[q]! / a;
      const tr = t.r[q]! / a;
      const toObject = (v - ty) ** 2 + CHROMA * ((im.b[o]! - tb) ** 2 + (im.r[o]! - tr) ** 2);
      const toBack = (v - bg.y[o]!) ** 2 + CHROMA * ((im.b[o]! - bg.b[o]!) ** 2 + (im.r[o]! - bg.r[o]!) ** 2);
      const apart = (ty - bg.y[o]!) ** 2 + CHROMA * ((tb - bg.b[o]!) ** 2 + (tr - bg.r[o]!) ** 2);
      n++;
      if (apart > this.cap && toObject < 0.15 * apart && toBack > 0.4 * apart) same++;
    }
    // Einzelne Punkte ähnlicher Farbe (Schatten, Rand) sind normal
    return n > 0 ? Math.max(0, same / n - 0.2) * 1.25 : 0;
  }

  /** Beste Stellen im Umkreis, höchstens `max`, voneinander getrennt */
  search(r: number, max: number, least: number): Match[] {
    const t = this.t!;
    const side = 2 * r + 2;
    const map = new Float32Array(side * side).fill(-9);
    const seen = new Float32Array(side * side);
    const fill = (i: number, j: number): void => {
      const o = j * side + i;
      if (map[o]! > -9) return;
      map[o] = this.score(i, j, 1);
      seen[o] = this.lastSeen;
    };
    if (r <= 3) for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) fill(i, j);
    else {
      // Grob in Zweierschritten mit wenigen Punkten, dann nur um die besten Stellen herum genau
      const n = side >> 1;
      const rough = new Float32Array(n * n);
      const skip = Math.max(1, Math.floor(this.count / 90));
      for (let j = 0, o = 0; j < n; j++) for (let i = 0; i < n; i++, o++) rough[o] = this.score(2 * i, 2 * j, skip);
      const tops: number[] = [];
      for (let j = 0, o = 0; j < n; j++)
        for (let i = 0; i < n; i++, o++) {
          const v = rough[o]!;
          if (v < least - 0.35) continue;
          if (i > 0 && rough[o - 1]! > v) continue;
          if (i < n - 1 && rough[o + 1]! >= v) continue;
          if (j > 0 && rough[o - n]! > v) continue;
          if (j < n - 1 && rough[o + n]! >= v) continue;
          tops.push(o);
        }
      tops.sort((a, b) => rough[b]! - rough[a]!);
      for (const o of tops.slice(0, max + 2)) {
        let ci = 2 * (o % n);
        let cj = 2 * ((o / n) | 0);
        for (let hop = 0; hop < 4; hop++) {
          let bi = ci;
          let bj = cj;
          for (let j = Math.max(0, cj - 1); j <= Math.min(side - 1, cj + 1); j++)
            for (let i = Math.max(0, ci - 1); i <= Math.min(side - 1, ci + 1); i++) {
              fill(i, j);
              if (map[j * side + i]! > map[bj * side + bi]!) {
                bi = i;
                bj = j;
              }
            }
          if (bi === ci && bj === cj) break;
          ci = bi;
          cj = bj;
        }
      }
    }
    const out: Match[] = [];
    for (let j = 0, o = 0; j < side; j++)
      for (let i = 0; i < side; i++, o++) {
        const v = map[o]!;
        if (v < least) continue;
        let peak = true;
        for (let b = -2; b <= 2 && peak; b++)
          for (let a = -2; a <= 2; a++) {
            const x = i + a;
            const y = j + b;
            if (x < 0 || y < 0 || x >= side || y >= side || (a === 0 && b === 0)) continue;
            const u = map[y * side + x]!;
            if (u > v || (u === v && (b < 0 || (b === 0 && a < 0)))) {
              peak = false;
              break;
            }
          }
        if (peak) out.push({ x: this.x0 + i + t.w / 2, y: this.y0 + j + t.h / 2, q: v, seen: seen[o]! });
      }
    out.sort((a, b) => b.q - a.q);
    return out.filter((m) => m.q > 0.5 * out[0]!.q).slice(0, max);
  }

  /** Lage auf Bruchteile eines Bildpunkts genau; geht vom Ergebnis von `search` aus. */
  refine(m: Match): Match {
    const { im, bg, cap } = this;
    const t = this.t!;
    let x = m.x - t.w / 2 - this.x0;
    let y = m.y - t.h / 2 - this.y0;
    const sx = x;
    const sy = y;
    const W = t.w;
    const H = t.h;
    const planes = [
      [t.y, bg.y, im.y, 1],
      [t.b, bg.b, im.b, CHROMA],
      [t.r, bg.r, im.r, CHROMA],
    ] as const;
    // Große Objekte: ein Schachbrett aus Bildpunkten genügt
    const step2 = this.solid > 1400 ? 3 : this.solid > 450 ? 2 : 1;
    let err = 0;
    let full = 0;
    let base = 0;
    let vis = 0;
    let all = 0;
    let n = 0;
    for (let it = 0; it < 8; it++) {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const ax = x - ix;
      const ay = y - iy;
      let xx = 1e-6;
      let yy = 1e-6;
      let xy = 0;
      let gx = 0;
      let gy = 0;
      err = full = base = vis = all = n = 0;
      const c0 = (1 - ax) * (1 - ay);
      const c1 = ax * (1 - ay);
      const c2 = (1 - ax) * ay;
      const c3 = ax * ay;
      for (let j = 0; j <= H; j++) {
        const Y = iy + j;
        if (Y < 0 || Y >= im.h) continue;
        for (let i = j % step2; i <= W; i += step2) {
          const X = ix + i;
          if (X < 0 || X >= im.w) continue;
          // Vorlage an der Stelle (i − ax, j − ay): vier Nachbarn
          const inI = i < W;
          const inJ = j < H;
          const p00 = inI && inJ ? j * W + i : -1;
          const p10 = i > 0 && inJ ? j * W + i - 1 : -1;
          const p01 = inI && j > 0 ? (j - 1) * W + i : -1;
          const p11 = i > 0 && j > 0 ? (j - 1) * W + i - 1 : -1;
          const a00 = p00 < 0 ? 0 : t.a[p00]!;
          const a10 = p10 < 0 ? 0 : t.a[p10]!;
          const a01 = p01 < 0 ? 0 : t.a[p01]!;
          const a11 = p11 < 0 ? 0 : t.a[p11]!;
          if (a00 + a10 + a01 + a11 < 0.02) continue;
          const o = Y * im.w + X;
          const iyv = im.y[o]!;
          if (iyv !== iyv) continue;
          const a = c0 * a00 + c1 * a10 + c2 * a01 + c3 * a11;
          const dax = (1 - ay) * (a10 - a00) + ay * (a11 - a01);
          const day = (1 - ax) * (a01 - a00) + ax * (a11 - a10);
          let eM = 0;
          let eB = 0;
          let cM = 0;
          let jx2 = 0;
          let jy2 = 0;
          let jxy = 0;
          let rx = 0;
          let ry = 0;
          for (let c = 0; c < 3; c++) {
            const plane = planes[c]!;
            const T = plane[0];
            const B = plane[1][o]!;
            const I = plane[2][o]!;
            const k = plane[3];
            const v00 = p00 < 0 ? 0 : T[p00]!;
            const v10 = p10 < 0 ? 0 : T[p10]!;
            const v01 = p01 < 0 ? 0 : T[p01]!;
            const v11 = p11 < 0 ? 0 : T[p11]!;
            const M = c0 * v00 + c1 * v10 + c2 * v01 + c3 * v11 + (1 - a) * B;
            const Jx = (1 - ay) * (v10 - v00) + ay * (v11 - v01) - dax * B;
            const Jy = (1 - ax) * (v01 - v00) + ax * (v11 - v10) - day * B;
            const e = I - M;
            eM += k * e * e;
            eB += k * (I - B) ** 2;
            cM += k * (M - B) ** 2;
            jx2 += k * Jx * Jx;
            jy2 += k * Jy * Jy;
            jxy += k * Jx * Jy;
            rx += k * Jx * e;
            ry += k * Jy * e;
          }
          const top = Math.max(cap, cM);
          const g = eM < top ? (1 - eM / top) ** 2 : 0;
          xx += g * jx2;
          yy += g * jy2;
          xy += g * jxy;
          gx += g * rx;
          gy += g * ry;
          err += Math.min(eM, top);
          base += Math.min(eB, top);
          full += cM;
          n++;
          all += a;
          if (eM < 0.3 * cM + 0.12 * cap) vis += a;
        }
      }
      const det = xx * yy - xy * xy + 1e-3 * (xx + yy) ** 2;
      const dx = (yy * gx - xy * gy) / det;
      const dy = (xx * gy - xy * gx) / det;
      const step = Math.hypot(dx, dy);
      const f = step > 0.7 ? 0.7 / step : 1;
      x += dx * f;
      y += dy * f;
      if (step < 0.015) break;
    }
    if (Math.hypot(x - sx, y - sy) > 2.5) return m; // davongelaufen
    const spill = 0.45 * this.spill(Math.round(x), Math.round(y));
    return {
      x: this.x0 + x + W / 2,
      y: this.y0 + y + H / 2,
      q: n > 0 ? (base - err) / (full + n * this.faint) - spill : -1,
      seen: all > 0 ? vis / all : 0,
    };
  }
}
