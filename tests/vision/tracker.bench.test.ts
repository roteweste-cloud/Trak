/**
 * Realistischer 6-Szenen-Vision-Prüfstand für Trak v2.
 * Testet gezielt echte Schulalltags-Härtefälle statt „Schönwetter-Kreise“:
 *  1. Freier Fall (30 B/s) mit starker Bewegungsunschärfe, Handwackeln & Klassenzimmer-Hintergrund
 *  2. Schräger Wurf eines schnell rotierenden, gestreiften Balls mit Helligkeitsflackern
 *  3. Mehrfarbiger Wagen auf schiefer Ebene + automatischer Objektvorschlag
 *  4. Gehende Figur mit 5-Frame-Verdeckung hinter Stativstange
 *  5. Kompressions-Blockartefakte (8×8) + Sensorrauschen + Belichtungsdrift
 *  6. Zwei bewegte Objekte gleichzeitig (elastischer Stoß)
 */
import { describe, expect, it } from 'vitest';
import type { Calibration, ClipFrames, Track, Vec2 } from '../../src/core/types';
import { renderSyntheticScene, type SyntheticSceneSpec } from '../../src/demo/scenes';
import { rgbaToYCbCr } from '../../src/media/frame-extractor';
import { buildDataSeries, defaultCalibration, fitCurve } from '../../src/physics';
import { VisionSession } from '../../src/vision';

function loadIntoVision(spec: SyntheticSceneSpec) {
  const rendered = renderSyntheticScene(spec);
  const w = spec.width;
  const h = spec.height;
  const cw = w >> 1;
  const ch = h >> 1;
  const yPlanes: Uint8Array[] = [];
  const cbPlanes: Uint8Array[] = [];
  const crPlanes: Uint8Array[] = [];

  for (const rgba of rendered.rgbaFrames) {
    const yuv = rgbaToYCbCr(rgba, w, h);
    yPlanes.push(yuv.y);
    cbPlanes.push(yuv.cb);
    crPlanes.push(yuv.cr);
  }

  const session = new VisionSession();
  const loaded = session.load({
    width: w,
    height: h,
    analysisW: w,
    analysisH: h,
    chromaW: cw,
    chromaH: ch,
    analysisScale: 1,
    timesSec: rendered.timesSec,
    yPlanes,
    cbPlanes,
    crPlanes,
  });

  const clip: ClipFrames = {
    count: spec.frameCount,
    width: w,
    height: h,
    analysisW: w,
    analysisH: h,
    chromaW: cw,
    chromaH: ch,
    analysisScale: 1,
    timesSec: rendered.timesSec,
    effectiveFps: spec.fps,
    jpegs: [],
    yPlanes,
    cbPlanes,
    crPlanes,
  };

  return { session, loaded, rendered, clip };
}

function rmsError(
  points: ({ x: number; y: number; status: string } | null)[],
  truth: Vec2[],
  ignoreMask?: (frame: number) => boolean,
): { rms: number; maxErr: number; tracked: number } {
  let sum2 = 0;
  let maxErr = 0;
  let cnt = 0;
  for (let i = 0; i < truth.length; i++) {
    if (ignoreMask?.(i)) continue;
    const p = points[i];
    if (!p || p.status === 'lost') continue;
    const e = Math.hypot(p.x - truth[i].x, p.y - truth[i].y);
    sum2 += e * e;
    if (e > maxErr) maxErr = e;
    cnt++;
  }
  return { rms: cnt > 0 ? Math.sqrt(sum2 / cnt) : Infinity, maxErr, tracked: cnt };
}

describe('Realistischer Schulalltags-Vision-Prüfstand', () => {
  it('1 · Freier Fall (30 B/s) mit starker Bewegungsunschärfe, Handwackeln & unruhigem Hintergrund -> g ≈ 9,81 m/s²', () => {
    const w = 360;
    const h = 480;
    const pxPerM = 200;
    const spec: SyntheticSceneSpec = {
      id: 'bench-fall',
      title: 'Freier Fall',
      width: w,
      height: h,
      fps: 30,
      frameCount: 19,
      pxPerMeter: pxPerM,
      shutterFraction: 0.55,
      shakeAt: (f) => ({ x: Math.sin(f * 0.45) * 6 + f * 0.25, y: Math.cos(f * 0.38) * 5 }),
      noiseSigma: 4,
      clutteredBackground: true,
      objects: [
        {
          kind: 'ball',
          radiusX: 15,
          radiusY: 15,
          color: [220, 232, 42],
          stripeColor: [255, 255, 255],
          posAt: (t) => ({ x: 180, y: 54 + 0.5 * 9.81 * t * t * pxPerM }),
          rotAt: (t) => t * 4,
        },
      ],
    };

    const { session, loaded, rendered, clip } = loadIntoVision(spec);

    // Kamera-Stabilisierung gegen echtes Handwackeln prüfen
    let stabErr2 = 0;
    for (let f = 0; f < spec.frameCount; f++) {
      const tx = rendered.trueShake[f].x - rendered.trueShake[0].x;
      const ty = rendered.trueShake[f].y - rendered.trueShake[0].y;
      stabErr2 += (loaded.shift.dx[f] - tx) ** 2 + (loaded.shift.dy[f] - ty) ** 2;
    }
    const stabRms = Math.sqrt(stabErr2 / spec.frameCount);
    expect(stabRms).toBeLessThan(1.3);

    // Tracking ab Bild 0
    const res = session.trackObject(0, { tap: rendered.groundTruthRaw[0][0] });
    expect(res.lostAt).toBeNull();
    const err = rmsError(res.points, rendered.groundTruthRaw[0]);
    expect(err.tracked).toBe(spec.frameCount);
    expect(err.rms).toBeLessThan(3.0);

    // End-to-End Physik-Prüfung: Parabel-Fit liefert g ≈ 9,81 m/s²!
    const track: Track = { id: 't1', name: 'Ball', color: '#ff6b1a', massKg: 0.06, sizePx: null, points: res.points };
    const cal: Calibration = {
      ...defaultCalibration(w, h),
      p1: { x: 40, y: 420 },
      p2: { x: 40 + pxPerM, y: 420 },
      lengthM: 1,
      isSet: true,
    };
    const series = buildDataSeries(track, clip, cal, loaded.shift, 'normal');
    const fit = fitCurve({ model: 'quad', xCol: series.columns.t, yCol: series.columns.s });
    expect(fit.ok).toBe(true);
    if (fit.ok) {
      const gMeas = 2 * fit.values[0];
      expect(gMeas).toBeGreaterThan(9.3);
      expect(gMeas).toBeLessThan(10.35);
      expect(fit.r2).toBeGreaterThan(0.995);
    }
  });

  it('2 · Schräger Wurf eines schnell rotierenden, gestreiften Balls mit Helligkeitsflackern', () => {
    const spec: SyntheticSceneSpec = {
      id: 'bench-wurf',
      title: 'Wurf',
      width: 480,
      height: 320,
      fps: 30,
      frameCount: 24,
      pxPerMeter: 160,
      shutterFraction: 0.35,
      shakeAt: (f) => ({ x: Math.sin(f * 0.35) * 3.5, y: Math.cos(f * 0.42) * 3.0 }),
      brightnessAt: (f) => 1 + 0.09 * Math.sin(f * 0.9),
      noiseSigma: 3,
      clutteredBackground: true,
      objects: [
        {
          kind: 'ball',
          radiusX: 15,
          radiusY: 15,
          color: [242, 108, 28],
          stripeColor: [30, 34, 42],
          posAt: (t) => ({
            x: 62 + 2.3 * t * 160,
            y: 252 - (3.1 * t - 0.5 * 9.81 * t * t) * 160,
          }),
          rotAt: (t) => t * 16, // sehr schnelle Rotation!
        },
      ],
    };

    const { session, rendered } = loadIntoVision(spec);
    const res = session.trackObject(0, { tap: rendered.groundTruthRaw[0][0] });
    expect(res.lostAt).toBeNull();
    const err = rmsError(res.points, rendered.groundTruthRaw[0]);
    expect(err.tracked).toBe(spec.frameCount);
    expect(err.rms).toBeLessThan(2.5);
  });

  it('3 · Mehrfarbiger Wagen auf schiefer Ebene: Auto-Vorschlag trifft & Tracking bleibt präzise', () => {
    const alpha = (14 * Math.PI) / 180;
    const spec: SyntheticSceneSpec = {
      id: 'bench-rampe',
      title: 'Rampe',
      width: 480,
      height: 320,
      fps: 30,
      frameCount: 32,
      pxPerMeter: 200,
      shutterFraction: 0.25,
      shakeAt: (f) => ({ x: Math.cos(f * 0.28) * 3, y: Math.sin(f * 0.3) * 2.5 }),
      clutteredBackground: true,
      objects: [
        {
          kind: 'cart',
          radiusX: 22,
          radiusY: 13,
          color: [224, 58, 42],
          stripeColor: [255, 214, 48],
          posAt: (t) => {
            const sPx = (0.15 * t + 0.5 * 2.2 * t * t) * 200;
            return { x: 64 + sPx * Math.cos(alpha), y: 112 + sPx * Math.sin(alpha) };
          },
          rotAt: () => alpha,
        },
      ],
    };

    const { session, loaded, rendered } = loadIntoVision(spec);
    // Auto-Vorschlag muss den Wagen direkt finden!
    expect(loaded.proposals.length).toBeGreaterThan(0);
    const p0 = loaded.proposals[0];
    const gtAtProp = rendered.groundTruthRaw[0][p0.frame];
    expect(Math.hypot(p0.center.x - gtAtProp.x, p0.center.y - gtAtProp.y)).toBeLessThan(24);

    // Direkt mit dem Auto-Vorschlag verfolgen (genau wie Schüler per 1 Tipp!)
    const res = session.trackObject(p0.frame, { box: p0.box });
    expect(res.lostAt).toBeNull();
    const err = rmsError(res.points, rendered.groundTruthRaw[0]);
    expect(err.tracked).toBe(spec.frameCount);
    expect(err.rms).toBeLessThan(2.5);
  });

  it('4 · Gehende Figur (verformende Silhouette) + 4-Frame-Verdeckung hinter Stativstange', () => {
    const spec: SyntheticSceneSpec = {
      id: 'bench-occlude',
      title: 'Verdeckung',
      width: 480,
      height: 320,
      fps: 30,
      frameCount: 34,
      pxPerMeter: 120,
      occluderX: [220, 250],
      noiseSigma: 3,
      clutteredBackground: true,
      objects: [
        {
          kind: 'person',
          radiusX: 16,
          radiusY: 32,
          color: [34, 134, 230],
          posAt: (t) => ({ x: 70 + 290 * t, y: 185 }),
          rotAt: (t) => t * 4,
        },
      ],
    };

    const { session, rendered } = loadIntoVision(spec);
    const res = session.trackObject(0, { tap: rendered.groundTruthRaw[0][0] });
    expect(res.lostAt).toBeNull();
    // Während die Figur (radiusX=16) die Stativstange [220, 250] berührt (x ∈ [204, 266]),
    // ist sie teilweise/voll verdeckt; davor UND danach muss der Tracker sauber eingerastet sein!
    const offX = (res.points[0]?.x ?? rendered.groundTruthRaw[0][0].x) - rendered.groundTruthRaw[0][0].x;
    const offY = (res.points[0]?.y ?? rendered.groundTruthRaw[0][0].y) - rendered.groundTruthRaw[0][0].y;
    const shiftedTruth = rendered.groundTruthRaw[0].map((p) => ({ x: p.x + offX, y: p.y + offY }));

    const relErr = rmsError(
      res.points,
      shiftedTruth,
      (f) => rendered.groundTruthRaw[0][f].x >= 204 && rendered.groundTruthRaw[0][f].x <= 266,
    );
    const relAfterPole = rmsError(
      res.points,
      shiftedTruth,
      (f) => rendered.groundTruthRaw[0][f].x <= 266,
    );
    expect(relErr.tracked).toBeGreaterThan(22);
    expect(relErr.rms).toBeLessThan(3.0);
    expect(relAfterPole.rms).toBeLessThan(3.5);
    // Bewegungsachse (x) nach der Stativstange muss besonders präzise sitzen
    const afterPoleFrames = res.points
      .map((p, i) => ({ p, gt: shiftedTruth[i], rawX: rendered.groundTruthRaw[0][i].x }))
      .filter((r) => r.rawX > 266 && r.p && r.p.status !== 'lost');
    const rmsXAfter = Math.sqrt(
      afterPoleFrames.reduce((s, r) => s + (r.p!.x - r.gt.x) ** 2, 0) / afterPoleFrames.length,
    );
    expect(rmsXAfter).toBeLessThan(2.0);
  });

  it('5 · Starke Kompressions-Artefakte (8×8-Blöcke), Rauschen & Belichtungsdrift', () => {
    const spec: SyntheticSceneSpec = {
      id: 'bench-noisy',
      title: 'Kompression',
      width: 480,
      height: 320,
      fps: 30,
      frameCount: 28,
      pxPerMeter: 180,
      noiseSigma: 9,
      blockQuant: 10,
      brightnessAt: (f) => 0.88 + 0.24 * (f / 28),
      shakeAt: (f) => ({ x: Math.sin(f * 0.5) * 4, y: Math.cos(f * 0.4) * 3 }),
      clutteredBackground: true,
      objects: [
        {
          kind: 'ball',
          radiusX: 15,
          radiusY: 15,
          color: [232, 62, 122],
          posAt: (t) => ({ x: 75 + 310 * t, y: 165 }),
        },
      ],
    };

    const { session, rendered } = loadIntoVision(spec);
    const res = session.trackObject(0, { tap: rendered.groundTruthRaw[0][0] });
    expect(res.lostAt).toBeNull();
    const err = rmsError(res.points, rendered.groundTruthRaw[0]);
    expect(err.rms).toBeLessThan(2.5);
  });

  it('6 · Zwei bewegte Objekte gleichzeitig (elastischer Stoß)', () => {
    const spec: SyntheticSceneSpec = {
      id: 'bench-collision',
      title: 'Stoß',
      width: 480,
      height: 320,
      fps: 30,
      frameCount: 30,
      pxPerMeter: 180,
      clutteredBackground: true,
      objects: [
        {
          kind: 'cart',
          radiusX: 18,
          radiusY: 12,
          color: [236, 72, 32],
          posAt: (t) => {
            // Bis t=0.5 fährt Wagen 1 nach rechts, danach stoppt er durch Stoß
            const x = t < 0.5 ? 80 + 260 * t : 210;
            return { x, y: 190 };
          },
        },
        {
          kind: 'cart',
          radiusX: 18,
          radiusY: 12,
          color: [24, 152, 232],
          posAt: (t) => {
            // Bis t=0.5 ruht Wagen 2, danach fährt er mit voller Geschwindigkeit weiter
            const x = t < 0.5 ? 250 : 250 + 260 * (t - 0.5);
            return { x, y: 190 };
          },
        },
      ],
    };

    const { session, rendered } = loadIntoVision(spec);
    const r1 = session.trackObject(0, { tap: rendered.groundTruthRaw[0][0] });
    const r2 = session.trackObject(20, { tap: rendered.groundTruthRaw[1][20] });
    expect(r1.lostAt).toBeNull();
    expect(r2.lostAt).toBeNull();
    expect(rmsError(r1.points, rendered.groundTruthRaw[0]).rms).toBeLessThan(3.0);
    expect(rmsError(r2.points, rendered.groundTruthRaw[1]).rms).toBeLessThan(3.0);
  });
});
