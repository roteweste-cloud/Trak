/**
 * Smart-Objekt-Initialisierung & Erscheinungsmodell für den Multi-Cue-Tracker.
 *
 * Ersetzt anfälliges RGB-Flood-Fill durch:
 * 1. Stabilisierte Vordergrund-Blob-Erkennung (fängt ganze Wagen, Bälle, Personen, Streaks)
 * 2. Lokale YCbCr-Ring-Kontrast-Segmentierung (falls das Objekt im Startbild noch still steht)
 * 3. Diskriminatives 8×16×16-Farb-Log-Likelihood-Modell (rotations- & unschärfeinvariant)
 * 4. Multi-Kanal-Schablone (Helligkeit Y + Gradientenbetrag |∇Y|) für Subpixel-Präzision
 */
import type { Rect, Vec2 } from '../core/types';
import { clamp, computeGradMag, sampleBilinear, type VisionFrame } from './frame';
import { computeForegroundMap, extractBlobs, type ShiftArrays, type StabilizedBackground } from './motion';

export const COLOR_YBINS = 8;
export const COLOR_CBINS = 16;
export const COLOR_LUT_SIZE = COLOR_YBINS * COLOR_CBINS * COLOR_CBINS;

export function colorBin(y: number, cb: number, cr: number): number {
  const yb = y >> 5; // 0..7
  const cbb = cb >> 4; // 0..15
  const crb = cr >> 4; // 0..15
  return (yb << 8) | (cbb << 4) | crb;
}

export interface MultiChannelTemplate {
  w: number;
  h: number;
  /** Gewichtete, mittelwertfreie Helligkeits-Vorlage. */
  yNorm: Float32Array;
  yNormMag: number;
  /** Gewichtete, mittelwertfreie Gradienten-Vorlage. */
  gNorm: Float32Array;
  gNormMag: number;
  /** Rohe Werte (für schonendes adaptives Nachführen). */
  yRaw: Float32Array;
  gRaw: Float32Array;
  weights: Float32Array;
  weightSum: number;
}

export interface ObjectAppearance {
  /** Rahmen in Analyse-Pixeln (unstabilisiert im Startbild). */
  box: Rect;
  /** Objektgröße (max(w, h) in Analyse-Pixeln). */
  size: number;
  /** Diskriminative Farb-Log-Likelihood-Tabelle L(Y, Cb, Cr) ∈ [-3.5, +3.5]. */
  colorLut: Float32Array;
  /** Automatisch gemessene Farb-Trennschärfe gegenüber dem lokalen Hintergrund (0..1). */
  colorQuality: number;
  /** true, wenn das Objekt im Startbild klar als Vordergrund sichtbar war. */
  fgUsable: boolean;
  /** Anker-Schablone aus dem Startbild (verhindert Abdriften). */
  anchor: MultiChannelTemplate;
  /** Behutsam mitgeführte Schablone. */
  adapt: MultiChannelTemplate;
  /** Referenzhelligkeit des Startbildes. */
  refMeanY: number;
}

function makeOdd(v: number, min = 9, max = 51): number {
  const n = clamp(Math.round(v), min, max);
  return n % 2 === 1 ? n : n + 1;
}

export function buildTemplate(
  yPatch: Float32Array,
  gPatch: Float32Array,
  w: number,
  h: number,
  weights: Float32Array,
): MultiChannelTemplate {
  const n = w * h;
  let wSum = 0;
  let meanY = 0;
  let meanG = 0;
  for (let i = 0; i < n; i++) {
    const wt = weights[i];
    wSum += wt;
    meanY += wt * yPatch[i];
    meanG += wt * gPatch[i];
  }
  if (wSum <= 1e-6) wSum = 1;
  meanY /= wSum;
  meanG /= wSum;

  const yNorm = new Float32Array(n);
  const gNorm = new Float32Array(n);
  let ySq = 0;
  let gSq = 0;
  for (let i = 0; i < n; i++) {
    const wt = weights[i];
    const dy = yPatch[i] - meanY;
    const dg = gPatch[i] - meanG;
    yNorm[i] = wt * dy;
    gNorm[i] = wt * dg;
    ySq += wt * dy * dy;
    gSq += wt * dg * dg;
  }

  return {
    w,
    h,
    yNorm,
    yNormMag: Math.sqrt(Math.max(1e-6, ySq)),
    gNorm,
    gNormMag: Math.sqrt(Math.max(1e-6, gSq)),
    yRaw: yPatch.slice(),
    gRaw: gPatch.slice(),
    weights: weights.slice(),
    weightSum: wSum,
  };
}

/** Lokaler YCbCr-Ring-Kontrast-Segmentierer (funktioniert auch für noch stillstehende Objekte!). */
function segmentByLocalContrast(frame: VisionFrame, tapX: number, tapY: number): Rect {
  const { w, h, cw, y, cb, cr } = frame;
  const cx = clamp(Math.round(tapX), 4, w - 5);
  const cy = clamp(Math.round(tapY), 4, h - 5);

  // Kernfarbe um den Tipp (5×5)
  let sr = 0;
  let scb = 0;
  let scr = 0;
  let cn = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const px = clamp(cx + dx, 0, w - 1);
      const py = clamp(cy + dy, 0, h - 1);
      sr += y[py * w + px];
      const ci = (py >> 1) * cw + (px >> 1);
      scb += cb[ci];
      scr += cr[ci];
      cn++;
    }
  }
  const mY = sr / cn;
  const mCb = scb / cn;
  const mCr = scr / cn;

  // Adaptives Fenster-Wachstum über YCbCr-Abstand mit mehreren Schwellen
  const maxR = Math.round(Math.min(w, h) * 0.22);
  const x0 = Math.max(0, cx - maxR);
  const y0 = Math.max(0, cy - maxR);
  const x1 = Math.min(w - 1, cx + maxR);
  const y1 = Math.min(h - 1, cy + maxR);
  const ww = x1 - x0 + 1;
  const wh = y1 - y0 + 1;

  const thresholds = [18, 28, 40, 56, 74];
  let bestBox: Rect | null = null;
  let bestStab = Infinity;
  let prevArea = 0;

  for (const thr of thresholds) {
    const seen = new Uint8Array(ww * wh);
    const stack = new Int32Array(ww * wh);
    const thr2 = thr * thr;
    let sp = 0;
    const start = (cy - y0) * ww + (cx - x0);
    stack[sp++] = start;
    seen[start] = 1;
    let minX = cx;
    let maxX = cx;
    let minY = cy;
    let maxY = cy;
    let area = 0;
    let touches = false;

    while (sp > 0) {
      const cur = stack[--sp];
      const lx = cur % ww;
      const ly = (cur - lx) / ww;
      const gx = lx + x0;
      const gy = ly + y0;
      area++;
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
      if (lx === 0 || ly === 0 || lx === ww - 1 || ly === wh - 1) touches = true;

      for (let k = 0; k < 4; k++) {
        const nx = lx + (k === 0 ? 1 : k === 1 ? -1 : 0);
        const ny = ly + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (nx < 0 || ny < 0 || nx >= ww || ny >= wh) continue;
        const ni = ny * ww + nx;
        if (seen[ni]) continue;
        const px = nx + x0;
        const py = ny + y0;
        const dy = y[py * w + px] - mY;
        const ci = (py >> 1) * cw + (px >> 1);
        const dcb = (cb[ci] - mCb) * 1.8;
        const dcr = (cr[ci] - mCr) * 1.8;
        if (dy * dy + dcb * dcb + dcr * dcr > thr2) continue;
        seen[ni] = 1;
        stack[sp++] = ni;
      }
    }

    if (!touches && area >= 24) {
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (prevArea >= 24) {
        const stab = (area - prevArea) / area;
        if (stab < bestStab) {
          bestStab = stab;
          bestBox = { x: minX, y: minY, width: bw, height: bh };
        }
      } else if (!bestBox) {
        bestBox = { x: minX, y: minY, width: bw, height: bh };
      }
    }
    prevArea = area;
  }

  if (bestBox && bestBox.width >= 6 && bestBox.height >= 6) return bestBox;
  const fallback = Math.round(Math.min(w, h) * 0.08);
  return {
    x: clamp(cx - fallback / 2, 2, w - fallback - 2),
    y: clamp(cy - fallback / 2, 2, h - fallback - 2),
    width: fallback,
    height: fallback,
  };
}

/** Findet den optimalen Objektrahmen am Tipp-Punkt (Analyse-Koordinaten) und baut das Erscheinungsmodell. */
export function buildObjectAppearance(
  frames: VisionFrame[],
  bg: StabilizedBackground,
  shift: ShiftArrays,
  frameIdx: number,
  tapAnalysis: Vec2,
  manualBoxAnalysis?: Rect,
): ObjectAppearance {
  const frame = frames[frameIdx];
  const { w, h, cw, ch, y, cb, cr } = frame;
  const fg = bg.valid ? computeForegroundMap(frames, bg, shift, frameIdx) : null;

  let box: Rect;
  let fgUsable = false;

  if (manualBoxAnalysis) {
    box = {
      x: clamp(manualBoxAnalysis.x, 1, w - 8),
      y: clamp(manualBoxAnalysis.y, 1, h - 8),
      width: clamp(manualBoxAnalysis.width, 8, w * 0.6),
      height: clamp(manualBoxAnalysis.height, 8, h * 0.6),
    };
  } else {
    // 1. Zuerst prüfen, ob am Tipp ein stabilisierter Bewegungs-/Vordergrund-Blob liegt!
    let snapped: Rect | null = null;
    if (fg) {
      const blobs = extractBlobs(fg, cw, ch, 0.34);
      const tapStabHalfX = (tapAnalysis.x - shift.dx[frameIdx]) * 0.5;
      const tapStabHalfY = (tapAnalysis.y - shift.dy[frameIdx]) * 0.5;
      let bestBlob = null;
      let bestScore = Infinity;
      for (const b of blobs) {
        const bw = b.maxX - b.minX + 1;
        const bh = b.maxY - b.minY + 1;
        const fill = b.area / Math.max(1, bw * bh);
        if (fill < 0.24) continue;
        const inside =
          tapStabHalfX >= b.minX - 3 &&
          tapStabHalfX <= b.maxX + 3 &&
          tapStabHalfY >= b.minY - 3 &&
          tapStabHalfY <= b.maxY + 3;
        const dCenter = Math.hypot(tapStabHalfX - b.cx, tapStabHalfY - b.cy);
        if (!inside && dCenter > 16) continue;
        // Bei Treffer innerhalb eines Blobs den kompaktesten/nächstgelegenen bevorzugen
        const score = inside ? dCenter * 0.5 + Math.sqrt(b.area) * 0.15 : dCenter + 12;
        if (score < bestScore) {
          bestScore = score;
          bestBlob = b;
        }
      }
      if (bestBlob) {
        const bx = clamp(bestBlob.minX * 2 + shift.dx[frameIdx], 1, w - 8);
        const by = clamp(bestBlob.minY * 2 + shift.dy[frameIdx], 1, h - 8);
        const bw = clamp((bestBlob.maxX - bestBlob.minX + 1) * 2, 8, w * 0.5);
        const bh = clamp((bestBlob.maxY - bestBlob.minY + 1) * 2, 8, h * 0.5);
        snapped = { x: bx, y: by, width: bw, height: bh };
        fgUsable = true;
      }
    }
    box = snapped ?? segmentByLocalContrast(frame, tapAnalysis.x, tapAnalysis.y);
  }

  // Prüfen ob das Objekt im gewählten Rahmen Vordergrund-Anteil hat
  if (fg && !fgUsable) {
    const cxH = (box.x + box.width * 0.5 - shift.dx[frameIdx]) * 0.5;
    const cyH = (box.y + box.height * 0.5 - shift.dy[frameIdx]) * 0.5;
    const rxH = Math.max(2, box.width * 0.25);
    const ryH = Math.max(2, box.height * 0.25);
    let sum = 0;
    let cnt = 0;
    for (let py = Math.max(0, Math.floor(cyH - ryH)); py <= Math.min(ch - 1, Math.ceil(cyH + ryH)); py++) {
      for (let px = Math.max(0, Math.floor(cxH - rxH)); px <= Math.min(cw - 1, Math.ceil(cxH + rxH)); px++) {
        sum += fg[py * cw + px];
        cnt++;
      }
    }
    fgUsable = cnt > 0 && sum / cnt >= 0.28;
  }

  // Diskriminatives Farb-Log-Likelihood-Histogramm (Objekt-Ellipse vs. Umgebungsring)
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  const rx = Math.max(4, box.width * 0.5);
  const ry = Math.max(4, box.height * 0.5);
  const outerRx = Math.max(rx * 2.6, rx + 18);
  const outerRy = Math.max(ry * 2.6, ry + 18);

  const histFg = new Float32Array(COLOR_LUT_SIZE);
  const histBg = new Float32Array(COLOR_LUT_SIZE);
  let fgTot = 0;
  let bgTot = 0;

  const yMin = Math.max(0, Math.floor(cy - outerRy));
  const yMax = Math.min(h - 1, Math.ceil(cy + outerRy));
  const xMin = Math.max(0, Math.floor(cx - outerRx));
  const xMax = Math.min(w - 1, Math.ceil(cx + outerRx));

  for (let py = yMin; py <= yMax; py++) {
    const ny = (py - cy) / ry;
    const row = py * w;
    const crow = (py >> 1) * cw;
    for (let px = xMin; px <= xMax; px++) {
      const nx = (px - cx) / rx;
      const r2 = nx * nx + ny * ny;
      const b = colorBin(y[row + px], cb[crow + (px >> 1)], cr[crow + (px >> 1)]);
      if (r2 <= 1.0) {
        const wgt = 1.2 - 0.4 * r2;
        histFg[b] += wgt;
        fgTot += wgt;
      } else if (r2 >= 1.5 && r2 <= 7.5) {
        histBg[b] += 1;
        bgTot += 1;
      }
    }
  }

  const colorLut = new Float32Array(COLOR_LUT_SIZE);
  const eps = 0.002;
  let klSym = 0;
  if (fgTot > 1 && bgTot > 1) {
    for (let i = 0; i < COLOR_LUT_SIZE; i++) {
      const pf = histFg[i] / fgTot;
      const pb = histBg[i] / bgTot;
      const ll = Math.log((pf + eps) / (pb + eps));
      colorLut[i] = clamp(ll, -3.5, 3.5);
      if (pf > 0.001 || pb > 0.001) {
        klSym += (pf - pb) * ll;
      }
    }
  }
  // KL-Divergenz auf [0, 1] abbilden: ab klSym >= 2.2 ist das Objekt farblich super trennscharf
  const colorQuality = clamp((klSym - 0.35) / 2.2, 0.05, 1);

  // Multi-Kanal-Schablone (Y + Gradientenbetrag |∇Y|)
  const tw = makeOdd(box.width * 1.15, 11, 49);
  const th = makeOdd(box.height * 1.15, 11, 49);
  const grad = computeGradMag(y, w, h);
  const yPatch = new Float32Array(tw * th);
  const gPatch = new Float32Array(tw * th);
  const weights = new Float32Array(tw * th);
  const hw = (tw - 1) * 0.5;
  const hh = (th - 1) * 0.5;

  for (let ty = 0; ty < th; ty++) {
    const sy = cy + ty - hh;
    const ny = (ty - hh) / Math.max(1, ry);
    for (let tx = 0; tx < tw; tx++) {
      const sx = cx + tx - hw;
      const nx = (tx - hw) / Math.max(1, rx);
      const idx = ty * tw + tx;
      yPatch[idx] = sampleBilinear(y, w, h, sx, sy);
      gPatch[idx] = sampleBilinear(grad, w, h, sx, sy);
      const r2 = nx * nx + ny * ny;
      let wt = Math.exp(-0.65 * r2);
      if (r2 > 1.05) wt *= 0.2;
      weights[idx] = wt;
    }
  }

  const anchor = buildTemplate(yPatch, gPatch, tw, th, weights);
  const adapt = buildTemplate(yPatch, gPatch, tw, th, weights);

  return {
    box,
    size: Math.max(box.width, box.height),
    colorLut,
    colorQuality,
    fgUsable,
    anchor,
    adapt,
    refMeanY: frame.meanY || 128,
  };
}
