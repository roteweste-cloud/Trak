/**
 * Kamera-Stabilisierung (Handwackel-Ausgleich) für iPad-Freihandaufnahmen.
 *
 * Zerlegt jedes Bild in ein 5×4-Gitter (20 Kacheln), sucht pro Kachel die stärkste
 * Hintergrund-Struktur und bestimmt per 2-stufigem Lucas-Kanade die Bildverschiebung
 * (dx, dy) zum Vorgängerbild. Ein robuster Konsens (RANSAC/getrimmter Median) verwirft
 * Kacheln, die auf dem bewegten Versuchsobjekt liegen, automatisch als Ausreißer.
 */
import type { CameraShift } from '../core/types';
import { clamp, downsampleY2x, sampleBilinear, type VisionFrame } from './frame';

interface PatchFeature {
  x: number;
  y: number;
  score: number;
}

/** Findet pro Kachel das Pixel mit der stärksten 2D-Eckstruktur (min. Eigenwert der Strukturmatrix). */
function pickTileFeatures(y: Uint8Array, w: number, h: number, cols = 5, rows = 4): PatchFeature[] {
  const out: PatchFeature[] = [];
  const margin = 10;
  const usableW = w - margin * 2;
  const usableH = h - margin * 2;
  if (usableW < cols * 8 || usableH < rows * 8) return out;
  const tw = usableW / cols;
  const th = usableH / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = Math.round(margin + c * tw);
      const y0 = Math.round(margin + r * th);
      const x1 = Math.round(margin + (c + 1) * tw) - 2;
      const y1 = Math.round(margin + (r + 1) * th) - 2;
      let bestScore = 0;
      let bx = (x0 + x1) >> 1;
      let by = (y0 + y1) >> 1;

      for (let py = y0 + 2; py < y1 - 2; py += 3) {
        for (let px = x0 + 2; px < x1 - 2; px += 3) {
          let sxx = 0;
          let syy = 0;
          let sxy = 0;
          for (let dy = -2; dy <= 2; dy += 2) {
            const row = (py + dy) * w;
            for (let dx = -2; dx <= 2; dx += 2) {
              const i = row + px + dx;
              const gx = (y[i + 1] - y[i - 1]) * 0.5;
              const gy = (y[i + w] - y[i - w]) * 0.5;
              sxx += gx * gx;
              syy += gy * gy;
              sxy += gx * gy;
            }
          }
          // Näherung für kleineren Eigenwert (Shi-Tomasi): garantiert 2D-Textur statt nur 1D-Kante
          const tr = sxx + syy;
          const det = sxx * syy - sxy * sxy;
          const disc = Math.sqrt(Math.max(0, tr * tr * 0.25 - det));
          const minEig = tr * 0.5 - disc;
          if (minEig > bestScore) {
            bestScore = minEig;
            bx = px;
            by = py;
          }
        }
      }
      // Nur Kacheln mit echter Textur aufnehmen (schützt vor Drift auf rein weißer Wand)
      if (bestScore >= 120) {
        out.push({ x: bx, y: by, score: bestScore });
      }
    }
  }
  return out;
}

/** Einzel-Stufen Lucas-Kanade-Translation für ein Fenster um (fx, fy). */
function lkStep(
  prev: Uint8Array,
  curr: Uint8Array,
  w: number,
  h: number,
  fx: number,
  fy: number,
  initDx: number,
  initDy: number,
  halfWin: number,
  iters: number,
): { dx: number; dy: number; ok: boolean } {
  // Strukturmatrix aus dem Vorgängerbild einmalig aufbauen
  let gxx = 0;
  let gyy = 0;
  let gxy = 0;
  const side = halfWin * 2 + 1;
  const tpl = new Float32Array(side * side);
  const gxBuf = new Float32Array(side * side);
  const gyBuf = new Float32Array(side * side);

  if (fx - halfWin - 1 < 0 || fy - halfWin - 1 < 0 || fx + halfWin + 1 >= w || fy + halfWin + 1 >= h) {
    return { dx: initDx, dy: initDy, ok: false };
  }

  let k = 0;
  for (let dy = -halfWin; dy <= halfWin; dy++) {
    const py = fy + dy;
    for (let dx = -halfWin; dx <= halfWin; dx++) {
      const px = fx + dx;
      const v = sampleBilinear(prev, w, h, px, py);
      const gx = (sampleBilinear(prev, w, h, px + 1, py) - sampleBilinear(prev, w, h, px - 1, py)) * 0.5;
      const gy = (sampleBilinear(prev, w, h, px, py + 1) - sampleBilinear(prev, w, h, px, py - 1)) * 0.5;
      tpl[k] = v;
      gxBuf[k] = gx;
      gyBuf[k] = gy;
      gxx += gx * gx;
      gyy += gy * gy;
      gxy += gx * gy;
      k++;
    }
  }

  const det = gxx * gyy - gxy * gxy;
  if (det < 1e3) return { dx: initDx, dy: initDy, ok: false };
  const invDet = 1 / det;

  let ux = initDx;
  let uy = initDy;
  let residual = 0;

  for (let it = 0; it < iters; it++) {
    let bx = 0;
    let by = 0;
    let errSum = 0;
    const cx0 = fx + ux;
    const cy0 = fy + uy;
    if (cx0 - halfWin < 1 || cy0 - halfWin < 1 || cx0 + halfWin >= w - 1 || cy0 + halfWin >= h - 1) {
      return { dx: ux, dy: uy, ok: false };
    }
    let idx = 0;
    for (let dy = -halfWin; dy <= halfWin; dy++) {
      for (let dx = -halfWin; dx <= halfWin; dx++) {
        const diff = tpl[idx] - sampleBilinear(curr, w, h, cx0 + dx, cy0 + dy);
        bx += diff * gxBuf[idx];
        by += diff * gyBuf[idx];
        errSum += Math.abs(diff);
        idx++;
      }
    }
    const stepX = (gyy * bx - gxy * by) * invDet;
    const stepY = (-gxy * bx + gxx * by) * invDet;
    ux += clamp(stepX, -4, 4);
    uy += clamp(stepY, -4, 4);
    residual = errSum / tpl.length;
    if (Math.abs(stepX) < 0.03 && Math.abs(stepY) < 0.03) break;
  }

  return { dx: ux, dy: uy, ok: residual < 28 };
}

/** Robuster RANSAC-Konsens über alle Kachel-Verschiebungen (verwirft bewegte Vordergrund-Objekte). */
function robustTranslation(samples: { dx: number; dy: number }[]): { dx: number; dy: number; inliers: number } {
  const n = samples.length;
  if (n < 4) return { dx: 0, dy: 0, inliers: 0 };

  let bestCount = -1;
  let bestErr = Infinity;
  let bestIdx = 0;
  const thr2 = 1.25 * 1.25;

  for (let i = 0; i < n; i++) {
    const sx = samples[i].dx;
    const sy = samples[i].dy;
    let count = 0;
    let err = 0;
    for (let j = 0; j < n; j++) {
      const ex = samples[j].dx - sx;
      const ey = samples[j].dy - sy;
      const d2 = ex * ex + ey * ey;
      if (d2 <= thr2) {
        count++;
        err += d2;
      }
    }
    if (count > bestCount || (count === bestCount && err < bestErr)) {
      bestCount = count;
      bestErr = err;
      bestIdx = i;
    }
  }

  if (bestCount < Math.max(4, Math.ceil(n * 0.35))) {
    return { dx: 0, dy: 0, inliers: bestCount };
  }

  // Mittelwert über alle Inlier
  const ref = samples[bestIdx];
  let sumX = 0;
  let sumY = 0;
  let c = 0;
  for (let j = 0; j < n; j++) {
    const ex = samples[j].dx - ref.dx;
    const ey = samples[j].dy - ref.dy;
    if (ex * ex + ey * ey <= thr2) {
      sumX += samples[j].dx;
      sumY += samples[j].dy;
      c++;
    }
  }
  return { dx: sumX / c, dy: sumY / c, inliers: c };
}

/**
 * Schätzt die globale Kameraverschiebung (dx[k], dy[k]) relativ zu Frame 0
 * in Analyse-Pixeln (Konvention: ein stationärer Hintergrundpunkt wandert von
 * (x0, y0) in Frame 0 nach (x0 + dx[k], y0 + dy[k]) in Frame k).
 */
export function estimateCameraShift(frames: VisionFrame[]): {
  shiftAnalysis: { dx: Float32Array; dy: Float32Array };
  shiftVideo: CameraShift;
} {
  const n = frames.length;
  const dx = new Float32Array(n);
  const dy = new Float32Array(n);
  if (n < 2) {
    return {
      shiftAnalysis: { dx, dy },
      shiftVideo: { dx: new Float32Array(n), dy: new Float32Array(n), maxPanFraction: 0, panWarning: false },
    };
  }

  const w = frames[0].w;
  const h = frames[0].h;
  const cw = w >> 1;
  const ch = h >> 1;

  let prevHalf = downsampleY2x(frames[0].y, w, h);
  let cumX = 0;
  let cumY = 0;
  let maxDist = 0;

  for (let k = 1; k < n; k++) {
    const prev = frames[k - 1];
    const curr = frames[k];
    const currHalf = downsampleY2x(curr.y, w, h);

    // Helligkeitsausgleich bei Belichtungsflackern nur für die Differenz
    const gain = prev.meanY > 5 && curr.meanY > 5 ? prev.meanY / curr.meanY : 1;
    let currAdj = curr.y;
    let currHalfAdj = currHalf;
    if (Math.abs(gain - 1) > 0.04) {
      currAdj = new Uint8Array(curr.y.length);
      for (let i = 0; i < curr.y.length; i++) currAdj[i] = clamp(Math.round(curr.y[i] * gain), 0, 255);
      currHalfAdj = downsampleY2x(currAdj, w, h);
    }

    const feats = pickTileFeatures(prev.y, w, h, 5, 4);
    const matches: { dx: number; dy: number }[] = [];

    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      // Grobsuche auf halber Auflösung (deckt bis ±18 Analyse-Pixel pro Frame ab)
      const coarse = lkStep(prevHalf, currHalfAdj, cw, ch, f.x * 0.5, f.y * 0.5, 0, 0, 4, 4);
      if (!coarse.ok) continue;
      // Feinsuche auf voller Analyse-Auflösung
      const fine = lkStep(prev.y, currAdj, w, h, f.x, f.y, coarse.dx * 2, coarse.dy * 2, 5, 4);
      if (!fine.ok) continue;
      if (Math.abs(fine.dx) <= 22 && Math.abs(fine.dy) <= 22) {
        matches.push({ dx: fine.dx, dy: fine.dy });
      }
    }

    const step = robustTranslation(matches);
    // Winziges Rauschen unter 0,04 px glätten, echte Wackler sofort übernehmen
    const sdx = Math.abs(step.dx) < 0.03 ? 0 : step.dx;
    const sdy = Math.abs(step.dy) < 0.03 ? 0 : step.dy;
    cumX += sdx;
    cumY += sdy;
    dx[k] = cumX;
    dy[k] = cumY;
    const dist = Math.hypot(cumX, cumY);
    if (dist > maxDist) maxDist = dist;

    prevHalf = currHalf;
  }

  const maxPanFraction = maxDist / Math.max(1, w);
  const panWarning = maxPanFraction > 0.15;

  return {
    shiftAnalysis: { dx, dy },
    shiftVideo: {
      dx: dx.slice(),
      dy: dy.slice(),
      maxPanFraction,
      panWarning,
    },
  };
}
