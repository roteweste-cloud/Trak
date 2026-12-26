/**
 * Stabilisiertes zeitliches Median-Hintergrundmodell, 3-Frame-Bewegungsenergie
 * und automatische Erkennung bewegter Objekte (Auto-Vorschlag für Schritt 2).
 */
import type { MotionProposal, Rect } from '../core/types';
import { clamp, downsampleY2x, sampleBilinear, type VisionFrame } from './frame';

export interface StabilizedBackground {
  cw: number;
  ch: number;
  y: Uint8Array;
  cb: Uint8Array;
  cr: Uint8Array;
  madY: Uint8Array;
  refMeanY: number;
  /** true, wenn genug verschiedene Frames für ein sauberes Hintergrundmodell da waren. */
  valid: boolean;
}

export interface ShiftArrays {
  dx: Float32Array;
  dy: Float32Array;
}

/** Baut ein kamera-stabilisiertes Median-Hintergrundmodell auf halber Analyse-Auflösung (cw × ch). */
export function buildStabilizedBackground(frames: VisionFrame[], shift: ShiftArrays): StabilizedBackground {
  const n = frames.length;
  const cw = frames[0].cw;
  const ch = frames[0].ch;
  const size = cw * ch;

  if (n < 4) {
    return {
      cw,
      ch,
      y: downsampleY2x(frames[0].y, frames[0].w, frames[0].h),
      cb: frames[0].cb.slice(),
      cr: frames[0].cr.slice(),
      madY: new Uint8Array(size).fill(14),
      refMeanY: frames[0].meanY || 128,
      valid: false,
    };
  }

  const sampleCount = Math.min(15, n);
  const idxs: number[] = [];
  for (let s = 0; s < sampleCount; s++) {
    idxs.push(Math.round((s * (n - 1)) / (sampleCount - 1)));
  }

  const refMeanY = frames[idxs[idxs.length >> 1]].meanY || 128;
  const ySamples: Uint8Array[] = [];
  const cbSamples: Uint8Array[] = [];
  const crSamples: Uint8Array[] = [];

  for (const idx of idxs) {
    const f = frames[idx];
    const halfY = downsampleY2x(f.y, f.w, f.h);
    const sx = shift.dx[idx] * 0.5;
    const sy = shift.dy[idx] * 0.5;
    const gain = f.meanY > 5 ? refMeanY / f.meanY : 1;

    const wy = new Uint8Array(size);
    const wcb = new Uint8Array(size);
    const wcr = new Uint8Array(size);

    for (let py = 0; py < ch; py++) {
      for (let px = 0; px < cw; px++) {
        const qx = clamp(px + sx, 0, cw - 1);
        const qy = clamp(py + sy, 0, ch - 1);
        const dst = py * cw + px;
        wy[dst] = clamp(Math.round(sampleBilinear(halfY, cw, ch, qx, qy) * gain), 0, 255);
        wcb[dst] = Math.round(sampleBilinear(f.cb, cw, ch, qx, qy));
        wcr[dst] = Math.round(sampleBilinear(f.cr, cw, ch, qx, qy));
      }
    }
    ySamples.push(wy);
    cbSamples.push(wcb);
    crSamples.push(wcr);
  }

  const bgY = new Uint8Array(size);
  const bgCb = new Uint8Array(size);
  const bgCr = new Uint8Array(size);
  const madY = new Uint8Array(size);
  const buf = new Float32Array(sampleCount);
  const mid = sampleCount >> 1;

  for (let i = 0; i < size; i++) {
    for (let s = 0; s < sampleCount; s++) buf[s] = ySamples[s][i];
    buf.sort();
    const medY = buf[mid];
    bgY[i] = medY;
    for (let s = 0; s < sampleCount; s++) buf[s] = Math.abs(ySamples[s][i] - medY);
    buf.sort();
    madY[i] = clamp(Math.round(buf[mid]), 6, 45);

    for (let s = 0; s < sampleCount; s++) buf[s] = cbSamples[s][i];
    buf.sort();
    bgCb[i] = buf[mid];

    for (let s = 0; s < sampleCount; s++) buf[s] = crSamples[s][i];
    buf.sort();
    bgCr[i] = buf[mid];
  }

  return { cw, ch, y: bgY, cb: bgCb, cr: bgCr, madY, refMeanY, valid: true };
}

/**
 * Berechnet eine saubere Vordergrund-Karte FG_k(x, y) ∈ [0, 1] in STABILISIERTEN
 * Halb-Analyse-Koordinaten (cw × ch). Kombiniert stabilisierte Hintergrunddifferenz
 * (Helligkeit + Farbe Cb/Cr) mit symmetrischer 3-Frame-Bewegungsdifferenz.
 */
export function computeForegroundMap(
  frames: VisionFrame[],
  bg: StabilizedBackground,
  shift: ShiftArrays,
  k: number,
): Float32Array {
  const { cw, ch } = bg;
  const size = cw * ch;
  const fg = new Float32Array(size);
  const f = frames[k];
  const halfY = downsampleY2x(f.y, f.w, f.h);
  const sx = shift.dx[k] * 0.5;
  const sy = shift.dy[k] * 0.5;
  const gain = f.meanY > 5 ? bg.refMeanY / f.meanY : 1;

  // Optionale Nachbar-Frames für 3-Frame-Bewegung (unterdrückt Geisterbilder & Lichtflackern)
  const kPrev = Math.max(0, k - 2);
  const kNext = Math.min(frames.length - 1, k + 2);
  const hasMotion = kPrev !== k && kNext !== k;
  const prevHalf = hasMotion ? downsampleY2x(frames[kPrev].y, f.w, f.h) : null;
  const nextHalf = hasMotion ? downsampleY2x(frames[kNext].y, f.w, f.h) : null;
  const prevSx = shift.dx[kPrev] * 0.5;
  const prevSy = shift.dy[kPrev] * 0.5;
  const nextSx = shift.dx[kNext] * 0.5;
  const nextSy = shift.dy[kNext] * 0.5;
  const prevGain = hasMotion && frames[kPrev].meanY > 5 ? bg.refMeanY / frames[kPrev].meanY : 1;
  const nextGain = hasMotion && frames[kNext].meanY > 5 ? bg.refMeanY / frames[kNext].meanY : 1;

  for (let py = 1; py < ch - 1; py++) {
    const syCur = py + sy;
    if (syCur < 1 || syCur > ch - 2) continue;
    for (let px = 1; px < cw - 1; px++) {
      const sxCur = px + sx;
      if (sxCur < 1 || sxCur > cw - 2) continue;
      const idx = py * cw + px;
      const yCur = sampleBilinear(halfY, cw, ch, sxCur, syCur) * gain;
      const cbCur = sampleBilinear(f.cb, cw, ch, sxCur, syCur);
      const crCur = sampleBilinear(f.cr, cw, ch, sxCur, syCur);

      // 3×3-Nachbarschafts-Minimalabstand gegen Hintergrund: eliminiert Subpixel-Kanten-Halos
      // an scharfen Tafel-/Fenster-/Poster-Rändern bei Freihand-Aufnahmen vollständig!
      let minDy = 255;
      let minColor = 255;
      let maxMad = bg.madY[idx];
      for (let oy = -1; oy <= 1; oy++) {
        const nRow = (py + oy) * cw;
        for (let ox = -1; ox <= 1; ox++) {
          const nIdx = nRow + px + ox;
          const dy = Math.abs(yCur - bg.y[nIdx]);
          if (dy < minDy) minDy = dy;
          const cDist = Math.hypot(cbCur - bg.cb[nIdx], crCur - bg.cr[nIdx]);
          if (cDist < minColor) minColor = cDist;
          if (bg.madY[nIdx] > maxMad) maxMad = bg.madY[nIdx];
        }
      }

      const thrY = Math.max(16, maxMad * 2.8);
      const scoreY = clamp((minDy - thrY * 0.65) / (thrY * 1.4), 0, 1);
      const scoreC = clamp((minColor - 10) / 22, 0, 1);
      let s = Math.max(scoreY, scoreC);

      // Symmetrische 3-Frame-Bewegung (ebenfalls mit 3×3-Toleranz gegen Kanten-Zittern)
      if (hasMotion && prevHalf && nextHalf) {
        let minPrev = 255;
        let minNext = 255;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const yPrev =
              sampleBilinear(prevHalf, cw, ch, clamp(px + ox + prevSx, 0, cw - 1), clamp(py + oy + prevSy, 0, ch - 1)) *
              prevGain;
            const dp = Math.abs(yCur - yPrev);
            if (dp < minPrev) minPrev = dp;
            const yNext =
              sampleBilinear(nextHalf, cw, ch, clamp(px + ox + nextSx, 0, cw - 1), clamp(py + oy + nextSy, 0, ch - 1)) *
              nextGain;
            const dn = Math.abs(yCur - yNext);
            if (dn < minNext) minNext = dn;
          }
        }
        const mDiff = Math.min(minPrev, minNext);
        const scoreM = clamp((mDiff - 13) / 26, 0, 1);
        s = Math.max(s, scoreM * 0.9);
      }

      fg[idx] = s;
    }
  }

  // 3×3 Box-Glättung unterdrückt einzelnes Sensorrauschen
  const smooth = new Float32Array(size);
  for (let py = 1; py < ch - 1; py++) {
    const r0 = (py - 1) * cw;
    const r1 = py * cw;
    const r2 = (py + 1) * cw;
    for (let px = 1; px < cw - 1; px++) {
      smooth[r1 + px] =
        (fg[r0 + px - 1] + fg[r0 + px] + fg[r0 + px + 1] +
          fg[r1 + px - 1] + fg[r1 + px] * 2 + fg[r1 + px + 1] +
          fg[r2 + px - 1] + fg[r2 + px] + fg[r2 + px + 1]) * 0.1;
    }
  }
  return smooth;
}

export interface BlobInfo {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  area: number;
  mass: number;
}

/** Findet zusammenhängende Vordergrund-Blobs in einer FG-Karte (cw × ch). */
export function extractBlobs(fg: Float32Array, cw: number, ch: number, thr = 0.38): BlobInfo[] {
  const seen = new Uint8Array(cw * ch);
  const stack = new Int32Array(cw * ch);
  const blobs: BlobInfo[] = [];
  const maxArea = cw * ch * 0.35;

  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const start = y * cw + x;
      if (seen[start] || fg[start] < thr) continue;
      let sp = 0;
      stack[sp++] = start;
      seen[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      let mass = 0;
      let sumX = 0;
      let sumY = 0;

      while (sp > 0) {
        const cur = stack[--sp];
        const px = cur % cw;
        const py = (cur - px) / cw;
        const w = fg[cur];
        area++;
        mass += w;
        sumX += px * w;
        sumY += py * w;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        if (px > 1) {
          const ni = cur - 1;
          if (!seen[ni] && fg[ni] >= thr) { seen[ni] = 1; stack[sp++] = ni; }
        }
        if (px < cw - 2) {
          const ni = cur + 1;
          if (!seen[ni] && fg[ni] >= thr) { seen[ni] = 1; stack[sp++] = ni; }
        }
        if (py > 1) {
          const ni = cur - cw;
          if (!seen[ni] && fg[ni] >= thr) { seen[ni] = 1; stack[sp++] = ni; }
        }
        if (py < ch - 2) {
          const ni = cur + cw;
          if (!seen[ni] && fg[ni] >= thr) { seen[ni] = 1; stack[sp++] = ni; }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const fillRatio = area / Math.max(1, bw * bh);
      // Hohle Kanten-Säume (niedriger Füllgrad) und riesige Bildflächen verwerfen
      if (area >= 8 && area <= maxArea && mass > 0 && fillRatio >= 0.22 && bw < cw * 0.65 && bh < ch * 0.65) {
        blobs.push({
          minX,
          maxX,
          minY,
          maxY,
          cx: sumX / mass,
          cy: sumY / mass,
          area,
          mass,
        });
      }
    }
  }
  blobs.sort((a, b) => b.mass - a.mass);
  return blobs;
}

/**
 * Findet automatisch die 1–3 plausibelsten bewegten Objekte im Clip
 * und liefert ihre Positionen am Wunschbild `targetFrame` (in Video-Pixeln!).
 */
export function discoverMovingObjects(
  frames: VisionFrame[],
  bg: StabilizedBackground,
  shift: ShiftArrays,
  targetFrame: number,
  analysisScale: number,
): MotionProposal[] {
  if (!bg.valid || frames.length < 4) return [];
  const n = frames.length;
  const samples = Math.min(12, n);
  const sampleFrames: number[] = [];
  for (let i = 0; i < samples; i++) {
    sampleFrames.push(Math.round((i * (n - 1)) / (samples - 1)));
  }

  interface ChainNode {
    frame: number;
    blob: BlobInfo;
  }
  const chains: ChainNode[][] = [];
  const maxJump = Math.hypot(bg.cw, bg.ch) * 0.28;

  for (const fIdx of sampleFrames) {
    const fg = computeForegroundMap(frames, bg, shift, fIdx);
    const blobs = extractBlobs(fg, bg.cw, bg.ch, 0.36).slice(0, 8);
    const usedChains = new Set<number>();

    for (const b of blobs) {
      let bestChain = -1;
      let bestDist = maxJump;
      for (let c = 0; c < chains.length; c++) {
        if (usedChains.has(c)) continue;
        const last = chains[c][chains[c].length - 1];
        const d = Math.hypot(b.cx - last.blob.cx, b.cy - last.blob.cy);
        const areaRatio = Math.max(b.area, last.blob.area) / Math.max(1, Math.min(b.area, last.blob.area));
        if (d < bestDist && areaRatio < 4.5) {
          bestDist = d;
          bestChain = c;
        }
      }
      if (bestChain >= 0) {
        chains[bestChain].push({ frame: fIdx, blob: b });
        usedChains.add(bestChain);
      } else {
        chains.push([{ frame: fIdx, blob: b }]);
      }
    }
  }

  // Ketten nach Bewegungsstrecke, Beständigkeit und Kompaktheit bewerten
  const scored = chains
    .filter((ch) => ch.length >= 3)
    .map((ch) => {
      let travel = 0;
      let avgMass = 0;
      for (let i = 0; i < ch.length; i++) {
        avgMass += ch[i].blob.mass;
        if (i > 0) {
          travel += Math.hypot(ch[i].blob.cx - ch[i - 1].blob.cx, ch[i].blob.cy - ch[i - 1].blob.cy);
        }
      }
      avgMass /= ch.length;
      const coverage = ch.length / samples;
      const moveScore = clamp(travel / (Math.hypot(bg.cw, bg.ch) * 0.15), 0, 1.5);
      const score = coverage * 0.45 + moveScore * 0.4 + clamp(avgMass / 120, 0.05, 0.35);
      return { ch, score, travel };
    })
    .filter((item) => item.travel >= 6)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  // Für jeden Vorschlag Position am Zielbild bestimmen (direkt dort suchen oder nächstgelegenen Frame nehmen)
  const targetFg = computeForegroundMap(frames, bg, shift, targetFrame);
  const targetBlobs = extractBlobs(targetFg, bg.cw, bg.ch, 0.34);
  const halfToVideo = 2 * analysisScale;

  const proposals: MotionProposal[] = [];
  for (let i = 0; i < scored.length; i++) {
    const ch = scored[i].ch;
    // Nächstgelegenen Knoten zum targetFrame suchen
    let nearest = ch[0];
    for (const node of ch) {
      if (Math.abs(node.frame - targetFrame) < Math.abs(nearest.frame - targetFrame)) {
        nearest = node;
      }
    }

    // Versuchen, direkt im targetFrame den passenden Blob zu finden
    let chosenFrame = nearest.frame;
    let chosenBlob = nearest.blob;
    if (targetBlobs.length > 0) {
      let bestB: BlobInfo | null = null;
      let bestD = Math.hypot(bg.cw, bg.ch) * 0.18;
      for (const tb of targetBlobs) {
        const d = Math.hypot(tb.cx - nearest.blob.cx, tb.cy - nearest.blob.cy);
        if (d < bestD) {
          bestD = d;
          bestB = tb;
        }
      }
      if (bestB) {
        chosenFrame = targetFrame;
        chosenBlob = bestB;
      }
    }

    // Zurück in unstabilisierte Video-Pixel umrechnen (für genaues Zeichnen aufs Videobild)
    const camX = shift.dx[chosenFrame];
    const camY = shift.dy[chosenFrame];
    const bw = Math.max(6, chosenBlob.maxX - chosenBlob.minX + 1) * halfToVideo;
    const bh = Math.max(6, chosenBlob.maxY - chosenBlob.minY + 1) * halfToVideo;
    const bx = (chosenBlob.minX * 2 + camX) * analysisScale;
    const by = (chosenBlob.minY * 2 + camY) * analysisScale;
    const box: Rect = { x: bx, y: by, width: bw, height: bh };
    const center = {
      x: (chosenBlob.cx * 2 + camX) * analysisScale,
      y: (chosenBlob.cy * 2 + camY) * analysisScale,
    };

    proposals.push({
      id: i + 1,
      frame: chosenFrame,
      box,
      center,
      score: clamp(scored[i].score, 0, 1),
    });
  }

  return proposals;
}
