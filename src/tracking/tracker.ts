import type { ObjectKind, Rect, TrackStatus } from '../core/types';
import type { Background } from './background';
import { DEFAULT_CONFIG, type TrackerConfig } from './config';
import type { ObjectColor } from './detect';
import { clamp, sampleGray, type Prepared } from './image';
import { Kalman1D } from './kalman';
import { ellipseWeights, halve, makeTpl, nccAt, parabolaOffset, type Tpl } from './ncc';

export interface TrackerInit {
  /** Rahmen des Objekts in Arbeits-Pixeln. */
  box: Rect;
  kind: ObjectKind;
  color: ObjectColor | null;
}

export interface StepResult {
  /** Mitte des Objekts in Arbeits-Pixeln (Pixelmitte = +0,5). */
  x: number;
  y: number;
  status: TrackStatus;
  confidence: number;
  ncc: number;
  dominance: number;
  /** true: Objekt verloren, der Lauf muss anhalten. */
  lost: boolean;
}

interface Candidate {
  x: number;
  y: number;
  ncc: number;
  adj: number;
}

function odd(v: number): number {
  const n = Math.max(7, Math.round(v));
  return n % 2 === 1 ? n : n + 1;
}

/**
 * Verfolgt ein Objekt von Bild zu Bild: Kalman-Vorhersage, Grobsuche (halbe Auflösung),
 * Feinsuche mit Subpixel, Bewertung nach Ähnlichkeit, Nähe zur Vorhersage, Farbe und
 * Hintergrund. Unsicherheit wird gemeldet, nie verschwiegen.
 */
export class Tracker {
  readonly size: number;
  private readonly cfg: TrackerConfig;
  private readonly kx = new Kalman1D();
  private readonly ky = new Kalman1D();
  private readonly anchor: Tpl;
  private adapt: Tpl;
  private levels: Tpl[] = [];
  private readonly maxLevel: number;
  private readonly tw: number;
  private readonly th: number;
  private readonly refLum: number;
  private readonly refColor: [number, number, number] | null;
  private readonly color: ObjectColor | null;
  private readonly bg: Background | null;
  private bgUsable = false;
  private steps = 0;
  private lastT: number;
  private missSec = 0;
  isLost = false;

  constructor(img: Prepared, init: TrackerInit, t0: number, bg: Background | null, cfg: TrackerConfig = DEFAULT_CONFIG) {
    this.cfg = cfg;
    this.color = init.color;
    this.bg = bg;
    this.lastT = t0;
    this.refLum = img.meanLum;
    const bw = init.box.width;
    const bh = init.box.height;
    this.size = Math.max(bw, bh);
    // Mitte in Pixelindex-Koordinaten
    const cx = init.box.x + bw / 2 - 0.5;
    const cy = init.box.y + bh / 2 - 0.5;
    this.tw = odd(bw * (1 + 2 * cfg.templateMargin));
    this.th = odd(bh * (1 + 2 * cfg.templateMargin));
    const gray = new Float32Array(this.tw * this.th);
    for (let y = 0; y < this.th; y++) {
      for (let x = 0; x < this.tw; x++) {
        gray[y * this.tw + x] = sampleGray(img, cx + x - (this.tw - 1) / 2, cy + y - (this.th - 1) / 2);
      }
    }
    if (bg && bg.width === img.width && bg.height === img.height) {
      const frac = bg.foregroundFraction(img, cx, cy, Math.max(2, bw / 2), Math.max(2, bh / 2));
      this.bgUsable = frac >= 0.4;
    }
    const weights = ellipseWeights(this.tw, this.th, init.kind === 'cart' ? 0.75 : 0.55);
    // Alles außerhalb des Objekts (Rand der Vorlage) zählt wenig: Hintergrund hinter dem Objekt
    // ändert sich, sobald es sich bewegt, und würde die Korrelation sonst drücken.
    for (let y = 0; y < this.th; y++) {
      for (let x = 0; x < this.tw; x++) {
        const dx = x - (this.tw - 1) / 2;
        const dy = y - (this.th - 1) / 2;
        const nx = dx / (bw / 2);
        const ny = dy / (bh / 2);
        const inside = init.kind === 'ball' ? nx * nx + ny * ny <= 1.15 : Math.abs(nx) <= 1.05 && Math.abs(ny) <= 1.05;
        if (inside) continue;
        let f = cfg.marginWeight;
        if (this.bgUsable && bg && !bg.isForeground(img, clamp(Math.round(cx + dx), 0, img.width - 1), clamp(Math.round(cy + dy), 0, img.height - 1), 1)) f *= 0.25;
        weights[y * this.tw + x] *= f;
      }
    }
    this.anchor = makeTpl(gray, this.tw, this.th, weights);
    this.adapt = makeTpl(gray.slice(), this.tw, this.th, weights);
    const minDim = Math.min(this.tw, this.th);
    this.maxLevel = minDim < 24 ? 0 : minDim < 48 ? 1 : 2;
    this.levels = this.buildLevels();

    this.refColor = this.centerColor(img, cx, cy, 1);

    this.kx.init(cx, 0.5, this.size * 40, this.size * 200);
    this.ky.init(cy, 0.5, this.size * 40, this.size * 200);

  }

  /** Mittlere Farbe in der Objektmitte, auf die Helligkeit des Starbildes umgerechnet. */
  private centerColor(img: Prepared, cx: number, cy: number, gain: number): [number, number, number] | null {
    const rx = Math.max(1, Math.floor(this.tw * 0.18));
    const ry = Math.max(1, Math.floor(this.th * 0.18));
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = Math.round(cy) - ry; y <= Math.round(cy) + ry; y++) {
      for (let x = Math.round(cx) - rx; x <= Math.round(cx) + rx; x++) {
        if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
        const o = (y * img.width + x) * 4;
        r += img.rgba[o]; g += img.rgba[o + 1]; b += img.rgba[o + 2];
        n++;
      }
    }
    if (!n) return null;
    return [(r / n) * gain, (g / n) * gain, (b / n) * gain];
  }

  /**
   * Suche in einer Pyramide: Grobsuche auf der gröbsten Stufe über den ganzen Suchbereich,
   * dann Verfeinern der besten Spitzen Stufe für Stufe bis zur vollen Auflösung mit Subpixel.
   */
  private search(img: Prepared, px: number, py: number, radius: number): Candidate[] {
    const { tw, th } = this;
    const hw = (tw - 1) / 2;
    const hh = (th - 1) / 2;
    const L = this.maxLevel;
    const unit = 1 << L;
    const rx0 = Math.max(0, Math.floor((px - radius - hw) / unit) * unit);
    const ry0 = Math.max(0, Math.floor((py - radius - hh) / unit) * unit);
    const rx1 = Math.min(img.width, Math.ceil(px + radius + hw) + 1);
    const ry1 = Math.min(img.height, Math.ceil(py + radius + hh) + 1);
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw < tw || rh < th) return [];

    // Bildstufen des Suchbereichs: 0 = Originalbild, 1.. = verkleinerte Kopien des Bereichs
    interface Lvl { data: Float32Array; w: number; h: number; ox: number; oy: number }
    const lv: Lvl[] = [{ data: img.gray, w: img.width, h: img.height, ox: 0, oy: 0 }];
    for (let l = 1; l <= L; l++) {
      const w = l === 1 ? rw >> 1 : lv[l - 1].w >> 1;
      const h = l === 1 ? rh >> 1 : lv[l - 1].h >> 1;
      const data = new Float32Array(w * h);
      if (l === 1) {
        const g = img.gray;
        for (let y = 0; y < h; y++) {
          const r0 = (ry0 + y * 2) * img.width + rx0;
          const r1 = r0 + img.width;
          for (let x = 0; x < w; x++) {
            const a = r0 + x * 2;
            const b = r1 + x * 2;
            data[y * w + x] = (g[a] + g[a + 1] + g[b] + g[b + 1]) * 0.25;
          }
        }
      } else {
        const p = lv[l - 1];
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const a = y * 2 * p.w + x * 2;
            data[y * w + x] = (p.data[a] + p.data[a + 1] + p.data[a + p.w] + p.data[a + p.w + 1]) * 0.25;
          }
        }
      }
      lv.push({ data, w, h, ox: rx0, oy: ry0 });
    }

    // Grobsuche auf Stufe L
    const top = lv[L];
    const tpl = this.levels[L];
    const nx = top.w - tpl.w + 1;
    const ny = top.h - tpl.h + 1;
    if (nx < 1 || ny < 1) return [];
    const score = new Float32Array(nx * ny).fill(-2);
    const r2 = (radius + unit) * (radius + unit);
    const cOffX = (tpl.w * unit - 1) / 2;
    const cOffY = (tpl.h * unit - 1) / 2;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const dx = (L === 0 ? 0 : rx0) + unit * i + cOffX - px;
        const dy = (L === 0 ? 0 : ry0) + unit * j + cOffY - py;
        if (dx * dx + dy * dy > r2) continue;
        score[j * nx + i] = nccAt(top.data, top.w, top.h, i, j, tpl);
      }
    }
    const peaks: { i: number; j: number; s: number }[] = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const s = score[j * nx + i];
        if (s < 0.25) continue;
        let isMax = true;
        for (let dj = -1; dj <= 1 && isMax; dj++) {
          for (let di = -1; di <= 1; di++) {
            if (!di && !dj) continue;
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
            if (score[jj * nx + ii] > s) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) peaks.push({ i, j, s });
      }
    }
    peaks.sort((a, b) => b.s - a.s);
    const minDist = Math.max(3, this.size * 0.5) / unit;
    const chosen: typeof peaks = [];
    for (const p of peaks) {
      if (chosen.length >= 6) break;
      if (chosen.every((c) => Math.hypot(c.i - p.i, c.j - p.j) >= minDist)) chosen.push(p);
    }

    const out: Candidate[] = [];
    const gray = img.gray;
    for (const p of chosen) {
      let tx = p.i;
      let ty = p.j;
      // Stufe für Stufe verfeinern (±2), Koordinaten wachsen mit 2 je Stufe
      for (let l = L - 1; l >= 1; l--) {
        tx *= 2;
        ty *= 2;
        let best = -2;
        let bx = tx;
        let by = ty;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const s = nccAt(lv[l].data, lv[l].w, lv[l].h, tx + dx, ty + dy, this.levels[l]);
            if (s > best) {
              best = s;
              bx = tx + dx;
              by = ty + dy;
            }
          }
        }
        tx = bx;
        ty = by;
      }
      // Volle Auflösung: obere linke Ecke in Bildkoordinaten
      let tlx: number;
      let tly: number;
      if (L === 0) {
        tlx = tx;
        tly = ty;
      } else {
        tlx = rx0 + tx * 2;
        tly = ry0 + ty * 2;
      }
      const R = 2;
      const grid: number[] = [];
      let best = -2;
      let bx = 0;
      let by = 0;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const s = nccAt(gray, img.width, img.height, tlx + dx, tly + dy, this.adapt);
          grid.push(s);
          if (s > best) {
            best = s;
            bx = dx;
            by = dy;
          }
        }
      }
      if (best < 0) continue;
      const at = (dx: number, dy: number): number => grid[(dy + R) * (2 * R + 1) + dx + R];
      const ox = bx > -R && bx < R ? parabolaOffset(at(bx - 1, by), best, at(bx + 1, by)) : 0;
      const oy = by > -R && by < R ? parabolaOffset(at(bx, by - 1), best, at(bx, by + 1)) : 0;
      // Ankerschablone als Gegenprobe, schützt vor Abdriften der adaptiven
      const a = nccAt(gray, img.width, img.height, tlx + bx, tly + by, this.anchor);
      const ncc = Math.max(best, a * 0.97);
      out.push({ x: tlx + bx + ox + hw, y: tly + by + oy + hh, ncc, adj: ncc });
    }
    return out;
  }

  step(img: Prepared, t: number): StepResult {
    const cfg = this.cfg;
    let dt = t - this.lastT;
    if (!(dt > 0)) dt = 1e-3;
    this.lastT = t;
    const q = (cfg.jerkSizeFactor * this.size) ** 2;
    this.kx.predict(dt, q);
    this.ky.predict(dt, q);
    const px = this.kx.x[0];
    const py = this.ky.x[0];
    const posSd = Math.sqrt(Math.max(this.kx.posVar, this.ky.posVar));
    const gate = this.size * 0.6 + 3.5 * posSd + 3;
    let radius: number;
    if (this.steps < cfg.bootstrapSteps) {
      radius = Math.max(cfg.bootstrapRadius * Math.max(img.width, img.height), this.size * 1.5);
    } else {
      radius = gate;
      if (this.missSec > cfg.predictSec) {
        radius *= 1 + (2 * (this.missSec - cfg.predictSec)) / Math.max(1e-6, cfg.lostSec - cfg.predictSec);
      }
    }
    radius = Math.min(radius, Math.max(img.width, img.height) / 2);
    this.steps++;

    const gain = this.refLum / (img.meanLum || 1);
    const cands = this.search(img, px, py, radius);
    for (const c of cands) {
      const d = Math.hypot(c.x - px, c.y - py) / gate;
      c.adj = c.ncc - cfg.proximityWeight * Math.min(1, d * d);
      if (this.refColor) {
        const col = this.centerColor(img, c.x, c.y, gain);
        if (col) {
          const dc = Math.hypot(col[0] - this.refColor[0], col[1] - this.refColor[1], col[2] - this.refColor[2]);
          c.adj -= cfg.colorWeight * clamp(dc / (this.color ? this.color.tol * 2 : 80), 0, 1);
        }
      }
      if (this.bgUsable && this.bg) {
        const frac = this.bg.foregroundFraction(img, c.x, c.y, Math.max(2, this.tw / 3), Math.max(2, this.th / 3));
        c.adj -= 0.12 * (1 - Math.min(1, frac * 2));
      }
    }
    cands.sort((a, b) => b.adj - a.adj);
    const best = cands[0];
    const second = cands[1];
    const missing = this.missSec > 0;
    const accept = !!best && best.ncc >= (missing ? cfg.reacquireThreshold : cfg.matchThreshold);

    if (!accept) {
      this.missSec += dt;
      const lost = this.missSec > cfg.lostSec;
      if (lost) this.isLost = true;
      return {
        x: px + 0.5,
        y: py + 0.5,
        status: lost ? 'lost' : 'predicted',
        confidence: 0,
        ncc: best ? best.ncc : 0,
        dominance: 0,
        lost,
      };
    }

    const mx = best.x;
    const my = best.y;
    const nccEff = best.ncc;
    const secondNcc = second && Math.hypot(second.x - best.x, second.y - best.y) > this.size * 0.5 ? second.ncc : 0.2;
    const dominance = best.ncc - Math.max(0.2, secondNcc);

    const r = (cfg.measurementSigma / Math.max(0.4, best.ncc)) ** 2;
    const ix = mx - this.kx.x[0];
    const iy = my - this.ky.x[0];
    const sx = this.kx.P[0] + r;
    const sy = this.ky.P[0] + r;
    const mahal = Math.sqrt((ix * ix) / sx + (iy * iy) / sy);
    this.kx.update(mx, r);
    this.ky.update(my, r);

    let status: TrackStatus = 'ok';
    const settled = this.steps > cfg.bootstrapSteps + 2;
    // Ein großer Sprung gegenüber der Vorhersage ist verdächtig, auch bei perfekter Korrelation
    // (z. B. wenn ein gleich aussehendes Objekt das gesuchte kreuzt).
    const jump = settled && (mahal > 8 || (mahal > 5 && nccEff < 0.85));
    // Mittlere Korrelation allein (z. B. Muster gerade verdreht) ist unverdächtig, wenn der Treffer
    // eindeutig ist und genau dort liegt, wo ihn die Vorhersage erwartet.
    const consistent = settled && nccEff >= 0.62 && dominance >= 0.25 && mahal < 3;
    if ((nccEff < cfg.okThreshold && !consistent) || dominance < cfg.okDominance || jump) status = 'uncertain';
    if (missing) status = 'uncertain';
    this.missSec = 0;

    if (status === 'ok' && nccEff >= 0.85 && this.steps > cfg.bootstrapSteps) this.updateAdaptive(img, mx, my);

    return {
      x: mx + 0.5,
      y: my + 0.5,
      status,
      confidence: clamp(Math.min(nccEff, 0.5 + dominance * 2), 0, 1),
      ncc: nccEff,
      dominance,
      lost: false,
    };
  }

  /** Vorsichtig nachführen: nur wenn das Bild auch zur Ankerschablone passt (kein Abdriften). */
  private updateAdaptive(img: Prepared, cx: number, cy: number): void {
    const { tw, th } = this;
    const patch = new Float32Array(tw * th);
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        patch[y * tw + x] = sampleGray(img, cx + x - (tw - 1) / 2, cy + y - (th - 1) / 2);
      }
    }
    // Passt der Ausschnitt noch zur Anker-Schablone?
    const probe = makeTpl(patch, tw, th, this.anchor.wgt);
    let num = 0;
    for (let i = 0; i < patch.length; i++) num += probe.wt[i] * this.anchor.gray[i];
    const corr = num / (probe.tn * this.anchor.tn || 1);
    if (corr < 0.6) return;
    const a = this.cfg.adaptiveRate;
    const mixed = new Float32Array(patch.length);
    // Helligkeit des neuen Ausschnitts an die Schablone angleichen (Gain/Offset), dann mischen
    let sp = 0, st = 0;
    for (let i = 0; i < patch.length; i++) {
      sp += this.adapt.wgt[i] * patch[i];
      st += this.adapt.wgt[i] * this.adapt.gray[i];
    }
    const off = (st - sp) / this.adapt.W;
    for (let i = 0; i < patch.length; i++) mixed[i] = (1 - a) * this.adapt.gray[i] + a * (patch[i] + off);
    this.adapt = makeTpl(mixed, tw, th, this.adapt.wgt);
    this.levels = this.buildLevels();
  }

  private buildLevels(): Tpl[] {
    const out = [this.adapt];
    for (let l = 1; l <= this.maxLevel; l++) out.push(halve(out[l - 1]));
    return out;
  }
}
