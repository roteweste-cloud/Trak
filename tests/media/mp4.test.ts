import { describe, expect, it } from 'vitest';
import { describeTimes, readMp4Timeline } from '../../src/media/mp4';
import { buildMp4 } from './mp4-builder';

describe('MP4-Zeitleiste', () => {
  it('konstante Bildrate 30 fps', async () => {
    const blob = buildMp4({ timescale: 30000, durations: new Array(30).fill(1000) });
    const tl = await readMp4Timeline(blob);
    expect(tl).not.toBeNull();
    expect(tl!.times.length).toBe(30);
    expect(tl!.times[1] - tl!.times[0]).toBeCloseTo(1 / 30, 9);
    expect(describeTimes(tl!.times).fps).toBeCloseTo(30, 6);
    expect(describeTimes(tl!.times).variable).toBe(false);
  });

  it('variable Bildabstände (iPhone) bleiben erhalten', async () => {
    const d = [1000, 1000, 2000, 1000, 3000, 1000];
    const blob = buildMp4({ timescale: 30000, durations: d });
    const tl = await readMp4Timeline(blob);
    const t = Array.from(tl!.times);
    expect(t[2] - t[1]).toBeCloseTo(1000 / 30000, 9);
    expect(t[3] - t[2]).toBeCloseTo(2000 / 30000, 9);
    expect(t[5] - t[4]).toBeCloseTo(3000 / 30000, 9);
    expect(describeTimes(tl!.times).variable).toBe(true);
  });

  it('B-Frames: Anzeigereihenfolge nach Kompositionsversatz, Edit-Liste schiebt auf 0', async () => {
    // Dekodierreihenfolge I P B B: dts 0,1,2,3 · cto 2,5,0,1 (in Einheiten) → pts 2,6,2,4?? deshalb eindeutige Werte:
    const cto = [2000, 5000, 1000, 1000];
    const durations = [1000, 1000, 1000, 1000];
    // pts = dts + cto = 2000, 6000, 3000, 4000 → sortiert 2000, 3000, 4000, 6000
    const blob = buildMp4({ timescale: 1000, durations, cto, edit: { mediaTime: 2000, segmentMovieUnits: 4000 } });
    const tl = await readMp4Timeline(blob);
    expect(Array.from(tl!.times)).toEqual([0, 1, 2, 4]);
  });

  it('leerer Edit am Anfang verzögert die Zeitachse', async () => {
    const blob = buildMp4({
      timescale: 1000,
      durations: [100, 100, 100],
      edit: { emptyMovieUnits: 500, mediaTime: 0, segmentMovieUnits: 300 },
    });
    const tl = await readMp4Timeline(blob);
    expect(tl!.times[0]).toBeCloseTo(0.5, 9);
    expect(tl!.times[2]).toBeCloseTo(0.7, 9);
  });

  it('fragmentiertes MP4 (MediaRecorder)', async () => {
    const durations = Array.from({ length: 10 }, () => 8333);
    const blob = buildMp4({ timescale: 1000000, durations, fragmented: true });
    const tl = await readMp4Timeline(blob);
    expect(tl).not.toBeNull();
    expect(tl!.fragmented).toBe(true);
    expect(tl!.times.length).toBe(10);
    expect(describeTimes(tl!.times).fps).toBeCloseTo(120, 0);
    expect(tl!.times[9]).toBeCloseTo(9 * 0.008333, 6);
  });

  it('kein MP4 → null', async () => {
    expect(await readMp4Timeline(new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])]))).toBeNull();
    expect(await readMp4Timeline(new Blob([]))).toBeNull();
  });
});
