/**
 * Benchmark des Trackers auf synthetischen Szenen mit bekannter Bahn.
 * Ausgegeben wird immer die ganze Tabelle; geprüft werden die Grenzen aus dem Plan.
 * Hinweis: gerenderte Bilder, keine Codec-Kompression.
 */
import { describe, expect, it } from 'vitest';
import { ALL_SCENES, throwScene, cartScene, twoCartScene } from '../../src/sim/scene';
import { formatTable, runObject, type Metrics } from './harness';

describe('Tracker-Benchmark', () => {
  it('alle Einzelszenen', () => {
    const rows: Metrics[] = [];
    for (const make of ALL_SCENES) {
      const scene = make();
      const r = runObject(scene, scene.objects[0]);
      rows.push(r);
    }
    // eslint-disable-next-line no-console
    console.log('\n' + formatTable(rows) + '\n');
    for (const r of rows) {
      const occl = r.id.includes('occlusion') || r.id.includes('distractor');
      const limit = r.id.includes('noise') || r.id.includes('blur') || r.id.includes('flicker') || r.id.includes('lowContrast') || r.id.includes('floor') ? 1.5 : 0.5;
      expect(r.lostAt, `${r.id}: verloren bei ${r.lostAt}`).toBeNull();
      if (!occl) expect(r.rms, `${r.id}: RMS ${r.rms.toFixed(3)} px`).toBeLessThanOrEqual(limit);
      if (r.over5 > 0) expect(r.silentRate, `${r.id}: stille Fehler`).toBeLessThanOrEqual(0.1);
      if (r.gError !== null && !occl) expect(r.gError, `${r.id}: g-Fehler`).toBeLessThanOrEqual(0.02);
      expect(r.msPerFrame, `${r.id}: ${r.msPerFrame.toFixed(2)} ms/Bild`).toBeLessThanOrEqual(8);
    }
  });

  it('Verdeckung über 15 Bilder wird überbrückt und das Objekt danach wiedergefunden', () => {
    const scene = throwScene('occlusion');
    const r = runObject(scene, scene.objects[0]);
    expect(r.lostAt).toBeNull();
    expect(r.predictedFrames).toBeGreaterThan(5);
    // nach der Verdeckung (ab Bild 60) wieder nah an der Wahrheit
    let worst = 0;
    for (let i = 62; i < scene.frames; i++) {
      const p = r.points[i];
      if (p && p.status === 'ok') worst = Math.max(worst, r.errs[i]);
    }
    expect(worst).toBeLessThan(2);
    expect(r.points[80]?.status === 'ok' || r.points[80]?.status === 'uncertain').toBe(true);
  });

  it('Ablenker: gleich aussehender Ball kreuzt die Bahn (Abstand ~2 px, Bälle überlappen)', () => {
    const scene = throwScene('distractor');
    const r = runObject(scene, scene.objects[0]);
    expect(r.lostAt).toBeNull();
    // Beim vollständigen Überlappen darf der Tracker kurz abweichen, aber nie stillschweigend:
    // jede Abweichung > 5 px muss als unsicher markiert sein.
    expect(r.silentRate).toBe(0);
    expect(r.flagged).toBeGreaterThan(0);
    // und er muss danach wieder am richtigen Ball sein
    for (let i = 76; i < scene.frames; i++) expect(r.errs[i], `Bild ${i}`).toBeLessThan(1);
  });

  it('Zwei Wagen beim Stoß werden getrennt verfolgt', () => {
    const scene = twoCartScene();
    for (const obj of scene.objects) {
      const r = runObject(scene, obj);
      expect(r.lostAt, obj.id).toBeNull();
      expect(r.rms, obj.id).toBeLessThan(1.0);
    }
  });

  it('ohne Hintergrundmodell funktioniert es ebenfalls', () => {
    const scene = cartScene('normal');
    const r = runObject(scene, scene.objects[0], { useBackground: false });
    expect(r.lostAt).toBeNull();
    expect(r.rms).toBeLessThan(0.7);
  });
});
