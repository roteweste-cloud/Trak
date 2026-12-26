/**
 * Adaptiver 4-Cue-Tracker für echte Schulalltags-Videos:
 *  - Arbeitet in kamera-stabilisierten Koordinaten (immun gegen Handwackeln!)
 *  - Kombiniert:
 *      1. Diskriminative Farbe (rotations-, verformungs- & unschärfeinvariant)
 *      2. Stabilisierter Vordergrund (trägt schnelle Fallbewegungen & graue Wagen)
 *      3. Multi-Kanal-Korrelation (Y + Gradientenbetrag |∇Y|, 0,1-px-Subpixel)
 *      4. 2D-Beschleunigungs-Kalman-Prior (schützt vor baugleichen Ablenkern)
 *  - Bewegungsunschärfe-Schwerpunkt bei gestreckten Streaks (freier Fall bei 30 B/s!)
 *  - Verdeckungs-Überbrückung (bis 0,28 s) mit sauberer Wiederaufnahme
 */
import type { TrackStatus } from '../core/types';
import {
  boxSum,
  buildIntegral,
  clamp,
  computeGradMag,
  downsampleY2x,
  sampleBilinear,
  type VisionFrame,
} from './frame';
import { Kalman1DA } from './kalman2d';
import { computeForegroundMap, type ShiftArrays, type StabilizedBackground } from './motion';
import {
  buildTemplate,
  colorBin,
  type MultiChannelTemplate,
  type ObjectAppearance,
} from './segment';

export interface TrackerStepOut {
  /** Position in UNSTABILISIERTEN Analyse-Pixeln (direkt aufs Originalbild zeichenbar). */
  rawX: number;
  rawY: number;
  /** Position in STABILISIERTEN Analyse-Pixeln (für Physik & Ausreißerprüfung). */
  stabX: number;
  stabY: number;
  status: TrackStatus;
  confidence: number;
  lost: boolean;
}

function parabolaSubpixel(a: number, b: number, c: number): number {
  const denom = a - 2 * b + c;
  if (Math.abs(denom) < 1e-6) return 0;
  return clamp(0.5 * (a - c) / denom, -0.5, 0.5);
}

/** Gewichtete, mittelwertfreie Kreuzkorrelation auf einem Kanal (Y oder |∇Y|). */
function nccPatch(
  img: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  tplW: number,
  tplH: number,
  tplNorm: Float32Array,
  tplMag: number,
  weights: Float32Array,
  weightSum: number,
): number {
  const hw = (tplW - 1) >> 1;
  const hh = (tplH - 1) >> 1;
  const x0 = Math.round(cx) - hw;
  const y0 = Math.round(cy) - hh;
  if (x0 < 0 || y0 < 0 || x0 + tplW > w || y0 + tplH > h) return -1;

  let mean = 0;
  let k = 0;
  for (let ty = 0; ty < tplH; ty++) {
    const row = (y0 + ty) * w + x0;
    for (let tx = 0; tx < tplW; tx++) {
      mean += weights[k] * img[row + tx];
      k++;
    }
  }
  mean /= weightSum;

  let num = 0;
  let den = 0;
  k = 0;
  for (let ty = 0; ty < tplH; ty++) {
    const row = (y0 + ty) * w + x0;
    for (let tx = 0; tx < tplW; tx++) {
      const d = img[row + tx] - mean;
      num += tplNorm[k] * d;
      den += weights[k] * d * d;
      k++;
    }
  }
  const denom = tplMag * Math.sqrt(Math.max(1e-6, den));
  return denom > 1e-6 ? num / denom : 0;
}

/** Kombinierte Y + Gradienten-Korrelation gegen eine Multi-Kanal-Schablone. */
function multiChannelCorr(
  y: Uint8Array,
  grad: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  tpl: MultiChannelTemplate,
): number {
  const cyVal = nccPatch(y, w, h, cx, cy, tpl.w, tpl.h, tpl.yNorm, tpl.yNormMag, tpl.weights, tpl.weightSum);
  const cgVal = nccPatch(grad, w, h, cx, cy, tpl.w, tpl.h, tpl.gNorm, tpl.gNormMag, tpl.weights, tpl.weightSum);
  if (cyVal < -0.9 && cgVal < -0.9) return -1;
  // Gradienten sind 100 % immun gegen Helligkeitsänderungen; Helligkeit liefert glatte Subpixel-Peaks
  return 0.62 * cyVal + 0.38 * cgVal;
}

export class MultiCueTracker {
  private readonly model: ObjectAppearance;
  private readonly kx = new Kalman1DA();
  private readonly ky = new Kalman1DA();
  private readonly bw: number;
  private readonly bh: number;
  private readonly size: number;
  private adapt: MultiChannelTemplate;
  private lastT: number;
  private steps = 0;
  private missSec = 0;
  private fgStreak = 0;
  isLost = false;

  constructor(model: ObjectAppearance, initStabX: number, initStabY: number, t0: number) {
    this.model = model;
    this.adapt = model.adapt;
    this.bw = model.box.width;
    this.bh = model.box.height;
    this.size = Math.max(8, model.size);
    this.lastT = t0;
    this.fgStreak = model.fgUsable ? 3 : 0;

    // Großzügige Anfangs-Unsicherheit für Geschwindigkeit & Beschleunigung (erfasst sofort schnellen Start!)
    const posVar = 0.5;
    const velVar = (this.size * 35) ** 2;
    const accVar = (this.size * 120) ** 2;
    this.kx.init(initStabX, posVar, velVar, accVar);
    this.ky.init(initStabY, posVar, velVar, accVar);
  }

  step(
    frames: VisionFrame[],
    bg: StabilizedBackground,
    shift: ShiftArrays,
    k: number,
    tSec: number,
  ): TrackerStepOut {
    const frame = frames[k];
    const { w, h, cw, ch, y, cb, cr } = frame;
    const camX = shift.dx[k];
    const camY = shift.dy[k];

    let dt = Math.abs(tSec - this.lastT);
    if (!(dt > 1e-4)) dt = 1 / 30;
    this.lastT = tSec;

    // Bei aktiver Verdeckung Beschleunigung dämpfen (verhindert Brems-Drift am Rand eines Hindernisses)
    if (this.missSec > 0) {
      this.kx.x2 *= 0.5;
      this.ky.x2 *= 0.5;
    }

    // Ruck-Rauschen proportional zur Objektgröße
    const jerkSd = Math.max(60, this.size * 24);
    const q = jerkSd * jerkSd;
    this.kx.predict(dt, q);
    this.ky.predict(dt, q);
    this.steps++;

    const px = this.kx.x0;
    const py = this.ky.x0;
    const posSd = Math.sqrt(Math.max(this.kx.p00, this.ky.p00));
    const speedPxPerFrame = Math.hypot(this.kx.x1, this.ky.x1) * dt;
    const diag = Math.hypot(w, h);

    // Adaptiver Suchradius (in Analyse-Pixeln)
    let radius: number;
    if (this.steps <= 3) {
      radius = Math.max(diag * 0.14, this.size * 2.4, 32);
    } else {
      radius = Math.max(this.size * 0.95 + 3.2 * posSd + speedPxPerFrame * 0.65 + 10, 20);
      if (this.missSec > 0) {
        radius *= 1 + Math.min(2.6, this.missSec * 7);
      }
    }
    radius = clamp(radius, 18, diag * 0.38);

    // 1. Stabilisierte Vordergrundkarte berechnen (halbe Auflösung cw × ch)
    const fgMap = bg.valid ? computeForegroundMap(frames, bg, shift, k) : null;

    // 2. Grobsuche im Suchfenster (halbe Auflösung cw × ch) per O(1)-Integralbildern
    const halfPx = px * 0.5;
    const halfPy = py * 0.5;
    const halfRad = radius * 0.5;
    const hbw = Math.max(3, Math.round(this.bw * 0.5));
    const hbh = Math.max(3, Math.round(this.bh * 0.5));
    const hHalfW = hbw >> 1;
    const hHalfH = hbh >> 1;

    const winX0 = clamp(Math.floor(halfPx - halfRad - hHalfW - 2), 0, cw - 1);
    const winY0 = clamp(Math.floor(halfPy - halfRad - hHalfH - 2), 0, ch - 1);
    const winX1 = clamp(Math.ceil(halfPx + halfRad + hHalfW + 2), winX0 + 1, cw);
    const winY1 = clamp(Math.ceil(halfPy + halfRad + hHalfH + 2), winY0 + 1, ch);
    const ww = winX1 - winX0;
    const wh = winY1 - winY0;

    // Farb-Log-Likelihood-Karte & Vordergrund-Karte im Suchfenster aufbauen
    const halfY = downsampleY2x(y, w, h);
    const gain = frame.meanY > 5 ? this.model.refMeanY / frame.meanY : 1;
    const colWin = new Float32Array(ww * wh);
    const fgWin = new Float32Array(ww * wh);
    const lut = this.model.colorLut;

    let maxFgInWin = 0;
    for (let ly = 0; ly < wh; ly++) {
      const syH = winY0 + ly; // stabilisierte Halb-Koordinate
      const rawYH = clamp(Math.round(syH + camY * 0.5), 0, ch - 1);
      const rawRow = rawYH * cw;
      const stabRow = syH * cw;
      const dstRow = ly * ww;
      for (let lx = 0; lx < ww; lx++) {
        const sxH = winX0 + lx;
        const rawXH = clamp(Math.round(sxH + camX * 0.5), 0, cw - 1);
        const rIdx = rawRow + rawXH;
        const yAdj = clamp(Math.round(halfY[rIdx] * gain), 0, 255);
        colWin[dstRow + lx] = lut[colorBin(yAdj, cb[rIdx], cr[rIdx])];
        const fv = fgMap ? fgMap[stabRow + sxH] : 0;
        fgWin[dstRow + lx] = fv;
        if (fv > maxFgInWin) maxFgInWin = fv;
      }
    }

    const colInt = buildIntegral(colWin, ww, wh);
    const fgInt = buildIntegral(fgWin, ww, wh);
    const areaBox = Math.max(1, hbw * hbh);
    const fgAvailable = fgMap !== null && maxFgInWin >= 0.32 && (this.fgStreak > 0 || this.model.fgUsable);

    // Grob-Score-Karte über alle Box-Mitten im Suchfenster
    const nx = Math.max(1, ww - hbw + 1);
    const ny = Math.max(1, wh - hbh + 1);
    const coarseScore = new Float32Array(nx * ny).fill(-10);
    const r2Max = (halfRad + 2) * (halfRad + 2);
    const gateH = Math.max(6, halfRad * 0.65);

    const wColCoarse = this.model.colorQuality * (fgAvailable ? 0.55 : 0.85);
    const wFgCoarse = fgAvailable ? 0.65 : 0;
    const wKinCoarse = this.steps > 2 ? 0.28 : 0.08;

    for (let j = 0; j < ny; j++) {
      const cyH = winY0 + j + hHalfH;
      const dy = cyH - halfPy;
      for (let i = 0; i < nx; i++) {
        const cxH = winX0 + i + hHalfW;
        const dx = cxH - halfPx;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2Max) continue;
        const cMean = boxSum(colInt, ww, i, j, i + hbw, j + hbh) / areaBox;
        const cNorm = clamp((cMean + 0.5) / 2.6, -0.5, 1.2);
        const fMean = fgAvailable ? boxSum(fgInt, ww, i, j, i + hbw, j + hbh) / areaBox : 0;
        const kin = Math.exp(-0.5 * d2 / (gateH * gateH));
        coarseScore[j * nx + i] = wColCoarse * cNorm + wFgCoarse * fMean + wKinCoarse * kin;
      }
    }

    // Top-Peaks aus der Grobkarte ziehen (mit Mindestabstand)
    const rawPeaks: { stabX: number; stabY: number; coarse: number; col: number; fg: number }[] = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const sc = coarseScore[j * nx + i];
        if (sc <= -5) continue;
        let isMax = true;
        for (let dj = -1; dj <= 1 && isMax; dj++) {
          for (let di = -1; di <= 1; di++) {
            if (!di && !dj) continue;
            const ii = i + di;
            const jj = j + dj;
            if (ii >= 0 && jj >= 0 && ii < nx && jj < ny && coarseScore[jj * nx + ii] > sc) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) {
          const cMean = boxSum(colInt, ww, i, j, i + hbw, j + hbh) / areaBox;
          const fMean = fgAvailable ? boxSum(fgInt, ww, i, j, i + hbw, j + hbh) / areaBox : 0;
          rawPeaks.push({
            stabX: (winX0 + i + hHalfW + 0.5) * 2,
            stabY: (winY0 + j + hHalfH + 0.5) * 2,
            coarse: sc,
            col: clamp((cMean + 0.5) / 2.6, -0.5, 1.2),
            fg: fMean,
          });
        }
      }
    }
    rawPeaks.sort((a, b) => b.coarse - a.coarse);

    const minSep = Math.max(6, this.size * 0.45);
    const candidates: typeof rawPeaks = [];
    for (const p of rawPeaks) {
      if (candidates.length >= 5) break;
      if (candidates.every((c) => Math.hypot(c.stabX - p.stabX, c.stabY - p.stabY) >= minSep)) {
        candidates.push(p);
      }
    }

    // Immer auch die Kalman-Vorhersage als direkten Kandidaten prüfen (wichtig für kontrastarme/statische Objekte!)
    const predStabX = clamp(px, 2, w - 3);
    const predStabY = clamp(py, 2, h - 3);
    if (candidates.every((c) => Math.hypot(c.stabX - predStabX, c.stabY - predStabY) > 4)) {
      candidates.push({ stabX: predStabX, stabY: predStabY, coarse: 0, col: 0, fg: 0 });
    }

    // Wenn Farbe schwach & kein FG: grobes Raster über Suchfenster für reine Korrelation hinzufügen
    if (this.model.colorQuality < 0.3 && !fgAvailable && candidates.length < 6) {
      const stepG = Math.max(6, Math.round(this.size * 0.45));
      for (let oy = -radius * 0.7; oy <= radius * 0.7; oy += stepG) {
        for (let ox = -radius * 0.7; ox <= radius * 0.7; ox += stepG) {
          if (ox * ox + oy * oy > radius * radius) continue;
          const cx = clamp(px + ox, 3, w - 4);
          const cy = clamp(py + oy, 3, h - 4);
          if (candidates.every((c) => Math.hypot(c.stabX - cx, c.stabY - cy) >= stepG * 0.7)) {
            candidates.push({ stabX: cx, stabY: cy, coarse: -0.2, col: 0, fg: 0 });
          }
        }
      }
    }

    // 3. Feinsuche & Multi-Cue-Bewertung auf voller Analyse-Auflösung
    const grad = computeGradMag(y, w, h);
    const gateFull = Math.max(10, this.size * 0.65 + 3.2 * posSd + speedPxPerFrame * 0.35 + 4);

    interface EvalCand {
      stabX: number;
      stabY: number;
      corr: number;
      anchorCorr: number;
      colorScore: number;
      fgScore: number;
      fgCentroidX: number;
      fgCentroidY: number;
      fgMass: number;
      totalScore: number;
    }

    const evaluated: EvalCand[] = [];

    for (const cand of candidates) {
      // Lokales 5×5-Feingitter (±2 px) um den Kandidaten mit Multi-Kanal-Korrelation
      const baseRawX = Math.round(cand.stabX + camX);
      const baseRawY = Math.round(cand.stabY + camY);
      const R = 2;
      const gridSize = 2 * R + 1;
      const grid = new Float32Array(gridSize * gridSize).fill(-1);
      let bestC = -1;
      let bx = 0;
      let by = 0;

      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const val = multiChannelCorr(y, grad, w, h, baseRawX + dx, baseRawY + dy, this.adapt);
          grid[(dy + R) * gridSize + (dx + R)] = val;
          if (val > bestC) {
            bestC = val;
            bx = dx;
            by = dy;
          }
        }
      }

      let subX = 0;
      let subY = 0;
      if (bestC > 0.15) {
        if (bx > -R && bx < R) {
          subX = parabolaSubpixel(
            grid[(by + R) * gridSize + (bx - 1 + R)],
            bestC,
            grid[(by + R) * gridSize + (bx + 1 + R)],
          );
        }
        if (by > -R && by < R) {
          subY = parabolaSubpixel(
            grid[(by - 1 + R) * gridSize + (bx + R)],
            bestC,
            grid[(by + 1 + R) * gridSize + (bx + R)],
          );
        }
      }

      const corrStabX = baseRawX + bx + subX - camX;
      const corrStabY = baseRawY + by + subY - camY;
      const anchorCorr = multiChannelCorr(
        y,
        grad,
        w,
        h,
        baseRawX + bx,
        baseRawY + by,
        this.model.anchor,
      );
      const effCorr = Math.max(bestC, anchorCorr * 0.96);

      // Vordergrund-Schwerpunkt rund um diesen Kandidaten (entscheidend bei Bewegungsunschärfe & Rotation!)
      let fgMass = 0;
      let fgLin = 0;
      let fgSumX = 0;
      let fgSumY = 0;
      let fgCnt = 0;
      let fgCentroidX = cand.stabX;
      let fgCentroidY = cand.stabY;

      if (fgMap) {
        const stretchX = clamp(Math.abs(this.kx.x1 * dt) * 0.35, 0, this.bw * 0.8);
        const stretchY = clamp(Math.abs(this.ky.x1 * dt) * 0.35, 0, this.bh * 0.8);
        const rxH = Math.max(3, Math.ceil((this.bw * 0.65 + stretchX) * 0.5));
        const ryH = Math.max(3, Math.ceil((this.bh * 0.65 + stretchY) * 0.5));
        const cXH = Math.round(cand.stabX * 0.5);
        const cYH = Math.round(cand.stabY * 0.5);
        for (let gy = Math.max(0, cYH - ryH); gy <= Math.min(ch - 1, cYH + ryH); gy++) {
          const row = gy * cw;
          for (let gx = Math.max(0, cXH - rxH); gx <= Math.min(cw - 1, cXH + rxH); gx++) {
            const v = fgMap[row + gx];
            fgCnt++;
            if (v > 0.22) {
              const wt = v * v;
              fgMass += wt;
              fgLin += v;
              fgSumX += (gx * 2 + 0.5) * wt;
              fgSumY += (gy * 2 + 0.5) * wt;
            }
          }
        }
        if (fgMass > 0.8) {
          fgCentroidX = fgSumX / fgMass;
          fgCentroidY = fgSumY / fgMass;
        }
      }
      const fgScore = fgCnt > 0 ? clamp(fgLin / Math.max(1, hbw * hbh * 0.52), 0, 1) : 0;

      // Farb-Score genau an der Position prüfen
      let colSum = 0;
      let colCnt = 0;
      const crx = Math.max(2, Math.round(this.bw * 0.35));
      const cry = Math.max(2, Math.round(this.bh * 0.35));
      const evalRawX = Math.round((effCorr > 0.5 ? corrStabX : fgCentroidX) + camX);
      const evalRawY = Math.round((effCorr > 0.5 ? corrStabY : fgCentroidY) + camY);
      for (let dy = -cry; dy <= cry; dy += 2) {
        const py2 = clamp(evalRawY + dy, 0, h - 1);
        const rRow = py2 * w;
        const cRow = (py2 >> 1) * cw;
        for (let dx = -crx; dx <= crx; dx += 2) {
          const px2 = clamp(evalRawX + dx, 0, w - 1);
          const yAdj = clamp(Math.round(y[rRow + px2] * gain), 0, 255);
          colSum += lut[colorBin(yAdj, cb[cRow + (px2 >> 1)], cr[cRow + (px2 >> 1)])];
          colCnt++;
        }
      }
      const colorScore = colCnt > 0 ? clamp((colSum / colCnt + 0.3) / 2.5, -0.3, 1.1) : 0;

      // Positionswahl: bei scharfer Korrelation Subpixel-Schablone; nur bei Unschärfe/Rotation Richtung FG-Schwerpunkt!
      let finalX = corrStabX;
      let finalY = corrStabY;
      if (fgMass > 1.2 && fgScore >= 0.28 && effCorr < 0.64) {
        if (effCorr < 0.42) {
          finalX = fgCentroidX;
          finalY = fgCentroidY;
        } else {
          const alpha = (0.64 - effCorr) / (0.64 - 0.42);
          finalX = corrStabX * (1 - alpha) + fgCentroidX * alpha;
          finalY = corrStabY * (1 - alpha) + fgCentroidY * alpha;
        }
      } else if (effCorr < 0.25) {
        finalX = cand.stabX;
        finalY = cand.stabY;
      }

      // Selbst-kalibrierte 4-Cue-Gesamtbewertung
      const dist = Math.hypot(finalX - px, finalY - py) / gateFull;
      // Bei extrem sicherem Erscheinungstreffer (z. B. nach plötzlichem Stoß/Abprall) Trägheitsstrafe abschwächen
      const strongVisualLock = effCorr >= 0.78 && colorScore >= 0.45;
      const kinWeight = this.steps > 2 ? (strongVisualLock ? 0.06 : 0.20) : 0.04;
      const kinPenalty = kinWeight * Math.min(1.5, dist * dist);

      const wCorr = effCorr >= 0.45 ? 0.55 : 0.30;
      const wCol = 0.42 * this.model.colorQuality;
      const wFg = fgAvailable ? 0.45 : 0.0;
      const wNorm = Math.max(0.5, wCorr + wCol + wFg);

      const appearanceScore =
        (wCorr * clamp(effCorr, 0, 1) + wCol * clamp(colorScore, 0, 1) + wFg * clamp(fgScore, 0, 1)) / wNorm;

      // Extra-Bonus wenn Farbe + Vordergrund gemeinsam glänzen (typisch bei rotierendem/verschmiertem Ball!)
      const motionColorSynergy = fgAvailable && fgScore > 0.35 && colorScore > 0.45 ? 0.14 : 0;
      const totalScore = appearanceScore + motionColorSynergy - kinPenalty;

      evaluated.push({
        stabX: finalX,
        stabY: finalY,
        corr: effCorr,
        anchorCorr,
        colorScore,
        fgScore,
        fgCentroidX,
        fgCentroidY,
        fgMass,
        totalScore,
      });
    }

    evaluated.sort((a, b) => b.totalScore - a.totalScore);
    const best = evaluated[0];
    const second = evaluated.find((c) => Math.hypot(c.stabX - best.stabX, c.stabY - best.stabY) > this.size * 0.55);

    const missing = this.missSec > 0;
    // Akzeptanzkriterium: entweder starke Korrelation ODER starkes Farbe+FG-Signal ODER starker FG-Streak
    const strongCorr = best && best.corr >= (missing ? 0.54 : 0.40);
    const strongMotionColor = best && best.fgScore >= (missing ? 0.36 : 0.26) && best.colorScore >= (missing ? 0.42 : 0.30);
    const strongFgOnly = best && fgAvailable && best.fgScore >= (missing ? 0.52 : 0.40) && best.totalScore >= (missing ? 0.32 : 0.26);
    const strongColorOnly = best && this.model.colorQuality >= 0.50 && best.colorScore >= (missing ? 0.56 : 0.46) && best.corr >= (missing ? 0.28 : 0.18);
    const accept = !!best && best.totalScore >= (missing ? 0.30 : 0.19) && (strongCorr || strongMotionColor || strongFgOnly || strongColorOnly);

    if (!accept) {
      this.missSec += dt;
      const lost = this.missSec > 0.45;
      if (lost) this.isLost = true;
      return {
        rawX: px + camX,
        rawY: py + camY,
        stabX: px,
        stabY: py,
        status: lost ? 'lost' : 'predicted',
        confidence: 0,
        lost,
      };
    }

    // Gültiger Treffer: Kalman-Filter aktualisieren
    const conf = clamp(best.totalScore * 1.15, 0.1, 1);
    const measSigma = best.corr >= 0.72 ? 0.7 : best.fgScore >= 0.35 ? 1.5 : 2.2;
    const measVar = measSigma * measSigma;
    const mahal = Math.sqrt(this.kx.innovationSq(best.stabX, measVar) + this.ky.innovationSq(best.stabY, measVar));

    this.kx.update(best.stabX, measVar);
    this.ky.update(best.stabY, measVar);

    if (best.fgScore >= 0.25) this.fgStreak = Math.min(10, this.fgStreak + 1);
    else this.fgStreak = Math.max(0, this.fgStreak - 1);

    const dominance = second ? best.totalScore - second.totalScore : 0.35;
    let status: TrackStatus = 'ok';
    const settled = this.steps > 4;
    const suspiciousJump = settled && mahal > 7.5 && best.corr < 0.80;
    const ambiguous = dominance < 0.05 && best.corr < 0.72;
    if (missing || suspiciousJump || ambiguous || conf < 0.38) {
      status = 'uncertain';
    }
    this.missSec = 0;

    // Adaptive Schablone nur bei sehr klarem Treffer behutsam nachführen (verhindert Drift!)
    if (status === 'ok' && best.corr >= 0.78 && best.anchorCorr >= 0.58 && this.steps > 3) {
      this.updateAdaptiveTemplate(frame, grad, best.stabX + camX, best.stabY + camY);
    }

    return {
      rawX: best.stabX + camX,
      rawY: best.stabY + camY,
      stabX: best.stabX,
      stabY: best.stabY,
      status,
      confidence: conf,
      lost: false,
    };
  }

  private updateAdaptiveTemplate(frame: VisionFrame, grad: Uint8Array, rawX: number, rawY: number): void {
    const tpl = this.adapt;
    const { w, h, y } = frame;
    const hw = (tpl.w - 1) * 0.5;
    const hh = (tpl.h - 1) * 0.5;
    if (rawX - hw < 1 || rawY - hh < 1 || rawX + hw >= w - 1 || rawY + hh >= h - 1) return;

    const alpha = 0.08;
    const yMix = new Float32Array(tpl.w * tpl.h);
    const gMix = new Float32Array(tpl.w * tpl.h);
    let idx = 0;
    for (let ty = 0; ty < tpl.h; ty++) {
      const sy = rawY + ty - hh;
      for (let tx = 0; tx < tpl.w; tx++) {
        const sx = rawX + tx - hw;
        const ny = sampleBilinear(y, w, h, sx, sy);
        const ng = sampleBilinear(grad, w, h, sx, sy);
        yMix[idx] = (1 - alpha) * tpl.yRaw[idx] + alpha * ny;
        gMix[idx] = (1 - alpha) * tpl.gRaw[idx] + alpha * ng;
        idx++;
      }
    }
    this.adapt = buildTemplate(yMix, gMix, tpl.w, tpl.h, tpl.weights);
  }
}
