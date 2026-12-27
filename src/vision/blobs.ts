// Bewegte Flecken: Stellen, die deutlich vom Hintergrund abweichen (halbe Auflösung).

import type { Background, Planes } from './background.ts';

/** Große bewegte Fläche, meist eine Person */
export interface Host {
  x: number;
  y: number;
  box: [number, number, number, number];
}

export interface Blob {
  /** Schwerpunkt und Größe im vollen Analysebild */
  x: number;
  y: number;
  /** Fläche in Bildpunkten des vollen Analysebilds */
  area: number;
  /** Umrissrechteck: links, oben, rechts, unten */
  box: [number, number, number, number];
  /** Streuung entlang und quer zur längsten Richtung */
  major: number;
  minor: number;
  /** mittlere Farbe */
  cy: number;
  cb: number;
  cr: number;
  /** mittlere Abweichung vom Hintergrund in Vielfachen des Rauschens */
  strength: number;
  /** berührt den Bildrand */
  edge: boolean;
  /** einfarbiges Stück innerhalb einer großen bewegten Fläche (etwa vor einer Person) */
  inside: boolean;
  /** die große Fläche, in der es liegt */
  host: Host | null;
}

const HIGH = 6;
const LOW = 3;

const label2 = (l: Uint8Array, o: number): void => {
  l[o] = 2;
};

export class BlobFinder {
  private readonly bg: Background;
  private readonly inv: Float32Array;
  private readonly score: Float32Array;
  private readonly soft: Float32Array;
  private readonly label: Uint8Array;
  private readonly stack: Int32Array;
  private readonly depth: Uint8Array;

  constructor(bg: Background) {
    this.bg = bg;
    const { w, h, y, noise } = bg;
    const n = w * h;
    this.inv = new Float32Array(n);
    this.score = new Float32Array(n);
    this.soft = new Float32Array(n);
    this.label = new Uint8Array(n);
    this.stack = new Int32Array(n);
    this.depth = new Uint8Array(n);
    // Übliche Schwankung: Rauschen, dazu Kanten, die bei kleinsten Verschiebungen aufblitzen
    let sum = 0;
    for (let o = 0; o < n; o += 7) sum += noise[o]!;
    const floor = Math.max(1.5, (sum / Math.ceil(n / 7)) * 0.9);
    for (let j = 0, o = 0; j < h; j++)
      for (let i = 0; i < w; i++, o++) {
        const l = i > 0 ? y[o - 1]! : y[o]!;
        const r = i < w - 1 ? y[o + 1]! : y[o]!;
        const u = j > 0 ? y[o - w]! : y[o]!;
        const d = j < h - 1 ? y[o + w]! : y[o]!;
        const edge = 0.12 * (Math.abs(r - l) + Math.abs(d - u));
        // Schwankungen durch das Objekt selbst nicht voll anrechnen
        const own = Math.min(noise[o]!, 3 * floor);
        this.inv[o] = 1 / Math.sqrt(floor * floor + 0.5 * own * own + edge * edge);
      }
  }

  find(p: Planes, max = 26): Blob[] {
    const { bg, inv, score, soft, label, stack } = this;
    const { w, h } = bg;
    const n = w * h;
    const ic = 1 / (1.5 * bg.noiseC);
    for (let o = 0; o < n; o++) {
      if (p.seen && !p.seen[o]) {
        score[o] = 0;
        continue;
      }
      const a = (p.y[o]! - bg.y[o]!) * inv[o]!;
      const b = (p.cb[o]! - bg.cb[o]!) * ic;
      const c = (p.cr[o]! - bg.cr[o]!) * ic;
      const s = Math.sqrt(a * a + b * b + c * c);
      score[o] = s > 24 ? 24 : s;
    }
    // Glätten mit 1-2-1 in beiden Richtungen
    for (let j = 0, o = 0; j < h; j++)
      for (let i = 0; i < w; i++, o++)
        soft[o] = (score[i ? o - 1 : o]! + 2 * score[o]! + score[i < w - 1 ? o + 1 : o]!) / 4;
    for (let j = 0, o = 0; j < h; j++)
      for (let i = 0; i < w; i++, o++)
        score[o] = (soft[j ? o - w : o]! + 2 * soft[o]! + soft[j < h - 1 ? o + w : o]!) / 4;

    label.fill(0);
    const out: Blob[] = [];
    for (let s = 0; s < n; s++) {
      if (label[s] || score[s]! < HIGH) continue;
      // Zusammenhängende Fläche einsammeln; die Liste bleibt in `stack` stehen
      let count = 0;
      stack[count++] = s;
      label[s] = 1;
      for (let k = 0; k < count; k++) {
        const o = stack[k]!;
        const i = o % w;
        const add = (q: number): void => {
          if (label[q] || score[q]! < LOW) return;
          label[q] = 1;
          stack[count++] = q;
        };
        if (i > 0) add(o - 1);
        if (i < w - 1) add(o + 1);
        if (o >= w) add(o - w);
        if (o < n - w) add(o + w);
      }
      if (count < 3) continue;
      const whole = this.measure(p, count);
      const kept = this.dropThinParts(count);
      if (kept < count && kept >= 3) {
        const core = this.measure(p, kept);
        core.edge = whole.edge && core.edge;
        out.push(core);
      } else out.push(whole);
      if (count > n * 0.012) this.splitByColor(p, count, { x: (whole.box[0] + whole.box[2]) / 2, y: whole.box[1], box: whole.box }, out);
    }
    const rank = (b: Blob): number => (b.inside ? 0.5 : 1) * b.strength * Math.sqrt(Math.min(b.area, 400));
    return out.sort((a, b) => rank(b) - rank(a)).slice(0, max);
  }

  /** Kennwerte der ersten `count` Bildpunkte in `stack` */
  private measure(p: Planes, count: number): Blob {
    const { score, stack } = this;
    const { w, h } = this.bg;
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let xx = 0;
    let yy = 0;
    let xy = 0;
    let cy = 0;
    let cb = 0;
    let cr = 0;
    let sum = 0;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    for (let k = 0; k < count; k++) {
      const o = stack[k]!;
      const j = (o / w) | 0;
      const i = o - j * w;
      const v = score[o]!;
      const g = Math.min(v, 12) - LOW + 0.5;
      sw += g;
      sx += g * i;
      sy += g * j;
      xx += g * i * i;
      yy += g * j * j;
      xy += g * i * j;
      cy += g * p.y[o]!;
      cb += g * p.cb[o]!;
      cr += g * p.cr[o]!;
      sum += v;
      if (i < x0) x0 = i;
      if (i > x1) x1 = i;
      if (j < y0) y0 = j;
      if (j > y1) y1 = j;
    }
    const mx = sx / sw;
    const my = sy / sw;
    const a = xx / sw - mx * mx;
    const c = yy / sw - my * my;
    const b = xy / sw - mx * my;
    const r = Math.sqrt(((a - c) / 2) ** 2 + b * b);
    return {
      x: 2 * mx + 1,
      y: 2 * my + 1,
      area: 4 * count,
      box: [2 * x0, 2 * y0, 2 * x1 + 2, 2 * y1 + 2],
      major: 2 * Math.sqrt(Math.max(0, (a + c) / 2 + r)),
      minor: 2 * Math.sqrt(Math.max(0, (a + c) / 2 - r)),
      cy: cy / sw,
      cb: cb / sw,
      cr: cr / sw,
      strength: sum / count,
      edge: x0 <= 1 || y0 <= 1 || x1 >= w - 2 || y1 >= h - 2,
      inside: false,
      host: null,
    };
  }

  /**
   * Läuft jemand hinter dem Versuch vorbei, verschmilzt das Objekt mit der Person zu einer Fläche. Deshalb
   * werden große Flächen zusätzlich in einfarbige, kompakte Stücke zerlegt.
   */
  private splitByColor(p: Planes, count: number, host: Host, out: Blob[]): void {
    const { stack } = this;
    const { w, h } = this.bg;
    const n = w * h;
    const all = stack.slice(0, count);
    for (let k = 0; k < count; k++) label2(this.label, all[k]!);
    const parts: Blob[] = [];
    for (let a = 0; a < count; a++) {
      const s = all[a]!;
      if (this.label[s] !== 2) continue;
      let m = 0;
      let my = p.y[s]!;
      let mb = p.cb[s]!;
      let mr = p.cr[s]!;
      stack[m++] = s;
      this.label[s] = 3;
      for (let k = 0; k < m; k++) {
        const o = stack[k]!;
        const i = o % w;
        const f = 1 / Math.min(k + 1, 60);
        my += (p.y[o]! - my) * f;
        mb += (p.cb[o]! - mb) * f;
        mr += (p.cr[o]! - mr) * f;
        const add = (q: number): void => {
          if (this.label[q] !== 2) return;
          const d = ((p.y[q]! - my) / 26) ** 2 + ((p.cb[q]! - mb) / 11) ** 2 + ((p.cr[q]! - mr) / 11) ** 2;
          if (d > 1) return;
          this.label[q] = 3;
          stack[m++] = q;
        };
        if (i > 0) add(o - 1);
        if (i < w - 1) add(o + 1);
        if (o >= w) add(o - w);
        if (o < n - w) add(o + w);
      }
      if (m < 5 || m > n * 0.02) continue;
      const b = this.measure(p, m);
      const fill = b.area / ((b.box[2] - b.box[0]) * (b.box[3] - b.box[1]));
      if (fill < 0.45 || b.major > 5 * Math.max(1, b.minor)) continue;
      b.inside = true;
      b.host = host;
      parts.push(b);
    }
    parts.sort((x, y) => y.area - x.area);
    out.push(...parts.slice(0, 12));
  }

  /**
   * Schneidet dünne Anhängsel ab (Pendelfaden, Arm an der Hand): Behalten wird, was nah an der dicksten Stelle
   * liegt. Die behaltenen Bildpunkte stehen danach vorn in `stack`; Ergebnis ist ihre Anzahl.
   */
  private dropThinParts(count: number): number {
    const { stack, depth } = this;
    const { w } = this.bg;
    const n = depth.length;
    if (count < 12) return count;
    // Abstand zum Rand durch schichtweises Abtragen
    for (let k = 0; k < count; k++) depth[stack[k]!] = 255;
    let deepest = 0;
    let left = count;
    for (let d = 1; left > 0 && d < 100; d++) {
      let any = 0;
      for (let k = 0; k < count; k++) {
        const o = stack[k]!;
        if (depth[o] !== 255) continue;
        const i = o % w;
        const open = (q: number, inside: boolean): boolean => inside && depth[q]! < d;
        if (open(o - 1, i > 0) || open(o + 1, i < w - 1) || open(o - w, o >= w) || open(o + w, o < n - w)) {
          depth[o] = d;
          any++;
        }
      }
      if (!any) break;
      deepest = d;
      left -= any;
    }
    const need = Math.ceil(deepest * 0.6);
    let kept = count;
    if (deepest >= 2) {
      // Kern um höchstens so viele Schichten wieder wachsen lassen, wie abgetragen wurden
      for (let k = 0; k < count; k++) {
        const o = stack[k]!;
        depth[o] = depth[o]! >= need ? 201 : 1;
      }
      for (let r = 1; r < need + 1; r++)
        for (let k = 0; k < count; k++) {
          const o = stack[k]!;
          if (depth[o] !== 1) continue;
          const i = o % w;
          const v = 200 + r;
          if (
            (i > 0 && depth[o - 1] === v) ||
            (i < w - 1 && depth[o + 1] === v) ||
            (o >= w && depth[o - w] === v) ||
            (o < n - w && depth[o + w] === v)
          )
            depth[o] = v + 1;
        }
      kept = 0;
      for (let k = 0; k < count; k++) {
        const o = stack[k]!;
        if (depth[o]! > 200) {
          stack[k] = stack[kept]!;
          stack[kept++] = o;
        }
      }
    }
    for (let k = 0; k < count; k++) depth[stack[k]!] = 0;
    return kept;
  }
}
