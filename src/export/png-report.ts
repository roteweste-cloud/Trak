/**
 * 1-Klick-Ergebnisbild (PNG, 1600×1000) für den Schulalltag auf dem iPad:
 * Links das Stroboskop-Videobild mit Maßstab, rechts das Diagramm mit Fit / Steigungsdreieck
 * und großem Klartext-Ergebniskasten. Ideal für Fotos, AirDrop, GoodNotes & Aufgaben-Abgabe.
 */
import type {
  Calibration,
  ClipFrames,
  DataSeries,
  FitResult,
  SlopeTriangle,
  Track,
} from '../core/types';
import { computeSlopeReadout, formatDe, formatSmart, hasValidScale } from '../physics';

export interface ReportOptions {
  title: string;
  clip: ClipFrames;
  frameImage: HTMLImageElement | null;
  tracks: Track[];
  calibration: Calibration;
  series: DataSeries[];
  xColId: string;
  yColId: string;
  fit: FitResult | null;
  slope: SlopeTriangle | null;
}

function niceTicks(lo: number, hi: number, target = 6): number[] {
  const span = Math.max(1e-9, hi - lo);
  const raw = span / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10) * mag;
  const start = Math.ceil(lo / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
    if (ticks.length > 20) break;
  }
  return ticks;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function renderReportPng(opts: ReportOptions): Promise<Blob> {
  const W = 1600;
  const H = 1000;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  try {
    // Hintergrund
    ctx.fillStyle = '#f6f8fb';
    ctx.fillRect(0, 0, W, H);

    // Kopfzeile
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 34px system-ui, -apple-system, sans-serif';
    ctx.fillText(opts.title || 'Trak – Videoanalyse', 48, 62);

    const dateStr = new Date().toLocaleDateString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const metaStr = `${dateStr}  ·  ${opts.clip.count} Bilder (${formatDe(opts.clip.effectiveFps, 0)} B/s)${
      hasValidScale(opts.calibration) ? `  ·  Maßstab ${formatSmart(opts.calibration.lengthM, 3)} m` : '  ·  ohne Maßstab'
    }`;
    ctx.fillStyle = '#475569';
    ctx.font = '500 20px system-ui, -apple-system, sans-serif';
    ctx.fillText(metaStr, 48, 96);

    // Linke Karte: Stroboskop-Videobild
    const leftX = 48;
    const topY = 124;
    const leftW = 720;
    const cardH = 824;

    roundRect(ctx, leftX, topY, leftW, cardH, 20);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#dbe3ee';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 22px system-ui, -apple-system, sans-serif';
    ctx.fillText('Bewegungsspur (Stroboskop)', leftX + 24, topY + 42);

    const stageX = leftX + 20;
    const stageY = topY + 62;
    const stageW = leftW - 40;
    const stageH = cardH - 86;

    roundRect(ctx, stageX, stageY, stageW, stageH, 14);
    ctx.save();
    ctx.clip();
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(stageX, stageY, stageW, stageH);

    const vw = opts.clip.width;
    const vh = opts.clip.height;
    const scale = Math.min(stageW / vw, stageH / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const ox = stageX + (stageW - drawW) * 0.5;
    const oy = stageY + (stageH - drawH) * 0.5;
    const toStage = (x: number, y: number) => ({ x: ox + x * scale, y: oy + y * scale });

    if (opts.frameImage) {
      ctx.drawImage(opts.frameImage, ox, oy, drawW, drawH);
    }

    // Maßstab einzeichnen
    if (hasValidScale(opts.calibration)) {
      const a = toStage(opts.calibration.p1.x, opts.calibration.p1.y);
      const b = toStage(opts.calibration.p2.x, opts.calibration.p2.y);
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 18px system-ui, -apple-system, sans-serif';
      const lbl = `${formatSmart(opts.calibration.lengthM, 3)} m`;
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5 - 14;
      const lw = ctx.measureText(lbl).width + 16;
      roundRect(ctx, mx - lw / 2, my - 18, lw, 28, 8);
      ctx.fillStyle = 'rgba(15,23,42,0.85)';
      ctx.fill();
      ctx.fillStyle = '#93c5fd';
      ctx.textAlign = 'center';
      ctx.fillText(lbl, mx, my + 2);
      ctx.textAlign = 'left';
    }

    // Stroboskop-Spuren einzeichnen
    for (const tr of opts.tracks) {
      const pts = tr.points.filter((p): p is NonNullable<typeof p> => !!p && p.status !== 'lost');
      if (pts.length > 1) {
        ctx.strokeStyle = tr.color + 'cc';
        ctx.lineWidth = 3;
        ctx.beginPath();
        pts.forEach((p, idx) => {
          const s = toStage(p.x, p.y);
          if (idx === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.stroke();
      }
      const step = Math.max(1, Math.ceil(pts.length / 45));
      pts.forEach((p, idx) => {
        if (idx % step !== 0 && idx !== pts.length - 1) return;
        const s = toStage(p.x, p.y);
        ctx.fillStyle = p.status === 'uncertain' ? '#f59e0b' : tr.color;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }
    ctx.restore();

    // Rechte Karte: Diagramm + Ergebniskasten
    const rightX = leftX + leftW + 28;
    const rightW = W - rightX - 48;
    roundRect(ctx, rightX, topY, rightW, cardH, 20);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#dbe3ee';
    ctx.lineWidth = 2;
    ctx.stroke();

    const first = opts.series[0];
    const xCol = first?.columns[opts.xColId];
    const yCol = first?.columns[opts.yColId];

    if (xCol && yCol) {
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 22px system-ui, -apple-system, sans-serif';
      ctx.fillText(`${xCol.shortLabel}-${yCol.shortLabel}-Diagramm (${yCol.label} gegen ${xCol.label})`, rightX + 24, topY + 42);

      const hasBox = !!(opts.fit || opts.slope);
      const plotX = rightX + 86;
      const plotY = topY + 72;
      const plotW = rightW - 116;
      const plotH = hasBox ? cardH - 255 : cardH - 140;

      // Wertebereich bestimmen
      let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
      for (const s of opts.series) {
        const cx = s.columns[opts.xColId];
        const cy = s.columns[opts.yColId];
        if (!cx || !cy) continue;
        for (let i = 0; i < cx.values.length; i++) {
          const xv = cx.values[i];
          const yv = cy.values[i];
          if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
          if (xv < xMin) xMin = xv;
          if (xv > xMax) xMax = xv;
          if (yv < yMin) yMin = yv;
          if (yv > yMax) yMax = yv;
        }
      }
      if (!Number.isFinite(xMin)) {
        xMin = 0; xMax = 1; yMin = 0; yMax = 1;
      }
      const xPad = Math.max(1e-4, (xMax - xMin) * 0.06);
      const yPad = Math.max(1e-4, (yMax - yMin) * 0.1);
      xMin -= xPad; xMax += xPad; yMin -= yPad; yMax += yPad;

      const mapX = (v: number) => plotX + ((v - xMin) / (xMax - xMin)) * plotW;
      const mapY = (v: number) => plotY + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

      // Gitter & Achsen
      ctx.fillStyle = '#fafcff';
      ctx.fillRect(plotX, plotY, plotW, plotH);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.font = '500 16px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#475569';

      for (const tx of niceTicks(xMin, xMax, 6)) {
        const sx = mapX(tx);
        ctx.beginPath();
        ctx.moveTo(sx, plotY);
        ctx.lineTo(sx, plotY + plotH);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillText(formatSmart(tx, 3), sx, plotY + plotH + 24);
      }
      for (const ty of niceTicks(yMin, yMax, 6)) {
        const sy = mapY(ty);
        ctx.beginPath();
        ctx.moveTo(plotX, sy);
        ctx.lineTo(plotX + plotW, sy);
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.fillText(formatSmart(ty, 3), plotX - 10, sy + 5);
      }
      ctx.textAlign = 'left';

      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.strokeRect(plotX, plotY, plotW, plotH);

      // Achsenbeschriftungen
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 18px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${xCol.label} in ${xCol.unit}`, plotX + plotW * 0.5, plotY + plotH + 54);
      ctx.save();
      ctx.translate(rightX + 26, plotY + plotH * 0.5);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(`${yCol.label} in ${yCol.unit}`, 0, 0);
      ctx.restore();
      ctx.textAlign = 'left';

      // Datenpunkte & Linien
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotX, plotY, plotW, plotH);
      ctx.clip();

      for (const s of opts.series) {
        const cx = s.columns[opts.xColId];
        const cy = s.columns[opts.yColId];
        if (!cx || !cy) continue;
        ctx.strokeStyle = s.color + '55';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < cx.values.length; i++) {
          const xv = cx.values[i];
          const yv = cy.values[i];
          if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
          const px = mapX(xv);
          const py = mapY(yv);
          if (!started) { ctx.moveTo(px, py); started = true; }
          else ctx.lineTo(px, py);
        }
        ctx.stroke();

        for (let i = 0; i < cx.values.length; i++) {
          const xv = cx.values[i];
          const yv = cy.values[i];
          if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
          ctx.fillStyle = s.color;
          ctx.beginPath();
          ctx.arc(mapX(xv), mapY(yv), 5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Fit-Kurve
      if (opts.fit) {
        ctx.strokeStyle = '#7c3aed';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        const steps = 160;
        let started = false;
        for (let i = 0; i <= steps; i++) {
          const xv = xMin + ((xMax - xMin) * i) / steps;
          const yv = opts.fit.evalAt(xv);
          if (!Number.isFinite(yv)) continue;
          const px = mapX(xv);
          const py = mapY(yv);
          if (!started) { ctx.moveTo(px, py); started = true; }
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }

      // Steigungsdreieck
      if (opts.slope) {
        const p1 = { x: mapX(opts.slope.x1), y: mapY(opts.slope.y1) };
        const p2 = { x: mapX(opts.slope.x2), y: mapY(opts.slope.y2) };
        const corner = { x: p2.x, y: p1.y };
        ctx.fillStyle = 'rgba(16, 185, 129, 0.14)';
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(corner.x, corner.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = '#059669';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(corner.x, corner.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      // Ergebniskasten unten rechts
      if (hasBox) {
        const boxY = plotY + plotH + 74;
        const boxH = topY + cardH - boxY - 20;
        roundRect(ctx, rightX + 24, boxY, rightW - 48, boxH, 14);
        ctx.fillStyle = opts.fit ? '#f5f3ff' : '#ecfdf5';
        ctx.fill();
        ctx.strokeStyle = opts.fit ? '#c4b5fd' : '#6ee7b7';
        ctx.lineWidth = 2;
        ctx.stroke();

        let ty = boxY + 34;
        if (opts.fit) {
          ctx.fillStyle = '#5b21b6';
          ctx.font = '700 20px system-ui, -apple-system, sans-serif';
          ctx.fillText(`Anpassung: ${opts.fit.formulaText}   (R² = ${formatDe(opts.fit.r2, 4)})`, rightX + 42, ty);
          ty += 30;
          ctx.fillStyle = '#1e293b';
          ctx.font = '600 18px system-ui, -apple-system, sans-serif';
          for (const line of opts.fit.physicsHint.slice(0, 2)) {
            ctx.fillText(line, rightX + 42, ty);
            ty += 26;
          }
        } else if (opts.slope) {
          const ro = computeSlopeReadout(opts.slope, xCol, yCol);
          ctx.fillStyle = '#065f46';
          ctx.font = '700 22px system-ui, -apple-system, sans-serif';
          ctx.fillText(`Steigungsdreieck: ${ro.symbol} = ${formatSmart(ro.slope, 3)} ${ro.unit}`, rightX + 42, ty);
          ty += 32;
          ctx.fillStyle = '#1e293b';
          ctx.font = '500 18px system-ui, -apple-system, sans-serif';
          ctx.fillText(
            `Δ${xCol.shortLabel} = ${formatSmart(ro.dx, 3)} ${xCol.unit}   ·   Δ${yCol.shortLabel} = ${formatSmart(ro.dy, 3)} ${yCol.unit}`,
            rightX + 42,
            ty,
          );
        }
      }
    }

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG-Export fehlgeschlagen'))), 'image/png');
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
