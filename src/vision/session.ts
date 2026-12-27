// Eine Auswertung: Bilder kommen einzeln herein, danach schlägt Trak Bahnen vor und verfolgt sie genau.

import { align, flatGain, measureGain, medianOf, newPlanes, type Background, type Gain, type Planes } from './background.ts';
import { BlobFinder, type Blob } from './blobs.ts';
import { CameraMotion } from './camera-motion.ts';
import type { Frame } from './frame.ts';
import { findProposals, rateTrack, type Proposal } from './proposals.ts';
import { follow, type Known, type Seed, type Track } from './follow.ts';
import { median, nearestIndex, quantile } from '../core/math.ts';
import { invert, reach, type Similarity } from './similarity.ts';

/** Für die erste Suche genügen rund 40 Bilder je Sekunde. */
const SEARCH_FPS = 40;
const SAMPLES = 21;

/** Verfolgter Vorschlag mit Bewertung */
export interface Candidate {
  proposal: Proposal;
  /** Bahn in den Bildern der ersten Suche */
  rough: Track;
  rating: number;
  parts: Record<string, number>;
}

const placesOf =
  (others: readonly Track[]) =>
  (i: number): { x: number; y: number; r: number }[] =>
    others.flatMap((t) => {
      const p = t.points[i];
      return p ? [{ x: p.x, y: p.y, r: Math.min(t.rx, t.ry) }] : [];
    });

const snap = (taps: readonly Known[], n: number): Known[] => taps.filter((t) => t.i >= 0 && t.i < n);

export interface Look {
  frame: Frame;
  /** Referenzbild → dieses Bild; null = Kamera stand still */
  shift: Similarity | null;
  gain: Gain;
}

export class VisionSession {
  readonly frames: Frame[] = [];
  private shifts: (Similarity | null)[] = [];
  private activity: number[] = [];
  private motion: CameraMotion | null = null;
  moving = false;
  looks: Look[] = [];
  bg: Background | null = null;
  private proposals: Proposal[] | null = null;
  /** Rauschen der Helligkeit in voller Auflösung */
  noise = 3;
  /** Bilder der ersten Suche und die Flecken darin */
  searched: number[] = [];
  layers: Blob[][] = [];
  candidates: Candidate[] = [];

  /** Nimmt das nächste Bild auf (aufsteigende Zeit). */
  add(f: Frame): void {
    this.motion ??= new CameraMotion(f);
    this.shifts.push(this.motion.locate(f));
    const prev = this.frames[this.frames.length - 1];
    this.activity.push(prev ? changeBetween(prev, f) : 0);
    this.frames.push(f);
  }

  /** Hintergrund bestimmen und alle Bilder ausgleichen. */
  prepare(): void {
    const { frames, shifts } = this;
    const ref = frames[0];
    if (!ref) throw new Error('Keine Bilder');
    const n = ref.hw * ref.hh;
    const known = shifts.filter((s): s is Similarity => s !== null);
    // Erst ab gut einem Drittel Bildpunkt wackelt wirklich die Kamera, darunter ist es Messrauschen
    const far = known.map((s) => reach(s, ref.w, ref.h)).sort((a, b) => a - b);
    this.moving = known.length > 0.6 * frames.length && far[Math.floor(far.length * 0.9)]! > 0.35;
    const shift = (i: number): Similarity | null => (this.moving ? shifts[i]! : null);
    const usable = frames.map((_, i) => i).filter((i) => !this.moving || shifts[i]);

    const picks = this.pickSamples(usable);
    const planes = (i: number, g: Gain): Planes => {
      const p = newPlanes(n, this.moving);
      align(frames[i]!, shift(i), g, p);
      return p;
    };
    const inverse = (i: number): Similarity | null => (shift(i) ? invert(shift(i)!) : null);
    const flat = flatGain(ref.hh);
    const rough = medianOf(picks.map((i) => planes(i, flat)), ref.hw, ref.hh);
    this.bg = medianOf(picks.map((i) => planes(i, measureGain(frames[i]!, inverse(i), rough.y))), ref.hw, ref.hh);
    this.noise = this.measureNoise();
    this.looks = frames.map((frame, i) => ({ frame, shift: shift(i), gain: measureGain(frame, inverse(i), this.bg!.y) }));
    if (this.moving) {
      // Bilder ohne sichere Lage: Lage aus den Nachbarn mitteln, sonst fallen sie heraus
      for (const [i, l] of this.looks.entries()) if (!shifts[i]) l.shift = between(shifts, i);
    }
  }

  private measureNoise(): number {
    const { frames } = this;
    const all: number[] = [];
    for (let k = 1; k <= 4; k++) {
      const i = Math.max(1, Math.floor((k * (frames.length - 1)) / 5));
      const a = frames[i - 1];
      const b = frames[i];
      if (!a || !b) continue;
      const d: number[] = [];
      // Waagerechte Nachbarn abziehen: Flackern und Wackeln fallen weitgehend heraus
      for (let o = 7; o < a.y.length - 2; o += 211) d.push(Math.abs(b.y[o]! - a.y[o]! - b.y[o + 2]! + a.y[o + 2]!));
      all.push((1.4826 * median(d)) / 2);
    }
    return Math.max(1.2, median(all));
  }

  /**
   * Welche Bahn ist der Versuch? Die besten Vorschläge werden mit weniger Bildern verfolgt und danach neu
   * bewertet; ist einer von Anfang an klar vorn, genügt er allein.
   */
  decide(): Candidate[] {
    const list = (this.proposals = this.propose());
    if (list.length === 0) return [];
    const { w, h } = this.frames[0]!;
    const looks = this.searched.map((i) => this.looks[i]!);
    const times = looks.map((l) => l.frame.time);
    const clear = list[0]!.rating > 0.5 && (list[1]?.rating ?? 0) < 0.25 * list[0]!.rating;
    const out: Candidate[] = [];
    for (const p of list.slice(0, clear ? 1 : 8)) {
      if (out.some((c) => c.rating > 0.9)) break;
      if (p.rating < 0.02 * list[0]!.rating) continue;
      const t = follow(looks, this.noise, this.seedOf(p, false), [], undefined, 1);
      if (!t) continue;
      const r = rateTrack(t, this.layers, times, w, h);
      // Zwei Vorschläge können auf dieselbe Bahn führen
      const twin = out.find((c) => sameWay(c.rough, t));
      const cand = { proposal: p, rough: t, ...r };
      if (!twin) out.push(cand);
      else if (r.rating > twin.rating) out[out.indexOf(twin)] = cand;
    }
    return (this.candidates = out.sort((a, b) => b.rating - a.rating));
  }

  /** Klarer Sieger? Dann geht es ohne Rückfrage weiter. */
  sure(): boolean {
    const [a, b] = this.candidates;
    return !!a && a.rating > 0.7 && (!b || b.rating < 0.7 * a.rating);
  }

  refine(c: Candidate, taps: readonly Known[] = [], others: readonly Track[] = []): Track | null {
    const points = c.rough.points.flatMap((p, k) => (p ? [{ i: this.searched[k]!, x: p.x, y: p.y, q: p.q }] : []));
    // Andere Vorschläge können dasselbe Objekt vor oder nach einer Verdeckung zeigen
    const have = new Set(points.map((p) => p.i));
    const hints: Known[] = this.candidates
      .flatMap((o) => (o === c ? [] : o.rough.points.flatMap((p, k): Known[] => (p ? [{ i: this.searched[k]!, x: p.x, y: p.y, q: p.q }] : []))))
      .concat(c.proposal.path.flatMap((b, k) => (b ? [{ i: this.searched[k]!, x: b.x, y: b.y }] : [])))
      .filter((p) => !have.has(p.i));
    return follow(this.looks, this.noise, { points, rx: c.rough.rx, ry: c.rough.ry, hints, template: c.rough.template }, taps, placesOf(others));
  }

  /**
   * Bahn des Dings, das der Nutzer angetippt hat. Weitere Tipps auf dasselbe Ding gelten als feste Punkte.
   * `others`: Bahnen, die schon anderen Objekten gehören.
   */
  pick(taps: readonly Known[], others: readonly Track[] = []): Track | null {
    const last = taps[taps.length - 1];
    if (!last) return null;
    const fits = (at: (i: number) => { x: number; y: number } | null | undefined, r: number): boolean =>
      taps.every((t) => {
        const p = at(t.i);
        return !!p && Math.hypot(p.x - t.x, p.y - t.y) < r;
      });
    const near = (i: number): number => nearestIndex(this.searched, i);
    // 1. eine schon verfolgte Bahn
    for (const c of this.candidates) {
      if (!fits((i) => c.rough.points[near(i)], Math.max(7, 0.9 * Math.min(c.rough.rx, c.rough.ry)))) continue;
      const t = this.refine(c, snap(taps, this.looks.length), others);
      if (t) return t;
    }
    // 2. ein bewegter Fleck an der getippten Stelle
    this.proposals ??= this.propose();
    for (const p of this.proposals) {
      if (!fits((i) => p.blobs[near(i)], Math.max(7, this.seedOf(p).rx * 0.9))) continue;
      const t = follow(this.looks, this.noise, this.seedOf(p), taps, placesOf(others));
      if (t) return t;
    }
    // 3. ein Ding, das im getippten Bild noch oder schon ruht: Bahnen bis dorthin verfolgen und vergleichen
    const resting = this.atRest(taps, others);
    if (resting) return resting;
    // 4. nur der Tipp selbst: Größe aus der Umgebung schätzen
    const r = this.sizeAt(last);
    return follow(this.looks, this.noise, { points: [...taps], rx: r, ry: r }, taps, placesOf(others), 3);
  }

  private atRest(taps: readonly Known[], others: readonly Track[]): Track | null {
    const list = this.proposals!.flatMap((p) => {
      const when = this.searched.filter((_, k) => p.blobs[k]);
      if (!when.length || !taps.every((t) => t.i < when[0]! || t.i > when[when.length - 1]!)) return [];
      // Gehört der Fleck schon einem anderen Objekt?
      const mine = p.blobs.filter((b, q) => b && !others.some((o) => near(o, this.searched[q]!, b))).length;
      const seen = p.blobs.filter((b) => b).length;
      return mine > 0.6 * seen ? [p] : [];
    });
    for (const p of list.sort((a, b) => b.rating - a.rating).slice(0, 4)) {
      const t = follow(this.looks, this.noise, this.seedOf(p), [], placesOf(others));
      if (t && taps.every((q) => near(t, q.i, q))) return t;
    }
    return null;
  }

  /** Halbe Größe des Dings an einer Stelle: kleinster Fleck, der sie enthält, sonst ein üblicher Wert */
  private sizeAt(t: Known): number {
    const { w } = this.frames[0]!;
    const k = nearestIndex(this.searched, t.i);
    const inside = (this.layers[k] ?? []).filter((b) => Math.hypot(b.x - t.x, b.y - t.y) < 5 + Math.sqrt(b.area) / 2);
    const best = inside.sort((a, b) => a.area - b.area)[0];
    const usual = 0.018 * w;
    return best ? Math.max(3, Math.min(0.08 * w, Math.sqrt(best.area) / 2)) : usual;
  }

  /** Startpunkte aus einem Vorschlag; `all` = Nummern aller Bilder, sonst nur die der ersten Suche */
  private seedOf(p: Proposal, all = true): Seed {
    const number = (list: (Blob | null)[]): { b: Blob; i: number }[] =>
      list.flatMap((b, k) => (b ? [{ b, i: all ? this.searched[k]! : k }] : []));
    const blobs = number(p.blobs);
    const area = median(blobs.map(({ b }) => b.area));
    // Bilder, in denen der Fleck ungewöhnlich groß oder klein ist, sind meist mit anderem verschmolzen
    const clean = blobs.filter(({ b }) => b.area > 0.55 * area && b.area < 1.8 * area);
    const half = (pick: (b: Blob) => number): number => Math.max(3, quantile(clean.map(({ b }) => pick(b)), 0.5) / 2 - 1);
    return {
      points: clean.map(({ b, i }) => ({ i, x: b.x, y: b.y })),
      rx: half((b) => b.box[2] - b.box[0]),
      ry: half((b) => b.box[3] - b.box[1]),
      hints: number(p.path).map(({ b, i }) => ({ i, x: b.x, y: b.y })),
    };
  }

  /** Bilder für den Hintergrund: dort dicht, wo sich viel bewegt. So prägt sich ein ruhendes Objekt nicht ein. */
  private pickSamples(usable: number[]): number[] {
    const { activity } = this;
    if (usable.length <= SAMPLES) return usable;
    const sorted = [...activity].sort((a, b) => a - b);
    const calm = sorted[Math.floor(sorted.length * 0.1)]!;
    const act = usable.map((i) => Math.max(0, activity[i]! - 1.15 * calm));
    const sum = act.reduce((a, b) => a + b, 0) || 1;
    const weight = act.map((a) => 0.25 / usable.length + (0.75 * Math.min(a, (4 * sum) / usable.length)) / sum);
    const total = weight.reduce((a, b) => a + b, 0);
    const out: number[] = [];
    let run = 0;
    for (const [k, i] of usable.entries()) {
      run += weight[k]!;
      if (run / total >= (out.length + 0.5) / SAMPLES) out.push(i);
    }
    return out;
  }

  /** Erste Suche über den ganzen Clip */
  propose(): Proposal[] {
    if (!this.bg) this.prepare();
    const { frames, looks } = this;
    const ref = frames[0]!;
    const finder = new BlobFinder(this.bg!);
    const p = newPlanes(ref.hw * ref.hh, this.moving);
    this.searched = [];
    this.layers = [];
    let next = -Infinity;
    for (const [i, l] of looks.entries()) {
      if (l.frame.time < next - 0.002) continue;
      next = l.frame.time + 1 / SEARCH_FPS;
      align(l.frame, l.shift, l.gain, p);
      this.searched.push(i);
      this.layers.push(finder.find(p));
    }
    return findProposals(this.layers, this.searched.map((i) => frames[i]!.time), ref.w, ref.h);
  }
}

/** Liegt die Stelle in diesem Bild auf dem Objekt der Bahn? */
function near(t: Track, i: number, at: { x: number; y: number }): boolean {
  const p = t.points[i];
  return !!p && Math.abs(p.x - at.x) < t.rx + 4 && Math.abs(p.y - at.y) < t.ry + 4;
}

function sameWay(a: Track, b: Track): boolean {
  let same = 0;
  let both = 0;
  for (const [i, p] of a.points.entries()) {
    const q = b.points[i];
    if (!p || !q) continue;
    both++;
    if (Math.hypot(p.x - q.x, p.y - q.y) < 4) same++;
  }
  return both > 3 && same > 0.6 * both;
}

function between(shifts: (Similarity | null)[], i: number): Similarity | null {
  let a = i;
  let b = i;
  while (a >= 0 && !shifts[a]) a--;
  while (b < shifts.length && !shifts[b]) b++;
  const p = shifts[a];
  const q = shifts[b];
  if (!p || !q) return p ?? q ?? null;
  const u = (i - a) / (b - a);
  const mix = (x: number, y: number): number => x + (y - x) * u;
  return { a: mix(p.a, q.a), b: mix(p.b, q.b), tx: mix(p.tx, q.tx), ty: mix(p.ty, q.ty) };
}

/** Wie viel hat sich bewegt? Zeilenweise gemittelt abgezogen, damit Flackern nicht zählt. */
function changeBetween(a: Frame, b: Frame): number {
  const { hw: w, hh: h } = a;
  let sum = 0;
  for (let j = 1; j < h; j += 3) {
    let mean = 0;
    let n = 0;
    for (let i = 1, o = j * w + 1; i < w; i += 3, o += 3) {
      mean += b.hy[o]! - a.hy[o]!;
      n++;
    }
    mean /= n;
    for (let i = 1, o = j * w + 1; i < w; i += 3, o += 3) sum += Math.min(40, Math.abs(b.hy[o]! - a.hy[o]! - mean));
  }
  return sum;
}
