// Ablage der Prüfstand-Videos (außerhalb des Projekts) und Lesen im Format des Trackers.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { halve, type Frame } from '../../src/vision/frame.ts';
import type { Scene } from '../scenes/scenes.ts';

export const CLIP_DIR = join(tmpdir(), 'trak-bench');

export interface ClipMeta extends Omit<Scene, 'actors' | 'truth'> {
  w: number;
  h: number;
  frames: number;
  times: number[];
  /** je Objekt und Bild die Lage in der Szene (1280×720) */
  truth: [number, number][][];
  shakes: { dx: number; dy: number; turn: number; zoom: number }[];
  actors: { shape: string; r: number; h: number; color: string }[];
  measures: { g?: number; a?: number; period?: number };
}

export const clipIds = (): string[] =>
  existsSync(CLIP_DIR)
    ? readdirSync(CLIP_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .sort()
    : [];

export function loadClip(id: string): { meta: ClipMeta; frames: Frame[] } {
  const meta = JSON.parse(readFileSync(join(CLIP_DIR, `${id}.json`), 'utf8')) as ClipMeta;
  const raw = readFileSync(join(CLIP_DIR, `${id}.bin`));
  const { w, h } = meta;
  const hw = w >> 1;
  const hh = h >> 1;
  const size = w * h + 2 * hw * hh;
  const frames = Array.from({ length: meta.frames }, (_, i): Frame => {
    let o = i * size;
    const take = (n: number): Uint8Array => new Uint8Array(raw.buffer, raw.byteOffset + (o += n) - n, n);
    const y = take(w * h);
    return { index: i, time: meta.times[i]!, w, h, y, hw, hh, hy: halve(y, w, h), cb: take(hw * hh), cr: take(hw * hh) };
  });
  return { meta, frames };
}
