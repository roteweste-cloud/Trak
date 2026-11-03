import type { DetectedObject, ObjectKind, Rect, Vec2 } from '../core/types';
import type { Background } from './background';
import type { Prepared } from './image';
import { clamp } from './image';

export interface ObjectColor {
  mean: [number, number, number];
  tol: number;
}

export interface Detection extends DetectedObject {
  color: ObjectColor;
}

interface Region {
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  touches: boolean;
  sum: [number, number, number];
  sum2: [number, number, number];
}

function grow(img: Prepared, sx: number, sy: number, thr: number, win: Rect, seed: [number, number, number]): Region {
  const { width, rgba } = img;
  const ww = win.width;
  const wh = win.height;
  const seen = new Uint8Array(ww * wh);
  const stack = new Int32Array(ww * wh);
  const [sr, sg, sb] = seed;
  const thr2 = thr * thr;
  let sp = 0;
  const reg: Region = {
    area: 0, minX: sx, maxX: sx, minY: sy, maxY: sy, touches: false,
    sum: [0, 0, 0], sum2: [0, 0, 0],
  };
  const lx = sx - win.x;
  const ly = sy - win.y;
  stack[sp++] = ly * ww + lx;
  seen[ly * ww + lx] = 1;
  while (sp > 0) {
    const cur = stack[--sp];
    const x = cur % ww;
    const y = (cur - x) / ww;
    const gx = x + win.x;
    const gy = y + win.y;
    const o = (gy * width + gx) * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    reg.area++;
    reg.sum[0] += r; reg.sum[1] += g; reg.sum[2] += b;
    reg.sum2[0] += r * r; reg.sum2[1] += g * g; reg.sum2[2] += b * b;
    if (gx < reg.minX) reg.minX = gx;
    if (gx > reg.maxX) reg.maxX = gx;
    if (gy < reg.minY) reg.minY = gy;
    if (gy > reg.maxY) reg.maxY = gy;
    if (x === 0 || y === 0 || x === ww - 1 || y === wh - 1) reg.touches = true;
    for (let k = 0; k < 4; k++) {
      const nx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
      const ny = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
      if (nx < 0 || ny < 0 || nx >= ww || ny >= wh) continue;
      const ni = ny * ww + nx;
      if (seen[ni]) continue;
      const po = ((ny + win.y) * width + nx + win.x) * 4;
      const dr = rgba[po] - sr;
      const dg = rgba[po + 1] - sg;
      const db = rgba[po + 2] - sb;
      if (dr * dr + dg * dg + db * db > thr2) continue;
      seen[ni] = 1;
      stack[sp++] = ni;
    }
  }
  return reg;
}

function seedColor(img: Prepared, x: number, y: number): [number, number, number] {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const px = clamp(x + dx, 0, img.width - 1);
      const py = clamp(y + dy, 0, img.height - 1);
      const o = (py * img.width + px) * 4;
      rs.push(img.rgba[o]);
      gs.push(img.rgba[o + 1]);
      bs.push(img.rgba[o + 2]);
    }
  }
  const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1];
  return [med(rs), med(gs), med(bs)];
}

function classify(w: number, h: number, area: number): { kind: ObjectKind; roundness: number } {
  const fill = area / Math.max(1, w * h);
  const aspect = w / Math.max(1, h);
  const roundish = aspect > 0.75 && aspect < 1.33;
  if (roundish && fill > 0.62 && fill < 0.92) return { kind: 'ball', roundness: 1 };
  if (aspect >= 1.33 || aspect <= 0.75 || fill >= 0.88) return { kind: 'cart', roundness: 0.5 };
  return { kind: roundish ? 'ball' : 'cart', roundness: 0.5 };
}

/**
 * Findet das Objekt unter dem Fingertipp. Farbregion mit selbst gewählter Schwelle (die Schwelle,
 * bei der die Fläche am stabilsten bleibt); bei festem Hintergrund zusätzlich über die Abweichung
 * vom Hintergrundbild.
 */
export function detectObject(img: Prepared, tap: Vec2, bg: Background | null): Detection | null {
  const sx = clamp(Math.round(tap.x - 0.5), 0, img.width - 1);
  const sy = clamp(Math.round(tap.y - 0.5), 0, img.height - 1);
  const maxR = Math.round(Math.min(img.width, img.height) * 0.3);
  const win: Rect = {
    x: Math.max(0, sx - maxR),
    y: Math.max(0, sy - maxR),
    width: Math.min(img.width, sx + maxR + 1) - Math.max(0, sx - maxR),
    height: Math.min(img.height, sy + maxR + 1) - Math.max(0, sy - maxR),
  };
  const seed = seedColor(img, sx, sy);
  const thresholds = [10, 16, 24, 34, 46, 60, 78];
  const regions: Region[] = thresholds.map((t) => grow(img, sx, sy, t, win, seed));

  const minArea = 20;
  let pick = -1;
  let bestStab = Infinity;
  for (let k = 0; k < regions.length - 1; k++) {
    const a = regions[k];
    const b = regions[k + 1];
    if (a.area < minArea || a.touches || b.touches) continue;
    const stab = (b.area - a.area) / b.area;
    if (stab < bestStab) {
      bestStab = stab;
      pick = k;
    }
  }
  if (pick < 0) {
    for (let k = 0; k < regions.length; k++) {
      if (regions[k].area >= minArea && !regions[k].touches) {
        pick = k;
        break;
      }
    }
  }
  if (pick < 0) return null;
  const reg = regions[pick];
  let minX = reg.minX;
  let maxX = reg.maxX;
  let minY = reg.minY;
  let maxY = reg.maxY;
  let area = reg.area;
  let hint: string | null = null;

  // Hintergrund-Vorschlag: häufig vollständiger (ganzes Objekt statt nur eine Farbfläche).
  if (bg && bg.width === img.width && bg.height === img.height) {
    const gain = bg.gainFor(img);
    let fx = -1;
    let fy = -1;
    let best = Infinity;
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const px = sx + dx;
        const py = sy + dy;
        if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
        if (bg.isForeground(img, px, py, gain) && dx * dx + dy * dy < best) {
          best = dx * dx + dy * dy;
          fx = px;
          fy = py;
        }
      }
    }
    if (fx >= 0) {
      const f = growMask(img, fx, fy, win, (x, y) => bg.isForeground(img, x, y, gain));
      const w = f.maxX - f.minX + 1;
      const h = f.maxY - f.minY + 1;
      const ratio = f.area / Math.max(1, area);
      if (!f.touches && ratio > 0.6 && ratio < 4 && w >= 6 && h >= 6 && f.area / (w * h) > 0.4) {
        minX = f.minX; maxX = f.maxX; minY = f.minY; maxY = f.maxY; area = f.area;
      }
    }
  }

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const cls = classify(w, h, area);
  if (Math.max(w, h) < 9) hint = 'Das Objekt ist sehr klein im Bild. Beim Filmen näher heranzugehen verbessert die Messung.';
  else if (bestStab > 0.5) hint = 'Der Rand des Objekts ist nicht eindeutig. Prüfe den Rahmen und ziehe ihn bei Bedarf zurecht.';

  const n = reg.area;
  const mean: [number, number, number] = [reg.sum[0] / n, reg.sum[1] / n, reg.sum[2] / n];
  const variance =
    (reg.sum2[0] / n - mean[0] ** 2 + reg.sum2[1] / n - mean[1] ** 2 + reg.sum2[2] / n - mean[2] ** 2) / 3;
  const tol = Math.max(28, 2.4 * Math.sqrt(Math.max(0, variance)));
  const box: Rect = { x: minX, y: minY, width: w, height: h };
  const confidence = clamp(1 - bestStab * 1.5, 0.2, 1) * (hint ? 0.7 : 1);
  return { box, kind: cls.kind, confidence, hint, color: { mean, tol } };
}

function growMask(
  img: Prepared,
  sx: number,
  sy: number,
  win: Rect,
  inside: (x: number, y: number) => boolean,
): Region {
  const ww = win.width;
  const wh = win.height;
  const seen = new Uint8Array(ww * wh);
  const stack = new Int32Array(ww * wh);
  let sp = 0;
  const reg: Region = {
    area: 0, minX: sx, maxX: sx, minY: sy, maxY: sy, touches: false,
    sum: [0, 0, 0], sum2: [0, 0, 0],
  };
  void img;
  const start = (sy - win.y) * ww + (sx - win.x);
  stack[sp++] = start;
  seen[start] = 1;
  while (sp > 0) {
    const cur = stack[--sp];
    const x = cur % ww;
    const y = (cur - x) / ww;
    const gx = x + win.x;
    const gy = y + win.y;
    reg.area++;
    if (gx < reg.minX) reg.minX = gx;
    if (gx > reg.maxX) reg.maxX = gx;
    if (gy < reg.minY) reg.minY = gy;
    if (gy > reg.maxY) reg.maxY = gy;
    if (x === 0 || y === 0 || x === ww - 1 || y === wh - 1) reg.touches = true;
    for (let k = 0; k < 4; k++) {
      const nx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
      const ny = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
      if (nx < 0 || ny < 0 || nx >= ww || ny >= wh) continue;
      const ni = ny * ww + nx;
      if (seen[ni]) continue;
      if (!inside(nx + win.x, ny + win.y)) continue;
      seen[ni] = 1;
      stack[sp++] = ni;
    }
  }
  return reg;
}
