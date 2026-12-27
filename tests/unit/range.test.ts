import { describe, expect, it } from 'vitest';
import { ActivityMeter } from '../../src/media/motion-range.ts';

/** Heller Fleck auf grauem Grund, Lage in Bildbreiten */
function picture(x: number): { data: Uint8ClampedArray; width: number; height: number } {
  const [width, height] = [128, 72];
  const data = new Uint8ClampedArray(width * height * 4).fill(90);
  for (let j = 30; j < 40; j++) for (let i = 0; i < width; i++) if (Math.abs(i - x * width) < 5) data.fill(230, (j * width + i) * 4, (j * width + i) * 4 + 4);
  return { data, width, height };
}

function rangeOf(seconds: number, at: (t: number) => number): [number, number] {
  const times = Array.from({ length: seconds * 30 }, (_, i) => i / 30);
  const m = new ActivityMeter();
  times.forEach((t, i) => m.add(i, picture(at(t))));
  const r = m.range(times)!;
  return [times[r[0]]!, times[r[1]]!];
}

describe('Bewegter Teil eines langen Videos', () => {
  it('bricht an den Umkehrpunkten eines Pendels nicht ab', () => {
    const [a, b] = rangeOf(20, (t) => (t < 3 ? 0.8 : 0.5 + 0.3 * Math.cos(1.9 * (t - 3))));
    expect(a).toBeLessThan(3.6);
    expect(b).toBeGreaterThan(19);
  });

  it('lässt lange Ruhe davor und danach weg', () => {
    const [a, b] = rangeOf(20, (t) => 0.2 + 0.5 * Math.min(1, Math.max(0, t - 9)));
    expect(a).toBeGreaterThan(8.7);
    expect(b).toBeLessThan(10.4);
  });
});
