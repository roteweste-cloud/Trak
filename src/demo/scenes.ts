/**
 * Realistische Physik-Demos & synthetischer Video-Generator (für sofortiges Ausprobieren
 * im Unterricht UND für den harten Vision-Prüfstand mit Handwackeln, Bewegungsunschärfe,
 * rotierender Textur, unruhigem Klassenzimmer-Hintergrund, Verdeckung & Rauschen).
 */
import type { Calibration, ClipFrames, Vec2 } from '../core/types';
import { rgbaToYCbCr } from '../media/frame-extractor';

export type DemoId = 'fall' | 'rampe' | 'wurf';

export interface SceneObject {
  kind: 'ball' | 'cart' | 'person';
  radiusX: number;
  radiusY: number;
  color: [number, number, number];
  stripeColor?: [number, number, number];
  /** Position in stabilisierten Video-Pixeln zum Zeitpunkt t (Sekunden). */
  posAt: (t: number) => Vec2;
  /** Optionale Rotation in Radiant zum Zeitpunkt t. */
  rotAt?: (t: number) => number;
}

export interface SyntheticSceneSpec {
  id: string;
  title: string;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  /** Pixel pro Meter (für reale Physik). */
  pxPerMeter: number;
  /** Optionale Handwackel-Funktion (Verschiebung des Hintergrunds in Video-Pixeln). */
  shakeAt?: (frame: number) => Vec2;
  /** Bewegungsunschärfe-Belichtungsanteil (0 = scharf, 0.5 = 1/2 Frame Belichtung!). */
  shutterFraction?: number;
  /** Helligkeitsflackern / Belichtungsdrift (Faktor um 1.0). */
  brightnessAt?: (frame: number) => number;
  /** Statisches vertikales Hindernis (Verdeckung in Video-Pixeln [x0, x1]). */
  occluderX?: [number, number];
  /** Sensor-/Kompressionsrauschen (Standardabweichung 0..20). */
  noiseSigma?: number;
  /** 8×8-Block-Quantisierung wie bei H.264/MP4 (0 = aus, 1..12 = Stärke). */
  blockQuant?: number;
  /** Unruhiger Klassenzimmer-Hintergrund (Tafel, Regale, Meterstab). */
  clutteredBackground: boolean;
  objects: SceneObject[];
  /** Vorbelegte Kalibrierung für Demo-Modus. */
  demoCalibration?: Partial<Calibration>;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Rendert einen realistischen Klassenzimmer-Hintergrund (Tafel, Regale, Meterstab, Textur). */
function buildClassroomBg(w: number, h: number, cluttered: boolean, pxPerMeter: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const rand = lcg(421337);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Helle Klassenzimmerwand mit leichtem Verlauf
      let r = 216 - Math.round((y / h) * 18);
      let g = 221 - Math.round((y / h) * 16);
      let b = 228 - Math.round((y / h) * 12);

      if (cluttered) {
        // Grüne Schultafel oben links/mitte
        if (x > w * 0.08 && x < w * 0.72 && y > h * 0.08 && y < h * 0.58) {
          r = 46 + ((x + y) % 5);
          g = 78 + ((x * 2 + y) % 6);
          b = 64 + ((x + y * 2) % 5);
          // Kreidelinien / Kästchen auf der Tafel
          if (x % 32 === 0 || y % 32 === 0) {
            r += 10; g += 12; b += 10;
          }
        }
        // Holz-Tischplatte im unteren Bereich
        if (y > h * 0.78) {
          r = 166 + Math.round(Math.sin(x * 0.08) * 8);
          g = 132 + Math.round(Math.sin(x * 0.08) * 6);
          b = 98;
        }
        // Regal-Streifen rechts (liefert starke Hintergrund-Struktur für Stabilisierung!)
        if (x > w * 0.78 && x < w * 0.96 && y > h * 0.14 && y < h * 0.78) {
          const shelf = y % Math.round(h * 0.16) < 6;
          if (shelf) {
            r = 128; g = 96; b = 68;
          } else {
            const book = Math.floor(x / 12) % 4;
            const palette = [
              [88, 108, 138],
              [142, 92, 86],
              [110, 126, 98],
              [175, 162, 135],
            ][book];
            r = palette[0]; g = palette[1]; b = palette[2];
          }
        }
        // Poster-Rahmen links unten
        if (x > w * 0.04 && x < w * 0.22 && y > h * 0.62 && y < h * 0.75) {
          r = 238; g = 234; b = 222;
          if (x < w * 0.045 || x > w * 0.215 || y < h * 0.628 || y > h * 0.742) {
            r = 55; g = 65; b = 82;
          }
        }
        // Gelb-schwarzer 1-m-Meterstab gut sichtbar im Bild (unten waagerecht)
        const rulerY0 = Math.round(h * 0.85);
        const rulerY1 = Math.round(h * 0.885);
        const rulerX0 = Math.round(w * 0.12);
        const rulerX1 = Math.min(w - 10, Math.round(rulerX0 + pxPerMeter));
        if (x >= rulerX0 && x <= rulerX1 && y >= rulerY0 && y <= rulerY1) {
          const dm = Math.floor(((x - rulerX0) / Math.max(1, pxPerMeter)) * 10);
          if (dm % 2 === 0) { r = 242; g = 204; b = 38; }
          else { r = 38; g = 42; b = 48; }
        }
      }

      // Feine Wandkörnung (realistische Kamera-Textur)
      const grain = (rand() - 0.5) * 6;
      const o = (y * w + x) * 4;
      rgba[o] = Math.max(0, Math.min(255, Math.round(r + grain)));
      rgba[o + 1] = Math.max(0, Math.min(255, Math.round(g + grain)));
      rgba[o + 2] = Math.max(0, Math.min(255, Math.round(b + grain)));
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

/** Zeichnet ein einzelnes Objekt (ggf. mit Rotation & Sub-Sample-Antialiasing) in einen RGBA-Buffer. */
function stampObject(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  obj: SceneObject,
  cx: number,
  cy: number,
  rot: number,
  alpha: number,
): void {
  const rx = obj.radiusX;
  const ry = obj.radiusY;
  const x0 = Math.max(0, Math.floor(cx - rx - 2));
  const x1 = Math.min(w - 1, Math.ceil(cx + rx + 2));
  const y0 = Math.max(0, Math.floor(cy - ry - 2));
  const y1 = Math.min(h - 1, Math.ceil(cy + ry + 2));
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);

  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const dx = px - cx;
      const dy = py - cy;
      // Lokale rotierte Koordinaten
      const lx = dx * cosR + dy * sinR;
      const ly = -dx * sinR + dy * cosR;
      const nx = lx / rx;
      const ny = ly / ry;

      let inside = false;
      let shade = 1;
      let r = obj.color[0];
      let g = obj.color[1];
      let b = obj.color[2];

      if (obj.kind === 'ball') {
        const d2 = nx * nx + ny * ny;
        if (d2 <= 1) {
          inside = true;
          // 3D-Kugelschattierung + rotierendes Streifen-/Schachbrettmuster
          shade = 0.72 + 0.35 * Math.max(0, 1 - Math.hypot(nx + 0.32, ny + 0.32));
          if (obj.stripeColor) {
            const band = Math.sin(nx * 5.2) * Math.cos(ny * 4.5);
            if (band > 0.15) {
              r = obj.stripeColor[0];
              g = obj.stripeColor[1];
              b = obj.stripeColor[2];
            }
          }
        }
      } else if (obj.kind === 'cart') {
        if (Math.abs(nx) <= 1 && Math.abs(ny) <= 1) {
          inside = true;
          // Mehrfarbiger Physik-Wagen: Karosserie + Fenster + 2 dunkle Räder
          if (ny > 0.45 && (Math.abs(nx + 0.55) < 0.28 || Math.abs(nx - 0.55) < 0.28)) {
            r = 28; g = 32; b = 38;
          } else if (ny < -0.15 && Math.abs(nx) < 0.65) {
            r = 215; g = 232; b = 248;
          } else if (obj.stripeColor && Math.abs(ny - 0.15) < 0.2) {
            r = obj.stripeColor[0];
            g = obj.stripeColor[1];
            b = obj.stripeColor[2];
          }
          shade = 0.88 + 0.12 * (1 - Math.abs(ny));
        }
      } else {
        // Gehende Figur (Kopf + Oberkörper + schwingende Beine)
        const head = (nx / 0.45) ** 2 + ((ny + 0.72) / 0.28) ** 2 <= 1;
        const torso = Math.abs(nx) <= 0.55 && ny >= -0.45 && ny <= 0.35;
        const legSwing = Math.sin(rot * 3) * 0.35;
        const leg1 = Math.abs(nx - legSwing * (ny - 0.35)) <= 0.22 && ny > 0.35 && ny <= 1;
        const leg2 = Math.abs(nx + legSwing * (ny - 0.35)) <= 0.22 && ny > 0.35 && ny <= 1;
        if (head || torso || leg1 || leg2) {
          inside = true;
          if (head) { r = 228; g = 186; b = 152; }
          else if (leg1 || leg2) { r = 42; g = 66; b = 112; }
        }
      }

      if (!inside) continue;
      const o = (py * w + px) * 4;
      const nr = Math.min(255, r * shade);
      const ng = Math.min(255, g * shade);
      const nb = Math.min(255, b * shade);
      rgba[o] = Math.round(rgba[o] * (1 - alpha) + nr * alpha);
      rgba[o + 1] = Math.round(rgba[o + 1] * (1 - alpha) + ng * alpha);
      rgba[o + 2] = Math.round(rgba[o + 2] * (1 - alpha) + nb * alpha);
    }
  }
}

export interface RenderedScene {
  timesSec: Float64Array;
  rgbaFrames: Uint8ClampedArray[];
  /** Exakte Ground-Truth-Positionen in unstabilisierten Video-Pixeln pro Objekt und Frame. */
  groundTruthRaw: Vec2[][];
  /** Exakte Ground-Truth-Positionen in stabilisierten Video-Pixeln pro Objekt und Frame. */
  groundTruthStab: Vec2[][];
  trueShake: Vec2[];
}

/** Rendert eine synthetische Szene als exakte RGBA-Bilder (DOM-frei -> läuft in Node & Browser!). */
export function renderSyntheticScene(spec: SyntheticSceneSpec): RenderedScene {
  const { width: w, height: h, fps, frameCount } = spec;
  const bg = buildClassroomBg(w, h, spec.clutteredBackground, spec.pxPerMeter);
  const timesSec = new Float64Array(frameCount);
  const rgbaFrames: Uint8ClampedArray[] = [];
  const groundTruthRaw: Vec2[][] = spec.objects.map(() => []);
  const groundTruthStab: Vec2[][] = spec.objects.map(() => []);
  const trueShake: Vec2[] = [];
  const rand = lcg(987654321);

  const shutter = spec.shutterFraction ?? 0;
  const subSamples = shutter > 0.02 ? 7 : 1;

  for (let f = 0; f < frameCount; f++) {
    const t = f / fps;
    timesSec[f] = t;
    const sh = spec.shakeAt ? spec.shakeAt(f) : { x: 0, y: 0 };
    trueShake.push(sh);

    const frame = new Uint8ClampedArray(w * h * 4);
    const sxInt = Math.round(sh.x);
    const syInt = Math.round(sh.y);

    // Hintergrund mit Kamera-Verschiebung kopieren
    for (let y = 0; y < h; y++) {
      const by = Math.max(0, Math.min(h - 1, y - syInt));
      const srcRow = by * w;
      const dstRow = y * w;
      for (let x = 0; x < w; x++) {
        const bx = Math.max(0, Math.min(w - 1, x - sxInt));
        const si = (srcRow + bx) * 4;
        const di = (dstRow + x) * 4;
        frame[di] = bg[si];
        frame[di + 1] = bg[si + 1];
        frame[di + 2] = bg[si + 2];
        frame[di + 3] = 255;
      }
    }

    // Objekte (mit optionaler Bewegungsunschärfe über Belichtungszeitraum [t - shutter/2, t + shutter/2])
    const dtFrame = 1 / fps;
    for (let oi = 0; oi < spec.objects.length; oi++) {
      const obj = spec.objects[oi];
      const pMid = obj.posAt(t);
      groundTruthStab[oi].push(pMid);
      groundTruthRaw[oi].push({ x: pMid.x + sh.x, y: pMid.y + sh.y });

      for (let s = 0; s < subSamples; s++) {
        const u = subSamples === 1 ? 0 : (s / (subSamples - 1) - 0.5) * shutter;
        const ts = Math.max(0, t + u * dtFrame);
        const p = obj.posAt(ts);
        const rot = obj.rotAt ? obj.rotAt(ts) : 0;
        const alpha = subSamples === 1 ? 1 : 1 / (subSamples - s * 0.55);
        stampObject(frame, w, h, obj, p.x + sh.x, p.y + sh.y, rot, Math.min(1, alpha));
      }
    }

    // Optionales Vordergrund-Hindernis (z. B. Stativstange für Verdeckungstest!)
    if (spec.occluderX) {
      const ox0 = Math.max(0, Math.round(spec.occluderX[0] + sh.x));
      const ox1 = Math.min(w - 1, Math.round(spec.occluderX[1] + sh.x));
      for (let y = 0; y < h; y++) {
        for (let x = ox0; x <= ox1; x++) {
          const di = (y * w + x) * 4;
          frame[di] = 74;
          frame[di + 1] = 80;
          frame[di + 2] = 88;
        }
      }
    }

    // Optionale Belichtungsdrift + Sensorrauschen
    const bright = spec.brightnessAt ? spec.brightnessAt(f) : 1;
    const noise = spec.noiseSigma ?? 0;
    if (Math.abs(bright - 1) > 1e-4 || noise > 0) {
      for (let i = 0; i < frame.length; i += 4) {
        const n = noise > 0 ? (rand() + rand() - 1) * noise * 1.7 : 0;
        frame[i] = Math.max(0, Math.min(255, Math.round(frame[i] * bright + n)));
        frame[i + 1] = Math.max(0, Math.min(255, Math.round(frame[i + 1] * bright + n)));
        frame[i + 2] = Math.max(0, Math.min(255, Math.round(frame[i + 2] * bright + n)));
      }
    }

    // Optionale H.264-ähnliche 8×8-Block-Quantisierung
    const q = spec.blockQuant ?? 0;
    if (q > 1) {
      for (let by = 0; by < h; by += 8) {
        for (let bx = 0; bx < w; bx += 8) {
          for (let y = by; y < Math.min(h, by + 8); y++) {
            for (let x = bx; x < Math.min(w, bx + 8); x++) {
              const di = (y * w + x) * 4;
              frame[di] = Math.round(frame[di] / q) * q;
              frame[di + 1] = Math.round(frame[di + 1] / q) * q;
              frame[di + 2] = Math.round(frame[di + 2] / q) * q;
            }
          }
        }
      }
    }

    rgbaFrames.push(frame);
  }

  return { timesSec, rgbaFrames, groundTruthRaw, groundTruthStab, trueShake };
}

/** 3 eingebaute Schul-Demos (sofort im Browser ohne Kamera testbar). */
export function getDemoSpec(id: DemoId): SyntheticSceneSpec {
  if (id === 'fall') {
    const w = 480;
    const h = 640;
    const pxPerMeter = 270;
    const g = 9.81;
    return {
      id: 'fall',
      title: 'Beispiel: Freier Fall (Tennisball)',
      width: w,
      height: h,
      fps: 30,
      frameCount: 20,
      pxPerMeter,
      shutterFraction: 0.35,
      shakeAt: (f) => ({ x: Math.sin(f * 0.4) * 2.2, y: Math.cos(f * 0.3) * 1.5 }),
      noiseSigma: 2.5,
      clutteredBackground: true,
      objects: [
        {
          kind: 'ball',
          radiusX: 19,
          radiusY: 19,
          color: [215, 232, 42],
          stripeColor: [250, 250, 245],
          posAt: (t) => ({ x: w * 0.48, y: 74 + 0.5 * g * t * t * pxPerMeter }),
          rotAt: (t) => t * 3,
        },
      ],
      demoCalibration: {
        p1: { x: Math.round(w * 0.12), y: Math.round(h * 0.865) },
        p2: { x: Math.round(w * 0.12) + pxPerMeter, y: Math.round(h * 0.865) },
        lengthM: 1,
        isSet: true,
      },
    };
  }

  if (id === 'rampe') {
    const w = 640;
    const h = 420;
    const pxPerMeter = 260;
    const alpha = (14 * Math.PI) / 180;
    const a = 2.35; // m/s^2 entlang schiefer Ebene
    return {
      id: 'rampe',
      title: 'Beispiel: Wagen auf schiefer Ebene',
      width: w,
      height: h,
      fps: 30,
      frameCount: 38,
      pxPerMeter,
      shutterFraction: 0.25,
      shakeAt: (f) => ({ x: Math.sin(f * 0.22) * 2.5, y: Math.cos(f * 0.35) * 1.8 }),
      noiseSigma: 2,
      clutteredBackground: true,
      objects: [
        {
          kind: 'cart',
          radiusX: 28,
          radiusY: 16,
          color: [224, 58, 42],
          stripeColor: [255, 214, 48],
          posAt: (t) => {
            const sPx = (0.12 * t + 0.5 * a * t * t) * pxPerMeter;
            return { x: 86 + sPx * Math.cos(alpha), y: 145 + sPx * Math.sin(alpha) };
          },
          rotAt: () => alpha,
        },
      ],
      demoCalibration: {
        p1: { x: Math.round(w * 0.12), y: Math.round(h * 0.865) },
        p2: { x: Math.round(w * 0.12) + pxPerMeter, y: Math.round(h * 0.865) },
        lengthM: 1,
        angleRad: -alpha,
        isSet: true,
      },
    };
  }

  // 'wurf' – Schräger Wurf eines rotierenden Balls
  const w = 640;
  const h = 420;
  const pxPerMeter = 210;
  const vx0 = 2.45;
  const vy0 = 3.15;
  const g = 9.81;
  return {
    id: 'wurf',
    title: 'Beispiel: Schräger Wurf',
    width: w,
    height: h,
    fps: 30,
    frameCount: 24,
    pxPerMeter,
    shutterFraction: 0.3,
    shakeAt: (f) => ({ x: Math.sin(f * 0.31) * 2.0, y: Math.cos(f * 0.27) * 1.5 }),
    noiseSigma: 2,
    clutteredBackground: true,
    objects: [
      {
        kind: 'ball',
        radiusX: 18,
        radiusY: 18,
        color: [242, 108, 28],
        stripeColor: [44, 44, 48],
        posAt: (t) => ({
          x: 78 + vx0 * t * pxPerMeter,
          y: 318 - (vy0 * t - 0.5 * g * t * t) * pxPerMeter,
        }),
        rotAt: (t) => t * 9,
      },
    ],
    demoCalibration: {
      p1: { x: Math.round(w * 0.12), y: Math.round(h * 0.865) },
      p2: { x: Math.round(w * 0.12) + pxPerMeter, y: Math.round(h * 0.865) },
      lengthM: 1,
      isSet: true,
    },
  };
}

/** Wandelt eine synthetische Szene direkt im Browser in echte ClipFrames (inkl. JPEGs) um. */
export async function buildDemoClip(id: DemoId): Promise<{
  spec: SyntheticSceneSpec;
  clip: ClipFrames;
}> {
  const spec = getDemoSpec(id);
  const rendered = renderSyntheticScene(spec);
  const { width: w, height: h, frameCount: n } = spec;
  const anaW = (Math.min(w, 480) >> 1) << 1;
  const anaH = (Math.round((anaW * h) / w) >> 1) << 1;
  const chromaW = anaW >> 1;
  const chromaH = anaH >> 1;

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = w;
  fullCanvas.height = h;
  const fullCtx = fullCanvas.getContext('2d')!;

  const anaCanvas = document.createElement('canvas');
  anaCanvas.width = anaW;
  anaCanvas.height = anaH;
  const anaCtx = anaCanvas.getContext('2d', { willReadFrequently: true })!;

  const jpegs: Blob[] = [];
  const yPlanes: Uint8Array[] = [];
  const cbPlanes: Uint8Array[] = [];
  const crPlanes: Uint8Array[] = [];

  try {
    for (let f = 0; f < n; f++) {
      const imgData = new ImageData(new Uint8ClampedArray(rendered.rgbaFrames[f]), w, h);
      fullCtx.putImageData(imgData, 0, 0);
      anaCtx.drawImage(fullCanvas, 0, 0, anaW, anaH);
      const anaData = anaCtx.getImageData(0, 0, anaW, anaH);
      const yuv = rgbaToYCbCr(anaData.data, anaW, anaH);
      yPlanes.push(yuv.y);
      cbPlanes.push(yuv.cb);
      crPlanes.push(yuv.cr);

      const blob = await new Promise<Blob>((resolve, reject) => {
        fullCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('demo jpeg'))), 'image/jpeg', 0.84);
      });
      jpegs.push(blob);
    }
  } finally {
    fullCanvas.width = 0;
    fullCanvas.height = 0;
    anaCanvas.width = 0;
    anaCanvas.height = 0;
  }

  return {
    spec,
    clip: {
      count: n,
      width: w,
      height: h,
      analysisW: anaW,
      analysisH: anaH,
      chromaW,
      chromaH,
      analysisScale: w / anaW,
      timesSec: rendered.timesSec,
      effectiveFps: spec.fps,
      jpegs,
      yPlanes,
      cbPlanes,
      crPlanes,
    },
  };
}
