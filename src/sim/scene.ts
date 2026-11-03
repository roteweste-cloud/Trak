/**
 * Synthetische Szenen mit bekannter Bahn. Zwei Zwecke:
 *  - Abnahme des Trackers (tests/bench) mit Bewegungsunschärfe, Rauschen, Flackern, Verdeckung, Ablenker
 *  - eingebautes Beispiel in der App, das ohne Videodatei auskommt
 *
 * Koordinaten: Pixel, y nach unten; Pixel i überdeckt [i, i+1], die Pixelmitte liegt also bei i+0,5.
 */
import type { PixelFrame, Vec2 } from '../core/types';

export interface SceneObject {
  id: string;
  kind: 'ball' | 'cart';
  /** Radius (Ball) bzw. halbe Breite/Höhe (Wagen). */
  size: Vec2;
  pos: (t: number) => Vec2;
  /** Winkelgeschwindigkeit in rad/s (Ball: Muster dreht sich). */
  spin?: number;
  /** Ball ohne Muster (einfarbig, schwierig für die Korrelation). */
  plain?: boolean;
  color: [number, number, number];
}

export interface Occluder {
  rect: { x: number; y: number; width: number; height: number };
  from: number;
  to: number;
}

export interface Scene {
  id: string;
  title: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** Belichtungszeit als Anteil des Bildabstands (0 = Moment, 1 = ganzer Abstand). */
  exposure: number;
  noiseSigma: number;
  /** Amplitude des Lampenflackerns (100 Hz Netz), 0,1 = ±10 %. */
  flicker: number;
  objects: SceneObject[];
  occluders: Occluder[];
  /** Pixel je Meter, für die Auswertung. */
  pxPerMeter: number;
  /** Hintergrundfarbe der Wand; für Szenen mit schwachem Kontrast. */
  wall: [number, number, number];
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const bgCache = new WeakMap<Scene, Float32Array>();

function background(scene: Scene): Float32Array {
  const hit = bgCache.get(scene);
  if (hit) return hit;
  const { width: W, height: H, wall } = scene;
  const out = new Float32Array(W * H * 3);
  const rnd = lcg(12345);
  const tex = new Float32Array(W * H);
  for (let i = 0; i < tex.length; i++) tex[i] = (rnd() - 0.5) * 7;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let k = 1 + 0.035 * Math.sin(x * 0.011 + 0.7) + 0.03 * Math.sin(y * 0.017) + 0.02 * Math.sin((x + y) * 0.04);
      let r = wall[0] * k + tex[i];
      let g = wall[1] * k + tex[i];
      let b = wall[2] * k + tex[i];
      if (y > H * 0.88) {
        r *= 0.55; g *= 0.5; b *= 0.45; // Boden
      }
      // Poster mit kräftigen Farben: gibt dem Tracker etwas Ablenkendes
      if (x > W * 0.62 && x < W * 0.76 && y > H * 0.12 && y < H * 0.4) {
        const cell = (Math.floor((x - W * 0.62) / 14) + Math.floor((y - H * 0.12) / 14)) & 1;
        r = cell ? 70 : 210; g = cell ? 120 : 190; b = cell ? 160 : 70;
      }
      k = 1;
      out[i * 3] = r * k;
      out[i * 3 + 1] = g * k;
      out[i * 3 + 2] = b * k;
    }
  }
  bgCache.set(scene, out);
  return out;
}

export function frameTime(scene: Scene, i: number): number {
  return i / scene.fps;
}

/** Wahre Mitte des Objekts in der Bildmitte der Belichtung. */
export function truth(scene: Scene, i: number, obj: SceneObject): Vec2 {
  return obj.pos(frameTime(scene, i) + (scene.exposure / scene.fps) / 2);
}

function objectPixel(
  obj: SceneObject,
  p: Vec2,
  t: number,
  x: number,
  y: number,
  out: [number, number, number, number],
): void {
  const dx = x + 0.5 - p.x;
  const dy = y + 0.5 - p.y;
  if (obj.kind === 'ball') {
    const R = obj.size.x;
    const r = Math.hypot(dx, dy);
    const a = Math.max(0, Math.min(1, R + 0.5 - r));
    if (a <= 0) {
      out[3] = 0;
      return;
    }
    const ang = Math.atan2(dy, dx) - (obj.spin ?? 0) * t;
    let k = 1 - 0.3 * ((dx * -0.5 + dy * -0.7) / (R * 0.86) + 1) * 0.5;
    if (!obj.plain && Math.sin(3 * ang) > 0.35 && r > R * 0.25) k *= 0.62; // Streifenmuster dreht sich
    out[0] = obj.color[0] * k;
    out[1] = obj.color[1] * k;
    out[2] = obj.color[2] * k;
    out[3] = a;
    return;
  }
  // Wagen: Körper, helles Schild, zwei Räder
  const hw = obj.size.x;
  const hh = obj.size.y;
  const ex = hw + 0.5 - Math.abs(dx);
  const ey = hh + 0.5 - Math.abs(dy);
  let a = Math.max(0, Math.min(1, Math.min(ex, ey)));
  let col: [number, number, number] = [obj.color[0], obj.color[1], obj.color[2]];
  if (a > 0) {
    if (dy < -hh * 0.2 && dy > -hh * 0.8 && Math.abs(dx) < hw * 0.5) {
      col = [Math.min(255, col[0] * 1.5), Math.min(255, col[1] * 1.5), Math.min(255, col[2] * 1.5)];
    }
    if (Math.abs(dx) > hw * 0.82) col = [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8];
  }
  // Räder unter dem Körper
  const wr = hh * 0.45;
  for (const wx of [-hw * 0.6, hw * 0.6]) {
    const r = Math.hypot(dx - wx, dy - (hh + wr * 0.4));
    const wa = Math.max(0, Math.min(1, wr + 0.5 - r));
    if (wa > a) {
      a = wa;
      col = [35, 35, 38];
    }
  }
  out[0] = col[0];
  out[1] = col[1];
  out[2] = col[2];
  out[3] = a;
}

const SUBSAMPLES = 8;

export function renderFrame(scene: Scene, i: number): PixelFrame {
  const { width: W, height: H } = scene;
  const bg = background(scene);
  const t0 = frameTime(scene, i);
  const data = new Uint8ClampedArray(W * H * 4);
  const flick = 1 + scene.flicker * Math.sin(2 * Math.PI * 100 * (t0 + (scene.exposure / scene.fps) / 2));
  const rnd = lcg(0x9e3779b1 ^ (i * 7919));
  // Hintergrund
  for (let p = 0; p < W * H; p++) {
    data[p * 4] = bg[p * 3];
    data[p * 4 + 1] = bg[p * 3 + 1];
    data[p * 4 + 2] = bg[p * 3 + 2];
    data[p * 4 + 3] = 255;
  }
  const px: [number, number, number, number] = [0, 0, 0, 0];
  const nSub = scene.exposure > 0 ? SUBSAMPLES : 1;
  for (const obj of scene.objects) {
    // Begrenzung über alle Teilzeitpunkte
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const times: number[] = [];
    const pos: Vec2[] = [];
    for (let s = 0; s < nSub; s++) {
      const t = t0 + (nSub === 1 ? 0 : (s + 0.5) / nSub) * (scene.exposure / scene.fps);
      const p = obj.pos(t);
      times.push(t);
      pos.push(p);
      minX = Math.min(minX, p.x - obj.size.x * 1.2 - 2);
      maxX = Math.max(maxX, p.x + obj.size.x * 1.2 + 2);
      minY = Math.min(minY, p.y - obj.size.y * 1.9 - 2);
      maxY = Math.max(maxY, p.y + obj.size.y * 1.9 + 2);
    }
    const x0 = Math.max(0, Math.floor(minX));
    const x1 = Math.min(W - 1, Math.ceil(maxX));
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(H - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let sa = 0, sr = 0, sg = 0, sb = 0;
        for (let s = 0; s < nSub; s++) {
          objectPixel(obj, pos[s], times[s], x, y, px);
          if (px[3] > 0) {
            sa += px[3];
            sr += px[3] * px[0];
            sg += px[3] * px[1];
            sb += px[3] * px[2];
          }
        }
        if (sa <= 0) continue;
        const A = sa / nSub;
        const o = (y * W + x) * 4;
        data[o] = data[o] * (1 - A) + sr / nSub;
        data[o + 1] = data[o + 1] * (1 - A) + sg / nSub;
        data[o + 2] = data[o + 2] * (1 - A) + sb / nSub;
      }
    }
  }
  // Verdeckung (vor den Objekten)
  for (const oc of scene.occluders) {
    if (t0 < oc.from || t0 >= oc.to) continue;
    const r = oc.rect;
    for (let y = Math.max(0, r.y); y < Math.min(H, r.y + r.height); y++) {
      for (let x = Math.max(0, r.x); x < Math.min(W, r.x + r.width); x++) {
        const o = (y * W + x) * 4;
        data[o] = 48;
        data[o + 1] = 70;
        data[o + 2] = 52;
      }
    }
  }
  // Flackern und Rauschen
  const sigma = scene.noiseSigma;
  for (let p = 0; p < W * H; p++) {
    const o = p * 4;
    if (sigma > 0) {
      const u1 = rnd() + 1e-9;
      const u2 = rnd();
      const n0 = Math.sqrt(-2 * Math.log(u1)) * sigma;
      data[o] = data[o] * flick + n0 * Math.cos(6.2831853 * u2);
      data[o + 1] = data[o + 1] * flick + n0 * Math.sin(6.2831853 * u2);
      data[o + 2] = data[o + 2] * flick + (rnd() - 0.5) * sigma * 2;
    } else {
      data[o] *= flick;
      data[o + 1] *= flick;
      data[o + 2] *= flick;
    }
  }
  return { width: W, height: H, data, scale: 1 };
}

// ---------------------------------------------------------------------------------------
// Fertige Szenen
// ---------------------------------------------------------------------------------------

const G_PX = 9.81 * 100;

function base(id: string, title: string, over: Partial<Scene>): Scene {
  return {
    id,
    title,
    width: 640,
    height: 360,
    fps: 120,
    frames: 90,
    exposure: 0.5,
    noiseSigma: 0,
    flicker: 0,
    objects: [],
    occluders: [],
    pxPerMeter: 100,
    wall: [205, 202, 192],
    ...over,
  };
}

function ball(id: string, x0: number, y0: number, vx: number, vy: number, R = 13, spin = 25, color: [number, number, number] = [235, 120, 30]): SceneObject {
  return {
    id,
    kind: 'ball',
    size: { x: R, y: R },
    spin,
    color,
    pos: (t) => ({ x: x0 + vx * t, y: y0 + vy * t + 0.5 * G_PX * t * t }),
  };
}

export function throwScene(variant: 'clean' | 'blur' | 'noise' | 'flicker' | 'occlusion' | 'distractor' | 'plain' | 'floor'): Scene {
  const o = ball('ball', 50, 250, 520, -430);
  const s = base(`wurf-${variant}`, 'Wurf', { objects: [o] });
  if (variant === 'blur') {
    s.exposure = 1;
    o.spin = 90;
  }
  if (variant === 'noise') s.noiseSigma = 6;
  if (variant === 'floor') {
    // Ball liegt am Anfang auf der Kante zwischen Wand und Boden
    o.pos = (t) => ({ x: 50 + 520 * t, y: 310 - 430 * t + 0.5 * G_PX * t * t });
    s.noiseSigma = 1.5;
  }
  if (variant === 'plain') {
    o.plain = true;
    s.exposure = 0.8;
    s.noiseSigma = 2;
  }
  if (variant === 'flicker') {
    s.flicker = 0.09;
    s.noiseSigma = 2;
  }
  if (variant === 'occlusion') {
    // Pfosten, der den Ball 15 Bilder lang verdeckt
    // Pfosten: der Ball ist etwa 15 Bilder lang ganz verdeckt (Breite = 15 Bilder · 4,3 px + Balldurchmesser)
    s.occluders.push({ rect: { x: 240, y: 40, width: 92, height: 260 }, from: 0, to: 10 });
  }
  if (variant === 'distractor') {
    // Zweiter, gleich aussehender Ball fliegt dem ersten entgegen und kreuzt seine Bahn (Abstand beim Kreuzen etwa 4 px)
    s.objects.push(ball('twin', 560, 223, -380, -380, 13, -25));
  }
  return s;
}

/** Wagen, der bremst: x(t) = x0 + v0 t − ½ a t²  (a = 0,6 m/s²), wenig Kontrast zur Wand. */
export function cartScene(variant: 'normal' | 'lowContrast' | 'noise'): Scene {
  const a = 0.6 * 100;
  const cart: SceneObject = {
    id: 'cart',
    kind: 'cart',
    size: { x: 42, y: 17 },
    color: variant === 'lowContrast' ? [190, 186, 170] : [60, 105, 175],
    pos: (t) => ({ x: 90 + 150 * t - 0.5 * a * t * t, y: 232 }),
  };
  const s = base(`wagen-${variant}`, 'Wagen', { objects: [cart], frames: 150, fps: 60, exposure: 0.6 });
  if (variant === 'noise') s.noiseSigma = 5;
  return s;
}

export function twoCartScene(): Scene {
  const c1: SceneObject = {
    id: 'cart1', kind: 'cart', size: { x: 36, y: 16 }, color: [60, 105, 175],
    pos: (t) => ({ x: 70 + 160 * Math.min(t, 1.0) + (t > 1 ? -20 * (t - 1) : 0), y: 232 }),
  };
  const c2: SceneObject = {
    id: 'cart2', kind: 'cart', size: { x: 36, y: 16 }, color: [190, 70, 60],
    pos: (t) => ({ x: 420 + (t > 1 ? 90 * (t - 1) : 0), y: 232 }),
  };
  return base('wagen-stoss', 'Stoß zweier Wagen', { objects: [c1, c2], frames: 150, fps: 60 });
}

export const ALL_SCENES: (() => Scene)[] = [
  () => throwScene('clean'),
  () => throwScene('blur'),
  () => throwScene('noise'),
  () => throwScene('flicker'),
  () => throwScene('occlusion'),
  () => throwScene('distractor'),
  () => throwScene('plain'),
  () => throwScene('floor'),
  () => cartScene('normal'),
  () => cartScene('lowContrast'),
  () => cartScene('noise'),
];

/** Beispiel für die App: größere Auflösung, 120 fps. */
export function demoThrow(): Scene {
  const o = ball('ball', 90, 430, 640, -760, 20, 30);
  const s = base('demo-wurf', 'Beispiel: Wurf eines Balls', {
    width: 960,
    height: 540,
    frames: 120,
    fps: 120,
    exposure: 0.6,
    noiseSigma: 1.5,
    pxPerMeter: 150,
    objects: [o],
  });
  o.pos = (t) => ({ x: 90 + 640 * t, y: 430 - 760 * t + 0.5 * 9.81 * 150 * t * t });
  return s;
}

export function demoCart(): Scene {
  const a = 0.5 * 150;
  const cart: SceneObject = {
    id: 'cart', kind: 'cart', size: { x: 64, y: 26 }, color: [60, 105, 175],
    pos: (t) => ({ x: 120 + 330 * t - 0.5 * a * t * t, y: 360 }),
  };
  return base('demo-wagen', 'Beispiel: Wagen bremst', {
    width: 960, height: 540, frames: 240, fps: 60, exposure: 0.6, noiseSigma: 1.5, pxPerMeter: 150, objects: [cart],
  });
}
