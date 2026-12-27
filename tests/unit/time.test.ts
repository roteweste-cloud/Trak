import { describe, expect, it } from 'vitest';
import { restoreClock } from '../../src/media/camera-clock.ts';
import { realTime } from '../../src/media/real-time.ts';
import { appleSlomo, uniformSlomo } from '../../src/media/slomo-time.ts';
import { fpsOf, type VideoTimeline } from '../../src/media/timeline.ts';

/** Reproduzierbarer Zufall */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Takt der Kamera', () => {
  /** Ankunftszeiten wie in Safari 15: Zittern, gelegentliches Stocken mit Schub, ausgelassene Bilder */
  function arrivals(seed: number, fps: number, n: number, jitter: number, lost = 0.03): { stamped: number[]; real: number[] } {
    const r = rng(seed);
    const stamped: number[] = [];
    const real: number[] = [];
    let free = 0;
    for (let i = 0; i < n; i++) {
      const t = i / fps;
      if (r() < lost) continue; // im Browser verloren
      const stall = r() < 0.03 ? 0.03 + 0.05 * r() : 0;
      const at = Math.max(t + 0.004 + jitter * r() + stall, free + 0.0005);
      free = at;
      stamped.push(at);
      real.push(t);
    }
    return { stamped, real };
  }

  it.each([30, 29.97, 60, 120])('stellt %s Bilder/s auf unter 2 ms genau wieder her', (fps) => {
    let unsure = 0;
    let frames = 0;
    let slipped = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const { stamped, real } = arrivals(seed, fps, Math.round(4 * fps), Math.min(0.01, 0.35 / fps));
      const clock = restoreClock(stamped)!;
      expect(clock).not.toBeNull();
      expect(Math.abs(clock.period * fps - 1)).toBeLessThan(1e-3);
      const error = real.map((t, i) => clock.times[i]! - t);
      const shift = [...error].sort((a, b) => a - b)[error.length >> 1]!;
      error.forEach((e, i) => {
        frames++;
        if (clock.unsure[i]) unsure++;
        else if (Math.abs(e - shift) > 0.002) slipped++;
      });
    }
    // Harte Annahme: 3 % der Bilder fehlen, 3 % lösen ein Stocken von bis zu 80 ms aus.
    expect(slipped / frames).toBeLessThan(0.003);
    expect(unsure / frames).toBeLessThan(0.06);
  });

  it.each([0.25, 0.4, 0.5])('findet den Takt auch, wenn der Anteil %s der Bilder fehlt', (lost) => {
    let good = 0;
    let wrong = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const clock = restoreClock(arrivals(seed, 30, 90, 0.008, lost).stamped);
      if (!clock) continue; // dann gelten die Dateizeiten
      if (Math.abs(clock.period * 30 - 1) < 2e-3) good++;
      else wrong++;
    }
    expect({ good: good >= 54, wrong }).toEqual({ good: true, wrong: 0 });
  });

  it('erfindet keinen Takt, wenn die Bildrate schwankt', () => {
    const r = rng(5);
    const t: number[] = [0];
    for (let i = 1; i < 90; i++) t.push(t[i - 1]! + 0.033 + 0.045 * r());
    expect(restoreClock(t)).toBeNull();
  });
});

describe('Warnung nach dem Filmen', () => {
  const shaky = (t: number[]): boolean => !!realTime({ times: Float64Array.from(t), end: t[t.length - 1]!, fps: fpsOf(t) } as VideoTimeline, 'direkt', null).shaky;
  const film = (seed: number, jitter: number, lost: number, wobble = 0): number[] => {
    const r = rng(seed);
    let now = 0;
    return Array.from({ length: 120 }, () => (now += (1 + wobble * r()) / 30) + jitter * r()).filter(() => r() >= lost);
  };

  it('bleibt bei üblichem Zittern still', () => {
    for (let s = 1; s <= 60; s++) expect(shaky(film(s, 0.008, 0.05))).toBe(false);
  });
  it('meldet sich, wenn der Takt schwankt oder jedes zweite Bild fehlt', () => {
    let told = 0;
    for (let s = 1; s <= 60; s++) told += Number(shaky(film(s, 0.004, 0, 1))) + Number(shaky(film(s, 0.004, 0.5)));
    expect(told).toBeGreaterThan(114);
  });
});

describe('Slo-Mo-Dateien', () => {
  it.each([3, 4, 5, 8, 12])('findet zu %s gefilmten Sekunden die echte Zeit', (recorded) => {
    // Datei nach Apples Regel vorwärts aufbauen und wieder zurückrechnen
    const probe = appleSlomo(3.1 * recorded - 1.1, 0.25)!;
    const file = probe.toFile(probe.recorded);
    const map = appleSlomo(file, 0.25)!;
    expect(map.recorded).toBeCloseTo(probe.recorded, 9);
    expect(Math.abs(map.recorded - recorded)).toBeLessThan(0.05);
    expect(map.toReal(file)).toBeCloseTo(map.recorded, 9);
    const [a, b] = map.slow;
    expect(map.toReal(b) - map.toReal(a)).toBeCloseTo((b - a) * 0.25, 9);
    expect(map.toReal(a)).toBeGreaterThan(0.15 * recorded);
    expect(map.toReal(b)).toBeLessThan(0.85 * recorded + 0.02);
  });

  it('bleibt monoton und umkehrbar', () => {
    const map = appleSlomo(14, 0.125)!;
    let last = -1;
    for (let t = 0; t <= 14; t += 0.01) {
      const real = map.toReal(t);
      expect(real).toBeGreaterThan(last);
      expect(map.toFile(real)).toBeCloseTo(t, 6);
      last = real;
    }
  });

  it('lehnt zu kurze Dateien ab und streckt Android-Zeitlupen gleichmäßig', () => {
    expect(appleSlomo(0.8, 0.25)).toBeNull();
    expect(uniformSlomo(8, 0.25).toReal(4)).toBeCloseTo(1, 12);
  });
});
