import { describe, expect, it } from 'vitest';
import { readMp4Timeline } from '../../src/media/mp4';
import { readMp4TrackSamples } from '../../src/media/mp4-samples';
import { buildMp4 } from './mp4-builder';

describe('MP4-Sample-Index (WebCodecs)', () => {
  it('liest avc1-Codec, avcC, Keyframes, Offsets und tkhd-Rotation', async () => {
    const blob = buildMp4({
      timescale: 600,
      durations: new Array(10).fill(5),
      withSamples: {
        width: 1280,
        height: 720,
        keyFrames: [0, 5],
        sampleSize: 24,
        rotationDeg: 90,
      },
    });
    const tl = await readMp4Timeline(blob);
    expect(tl).not.toBeNull();
    const track = await readMp4TrackSamples(blob, tl!);
    expect(track).not.toBeNull();
    expect(track!.codec).toBe('avc1.640028');
    expect(track!.codedWidth).toBe(1280);
    expect(track!.codedHeight).toBe(720);
    expect(track!.rotationDeg).toBe(90);
    expect(track!.samples.length).toBe(10);
    expect(track!.samples[0].isKey).toBe(true);
    expect(track!.samples[1].isKey).toBe(false);
    expect(track!.samples[5].isKey).toBe(true);
    expect(track!.samples[1].offset - track!.samples[0].offset).toBe(24);
  });
});
