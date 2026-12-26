import { describe, expect, it } from 'vitest';
import { describeTimes, readMp4Timeline } from '../../src/media/mp4';
import { retimeHighFpsForVideoElement } from '../../src/media/mp4-retime';
import { buildMp4 } from './mp4-builder';

describe('Zero-Copy-MP4-Retimer (Safari 15 / iPad Air 2)', () => {
  it('streckt 120 B/s (timescale 600) exakt 4× auf 30 B/s bei identischer Dateigröße', async () => {
    const blob = buildMp4({
      timescale: 600,
      movieTimescale: 1000,
      durations: new Array(120).fill(5),
      withAudio: true,
      withSamples: { width: 1280, height: 720, sampleSize: 16 },
      edits: [
        { duration: 250, mediaTime: 0, mediaRate: 1 },
        { duration: 2000, mediaTime: 150, mediaRate: 0.25 },
        { duration: 250, mediaTime: 450, mediaRate: 1 },
      ],
    });
    const origTl = await readMp4Timeline(blob);
    expect(origTl).not.toBeNull();

    const retimed = await retimeHighFpsForVideoElement(blob, origTl!, 30);
    expect(retimed).not.toBeNull();
    expect(retimed!.factor).toBeCloseTo(4, 6);
    // Byte-Länge bleibt exakt identisch (stco/co64 Offsets bleiben 100 % gültig)
    expect(retimed!.blob.size).toBe(blob.size);

    // Erneutes Parsen des gestreckten Blobs ergibt exakt 30 B/s ohne Rampe
    const newTl = await readMp4Timeline(retimed!.blob);
    expect(newTl).not.toBeNull();
    expect(newTl!.times.length).toBe(120);
    expect(newTl!.hadElstRamp).toBe(false);
    expect(describeTimes(newTl!.times).fps).toBeCloseTo(30, 4);
    expect(retimed!.seekTimes[1] - retimed!.seekTimes[0]).toBeCloseTo(1 / 30, 6);
  });

  it('lässt normale 30-B/s- und fragmentierte MP4s unverändert (null)', async () => {
    const normal = buildMp4({ timescale: 30000, durations: new Array(30).fill(1000) });
    const nTl = await readMp4Timeline(normal);
    expect(await retimeHighFpsForVideoElement(normal, nTl!, 30)).toBeNull();

    const frag = buildMp4({ timescale: 1000000, durations: new Array(20).fill(8333), fragmented: true });
    const fTl = await readMp4Timeline(frag);
    expect(await retimeHighFpsForVideoElement(frag, fTl!, 30)).toBeNull();
  });
});
