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

/** Vergleicht ein Bild mit der Vorlage rund um eine vermutete Stelle. */
export class Matcher {
  private im = newPatch(1, 1);
  private bg = newPatch(1, 1);
  private x0 = 0;
  private y0 = 0;
  private t: Template | null = null;
  private pts = new Int32Array(0);
  private count = 0;
  private readonly cap: number;

  constructor(noise: number) {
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
    // Höchstens rund 500 Vergleichspunkte, damit auch große Objekte schnell gehen
    let n = 0;
    for (let o = 0; o < t.a.length; o++) if (t.a[o]! > 0.04) n++;
    const skip = Math.max(1, Math.floor(Math.sqrt(n / 500)));
    if (this.pts.length < n) this.pts = new Int32Array(n);
    this.count = 0;
    for (let j = 0; j < t.h; j += skip)
      for (let i = 0; i < t.w; i += skip) if (t.a[j * t.w + i]! > 0.04) this.pts[this.count++] = j * t.w + i;
  }

  /** Güte bei ganzzahliger Lage (i, j) im Suchfenster */
  private score(i: number, j: number): { q: number; seen: number } {
    const { im, bg, pts, count, cap } = this;
    const t = this.t!;
    let eb = 0;
    let em = 0;
    let full = 0;
    let vis = 0;
    let all = 0;
    for (let k = 0; k < count; k++) {
      const p = pts[k]!;
      const tj = (p / t.w) | 0;
      const o = (j + tj) * im.w + i + p - tj * t.w;
      const v = im.y[o]!;
      const a = t.a[p]!;
      const wa = a;
      all += wa;
      if (v !== v) continue; // außerhalb des Bildes
      const by = bg.y[o]!;
      const bb = bg.b[o]!;
      const br = bg.r[o]!;
      const my = t.y[p]! + (1 - a) * by;
      const mb = t.b[p]! + (1 - a) * bb;
      const mr = t.r[p]! + (1 - a) * br;
      const eM = (v - my) ** 2 + CHROMA * ((im.b[o]! - mb) ** 2 + (im.r[o]! - mr) ** 2);
      const eB = (v - by) ** 2 + CHROMA * ((im.b[o]! - bb) ** 2 + (im.r[o]! - br) ** 2);
      const c = (my - by) ** 2 + CHROMA * ((mb - bb) ** 2 + (mr - br) ** 2);
      const top = c > cap ? c : cap;
      eb += eB < top ? eB : top;
      em += eM < top ? eM : top;
      full += c;
      if (eM < 0.3 * c + 0.12 * cap) vis += wa;
    }
    return { q: full > 0 ? (eb - em) / full : -1, seen: all > 0 ? vis / all : 0 };
  }

  /** Beste Stellen im Umkreis, höchstens `max`, voneinander getrennt */
  search(r: number, max: number, least: number): Match[] {
    const t = this.t!;
    const side = 2 * r + 2;
    const map = new Float32Array(side * side);
    const seen = new Float32Array(side * side);
    for (let j = 0, o = 0; j < side; j++)
      for (let i = 0; i < side; i++, o++) {
        const s = this.score(i, j);
        map[o] = s.q;
        seen[o] = s.seen;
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
    return out.sort((a, b) => b.q - a.q).slice(0, max);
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
    let err = 0;
    let full = 0;
    let base = 0;
    let vis = 0;
    let all = 0;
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
      err = full = base = vis = all = 0;
      const c0 = (1 - ax) * (1 - ay);
      const c1 = ax * (1 - ay);
      const c2 = (1 - ax) * ay;
      const c3 = ax * ay;
      for (let j = 0; j <= H; j++) {
        const Y = iy + j;
        if (Y < 0 || Y >= im.h) continue;
        for (let i = 0; i <= W; i++) {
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
            const T = c === 0 ? t.y : c === 1 ? t.b : t.r;
            const B = (c === 0 ? bg.y : c === 1 ? bg.b : bg.r)[o]!;
            const I = (c === 0 ? im.y : c === 1 ? im.b : im.r)[o]!;
            const k = c === 0 ? 1 : CHROMA;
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
      if (step < 0.01) break;
    }
    if (Math.hypot(x - sx, y - sy) > 2.5) return m; // davongelaufen
    return {
      x: this.x0 + x + W / 2,
      y: this.y0 + y + H / 2,
      q: full > 0 ? (base - err) / full : -1,
      seen: all > 0 ? vis / all : 0,
    };
  }
}
