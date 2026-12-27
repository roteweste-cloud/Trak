// Eine Messung vom Video bis zur Bahn. Hier laufen Datei, Videoelement und Rechenprozess zusammen.

import { effect } from '@preact/signals';
import { lerp } from '../core/math.ts';
import { FrameReader, ReadAborted } from '../media/frame-reader.ts';
import { ActivityMeter, chooseFrames, MAX_FRAMES } from '../media/motion-range.ts';
import { realTime, type SlomoChoice, type Source } from '../media/real-time.ts';
import { readTimeline } from '../media/timeline.ts';
import { metresPerPixel, type Scale } from '../physics/scale.ts';
import type { Known } from '../vision/follow.ts';
import { analysisSize } from '../vision/frame.ts';
import { apply, reach } from '../vision/similarity.ts';
import { VisionClient } from '../workers/vision-client.ts';
import type { Decision, PlainTrack } from '../workers/protocol.ts';
import * as app from './app.ts';
import { drop, load, save } from './store.ts';

export const video = document.createElement('video');
const reader = new FrameReader(video);
const vision = new VisionClient();

/** iPad Air 2 und andere ältere Geräte rechnen mit kleineren Bildern. */
const LONG_SIDE = 'OffscreenCanvas' in window ? 640 : 480;
const DAY = 24 * 3600_000;

let run = 0;
let stop: AbortController | null = null;
let file: Blob | null = null;
/** Bilder liegen im Rechenprozess (nach einem Neuladen erst wieder auf Wunsch) */
let framesReady: Promise<void> | null = null;
/** erstes Bild der letzten Messung: Steht die Kamera noch gleich, gilt der Maßstab weiter */
let lastView: { w: number; h: number; rgba: Uint8ClampedArray; scale: Scale } | null = null;

interface Saved {
  at: number;
  source: Source;
  choice: SlomoChoice;
  step: app.Step;
  film: app.Film | null;
  finding: app.Finding;
  scale: Scale | null;
  noScale: boolean;
  bodies: app.Body[];
  active: number;
  trim: { from: number | null; to: number | null };
  more?: { deep: boolean; charts: typeof app.charts.value; zero: number | null; formulas: [string, string] };
}

function clear(): void {
  archive();
  run++;
  stop?.abort();
  stop = null;
  pause();
  vision.reset();
  framesReady = null;
  app.film.value = null;
  app.still.value = null;
  app.progress.value = null;
  app.finding.value = 'laeuft';
  app.askSlomo.value = false;
  app.ends.value = [];
  app.scale.value = null;
  app.noScale.value = false;
  app.scaleKept.value = false;
  app.bodies.value = [];
  app.active.value = 0;
  app.trim.value = { from: null, to: null };
  app.showSlope.value = false;
  app.showFit.value = false;
  app.fitKind.value = {};
  app.deep.value = false;
  app.panel.value = 'kurven';
  app.charts.value = null;
  app.focus.value = 0;
  app.zero.value = null;
  app.formulas.value = ['', ''];
  app.pointing.value = null;
}

const KEEP = 10;

/** Fertige Messung zu den früheren legen: nur Messwerte, ohne Video */
function archive(): void {
  const f = app.film.value;
  if (!f || !app.motion.value || app.finding.value !== 'sicher') return;
  const list = app.past.value;
  const count = Math.max(0, ...list.map((p) => Number(/\d+/.exec(p.name)?.[0] ?? 0)));
  const entry: app.Past = {
    id: `v${f.times[0]}-${Date.now()}`,
    name: `Versuch ${count + 1}`,
    at: Date.now(),
    scale: metresPerPixel(app.scale.value),
    times: f.times,
    bodies: app.bodies.value.map(({ track, kind, mass }) => ({ track, kind, mass })),
    trim: app.trim.value,
  };
  app.past.value = [entry, ...list].slice(0, KEEP);
  void save('frueher', app.past.value);
}

class Problem extends Error {}

export async function begin(film: Blob, source: Source, choice: SlomoChoice = null, saved?: Saved): Promise<void> {
  const kept = lastView;
  clear();
  const mine = run;
  const current = (): boolean => mine === run;
  file = film;
  app.view.value = 'messung';
  app.step.value = 2;
  app.progress.value = { text: 'Video wird geöffnet', share: 0 };
  try {
    const tl = await readTimeline(film);
    if (!current()) return;
    if (!tl) throw new Problem('Dieses Video kann Trak nicht lesen. Nimm ein MP4-, MOV- oder WebM-Video.');
    await reader.open(film, tl);
    if (!current()) return;
    const rt = realTime(tl, source, choice);
    const size = analysisSize(tl.width, tl.height, LONG_SIDE);
    const abort = (stop = new AbortController());

    let index = saved?.film?.index;
    if (!index) {
      let range: [number, number] | null = null;
      if (rt.usable.length > MAX_FRAMES) {
        const meter = new ActivityMeter();
        const small = analysisSize(tl.width, tl.height, 128);
        await reader.read({
          wanted: rt.usable,
          width: small.w,
          height: small.h,
          rough: true,
          signal: abort.signal,
          onFrame: (i, img) => meter.add(i, img),
          onProgress: (s) => current() && (app.progress.value = { text: 'Trak sucht die Bewegung im Video', share: s }),
        });
        if (!current()) return;
        range = meter.range(rt.times);
      }
      index = chooseFrames(rt, range);
    }
    if (index.length < 8) throw new Problem('Das Video ist zu kurz. Filme etwas länger.');

    await reader.show(tl.times[index[0]!]!);
    if (!current()) return;
    app.still.value = snapshot(tl.width, tl.height);
    app.film.value = saved?.film ?? {
      source,
      choice,
      ...size,
      index,
      fileTimes: index.map((i) => tl.times[i]!),
      times: index.map((i) => rt.times[i]!),
      shifts: index.map(() => null),
      fps: rt.fps,
      slomo: rt.slomo,
    };
    app.now.value = app.film.value.times[0]!;
    if (saved?.film) {
      app.scale.value = saved.scale;
      app.ends.value = saved.scale ? [saved.scale.a, saved.scale.b] : [];
      app.noScale.value = saved.noScale;
      app.bodies.value = saved.bodies;
      app.active.value = saved.active;
      app.trim.value = saved.trim;
      if (saved.more) {
        app.deep.value = saved.more.deep;
        app.charts.value = saved.more.charts;
        app.zero.value = saved.more.zero;
        app.formulas.value = saved.more.formulas;
      }
      if (saved.bodies.length) {
        app.finding.value = saved.finding;
        app.progress.value = null;
        app.step.value = saved.step;
        showStart();
        return;
      }
    } else {
      app.askSlomo.value = rt.unsure;
      void keepFilm(film);
    }
    if (kept && !app.scale.value) await takeOverScale(kept);
    if (!current()) return;

    framesReady = readFrames(mine, 0.85);
    await framesReady;
    if (!current()) return;
    app.progress.value = { text: 'Trak verfolgt das Objekt', share: 0.9 };
    settle(await vision.ask({ kind: 'decide' }));
  } catch (e) {
    if (!current() || e instanceof ReadAborted) return;
    console.warn(e);
    app.progress.value = null;
    app.view.value = 'start';
    app.step.value = 1;
    app.say(e instanceof Problem ? e.message : 'Das hat nicht geklappt. Versuche es noch einmal.', 5000);
  }
}

/** Liest die Bilder der Messung in den Rechenprozess. */
async function readFrames(mine: number, share: number): Promise<void> {
  const f = app.film.value!;
  const at = new Map(f.index.map((v, k) => [v, k]));
  const abort = (stop ??= new AbortController());
  await vision.ask({ kind: 'start' });
  const sent: Promise<unknown>[] = [];
  const waiting = new Map<number, ImageData>();
  let next = 0;
  const missing = new Set<number>();
  // Der Rechenprozess braucht die Bilder der Reihe nach; Nachzügler warten im Zwischenspeicher.
  const flush = (): void => {
    for (; next < f.index.length; next++) {
      const img = waiting.get(next);
      if (!img && !missing.has(next)) return;
      waiting.delete(next);
      if (!img) continue;
      const buf = img.data.buffer as ArrayBuffer;
      sent.push(vision.ask({ kind: 'frame', w: img.width, h: img.height, index: f.index[next]!, time: f.times[next]!, rgba: buf }, [buf]));
    }
  };
  const lost = await reader.read({
    wanted: f.index,
    width: f.w,
    height: f.h,
    signal: abort.signal,
    onFrame: (i, img) => {
      waiting.set(at.get(i)!, img);
      flush();
    },
    onProgress: (s) => mine === run && (app.progress.value = { text: 'Trak liest das Video', share: s * share }),
  });
  if (mine !== run) return;
  for (const i of lost) missing.add(at.get(i)!);
  flush();
  await Promise.all(sent);
  if (missing.size) {
    // Fehlende Bilder gehören nicht zur Messung
    const keep = f.index.map((_, k) => k).filter((k) => !missing.has(k));
    if (keep.length < 8) throw new Problem('Das Video ließ sich nicht vollständig lesen.');
    app.film.value = {
      ...f,
      index: keep.map((k) => f.index[k]!),
      fileTimes: keep.map((k) => f.fileTimes[k]!),
      times: keep.map((k) => f.times[k]!),
      shifts: keep.map((k) => f.shifts[k]!),
    };
  }
}

function settle(d: Decision): void {
  app.film.value = { ...app.film.value!, shifts: d.shifts };
  app.progress.value = null;
  const best = d.tracks[0];
  if (best) app.bodies.value = [newBody(best, [])];
  app.finding.value = !best ? 'nichts' : d.sure ? 'sicher' : 'fraglich';
  if (app.step.value === 3) showMiddle();
}

const newBody = (track: PlainTrack, taps: Known[]): app.Body => ({ id: Date.now() + Math.random(), track, taps, kind: null, mass: null });

/** Ist alles beisammen, geht es von selbst weiter. */
effect(() => {
  if (app.view.value !== 'messung') return;
  const scaled = !!app.scale.value || app.noScale.value;
  if (app.step.value === 2 && scaled && !app.askSlomo.value) goTo(3);
  if (app.step.value === 3 && app.finding.value === 'sicher' && !app.progress.value) goTo(4);
});

export function goTo(s: app.Step): void {
  pause();
  if (s === 1) {
    app.view.value = 'start';
    app.step.value = 1;
    return;
  }
  if (!app.film.value) return;
  if (s === 4 && !app.bodies.value.length) return;
  app.view.value = 'messung';
  app.step.value = s;
  if (s === 3 && !app.progress.value) showMiddle();
  if (s === 4) showStart();
}

/** Bahn bestätigt */
export function confirm(): void {
  app.finding.value = 'sicher';
  if (app.step.value !== 4) goTo(4);
}

/** Von Hand zu einem früheren Schritt zurück: nicht gleich wieder weiterspringen */
export function revisit(s: app.Step): void {
  if (s === 3 && app.finding.value === 'sicher') app.finding.value = 'fraglich';
  if (s === 2) {
    app.scale.value = null;
    app.noScale.value = false;
    app.scaleKept.value = false;
    void seek(app.film.value?.times[0] ?? 0);
  }
  goTo(s);
}

function showMiddle(): void {
  const b = app.bodies.value[app.active.value];
  const f = app.film.value;
  if (!f) return;
  const seen = b ? [...b.track.x.keys()].filter((i) => !Number.isNaN(b.track.x[i]!)) : [];
  void seek(f.times[seen.length ? seen[Math.floor(seen.length * 0.5)]! : f.times.length >> 1]!);
}

function showStart(): void {
  const m = app.motion.value;
  void seek(m ? lerp(m.start, m.start + m.to, 0.4) : app.film.value!.times[0]!);
}

export function setScale(metres: number): void {
  const [a, b] = app.ends.value;
  if (!a || !b) return;
  const s: Scale = { a, b, metres };
  if (metresPerPixel(s) === null) return app.say('Die beiden Enden liegen zu nah beieinander.');
  app.scale.value = s;
  app.noScale.value = false;
}

/** Tipp auf ein Objekt im gezeigten Bild; Koordinaten im Bezugsbild. `add`: als weiteres Objekt */
export async function pickAt(x: number, y: number, add = false): Promise<void> {
  const f = app.film.value;
  if (!f || app.progress.value) return;
  pause();
  const mine = run;
  const i = app.shownFrame.value;
  const tap: Known = { i, x, y };
  const list = app.bodies.value;
  const me = add ? list.length : Math.min(app.active.value, list.length);
  const old = list[me];
  const others = list.filter((_, k) => k !== me).map((b) => b.track);
  app.progress.value = { text: 'Trak verfolgt das Objekt', share: framesReady ? 0.8 : 0 };
  try {
    framesReady ??= readFrames(mine, 0.8);
    await framesReady;
    if (mine !== run) return;
    const at = (t: PlainTrack, k: Known): number => Math.hypot(t.x[k.i]! - k.x, t.y[k.i]! - k.y);
    let track: PlainTrack | null = null;
    let taps = [tap];
    // Erst als weiterer Punkt derselben Bahn, sonst als neues Objekt
    const before = old?.taps.filter((t) => t.i !== i) ?? [];
    if (before.length) {
      const both = [...before, tap];
      track = await vision.ask({ kind: 'pick', taps: both, others });
      if (track && both.every((k) => at(track!, k) < 1.5 * Math.max(track!.rx, track!.ry) + 4)) taps = both;
      else track = null;
    }
    track ??= await vision.ask({ kind: 'pick', taps, others });
    if (mine !== run) return;
    app.progress.value = null;
    const seen = track ? track.x.filter((v) => !Number.isNaN(v)).length : 0;
    if (!track || seen < 4) {
      app.say(add ? 'Hier finde ich kein weiteres Objekt.' : 'Hier finde ich kein Objekt, das sich bewegt.');
      return;
    }
    const next = [...list];
    next[me] = old ? { ...old, track, taps } : newBody(track, taps);
    app.bodies.value = next;
    app.active.value = add ? app.active.value : me;
    if (add) {
      // Beide gleich übereinander zeigen, dafür ist das zweite Objekt meist da
      const ids = app.motions.value[app.active.value]?.kind === 'wurf' ? ['x-t', 'y-t'] : ['s-t', 'v-t'];
      const all = next.map((_, k) => k).filter((k) => (app.motions.value[k]?.kind === 'wurf') === (ids[0] === 'x-t'));
      app.charts.value = [all.map((of) => ({ of, id: ids[0]! })), all.map((of) => ({ of, id: ids[1]! }))];
    }
    if (app.step.value === 3) app.finding.value = 'fraglich';
  } catch (e) {
    if (mine !== run) return;
    console.warn(e);
    app.progress.value = null;
    framesReady = null;
    app.say('Das hat nicht geklappt. Tippe noch einmal.');
  }
}

/** Antwort auf „Mit Slo-Mo gefilmt?“ */
export function answerSlomo(choice: SlomoChoice): void {
  if (choice === 1 || !file) app.askSlomo.value = false;
  else void begin(file, app.film.value?.source ?? 'datei', choice);
}

function snapshot(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const k = Math.min(1, 1920 / Math.max(w, h));
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
  return c;
}

/** Bild in Auswertegröße; Grundlage für „Steht die Kamera noch gleich?“ */
function smallView(): { w: number; h: number; rgba: Uint8ClampedArray } | null {
  const f = app.film.value;
  const s = app.still.value;
  if (!f || !s) return null;
  const c = document.createElement('canvas');
  c.width = f.w;
  c.height = f.h;
  const ctx = c.getContext('2d', { alpha: false })!;
  ctx.drawImage(s, 0, 0, f.w, f.h);
  return { w: f.w, h: f.h, rgba: ctx.getImageData(0, 0, f.w, f.h).data };
}

async function takeOverScale(kept: NonNullable<typeof lastView>): Promise<void> {
  const v = smallView();
  if (!v || v.w !== kept.w || v.h !== kept.h) return;
  const before = kept.rgba.slice().buffer as ArrayBuffer;
  const nowBuf = v.rgba.buffer as ArrayBuffer;
  const move = await vision.ask({ kind: 'match', w: v.w, h: v.h, before, now: nowBuf }, [before, nowBuf]).catch(() => null);
  // Etwas verschoben ist erlaubt, die Enden wandern mit. Anderer Abstand zum Versuch dagegen nicht.
  if (!move || reach(move, v.w, v.h) > 0.12 * v.w || Math.abs(Math.hypot(move.a, move.b) - 1) > 0.02) return;
  const { a, b, metres } = kept.scale;
  const s: Scale = { a: apply(move, a[0], a[1]), b: apply(move, b[0], b[1]), metres };
  app.ends.value = [s.a, s.b];
  app.scaleKept.value = true;
  app.scale.value = s;
}

/** Vor dem nächsten Versuch: Ansicht und Maßstab merken */
export function rememberView(): void {
  const v = smallView();
  const s = app.scale.value;
  if (v && s) lastView = { ...v, scale: s };
}

// ───────────── Zeigen und Abspielen ─────────────

let wanted: number | null = null;
let seeking = false;

/** Zeigt die Stelle zur echten Zeit t; schnelle Folgen überspringen Zwischenstände. */
export async function seek(t: number): Promise<void> {
  const f = app.film.value;
  if (!f) return;
  pause();
  const k = nearest(f.times, t);
  app.now.value = t;
  wanted = f.fileTimes[k]!;
  if (seeking || app.progress.value) return;
  seeking = true;
  while (wanted !== null) {
    const go = wanted;
    wanted = null;
    await reader.show(go);
  }
  seeking = false;
}

function nearest(list: readonly number[], v: number): number {
  let best = 0;
  for (let i = 1; i < list.length; i++) if (Math.abs(list[i]! - v) < Math.abs(list[best]! - v)) best = i;
  return best;
}

let ticking = 0;

export function pause(): void {
  if (!app.playing.value) return;
  cancelAnimationFrame(ticking);
  video.pause();
  app.playing.value = false;
}

/** Spielt den gemessenen Teil ab, schnelle Aufnahmen in Zeitlupe. */
export async function play(): Promise<void> {
  const f = app.film.value;
  if (!f || app.progress.value) return;
  const m = app.motion.value;
  const from = app.step.value === 4 && m ? m.start : f.times[0]!;
  const to = app.step.value === 4 && m ? m.start + m.to : f.times[f.times.length - 1]!;
  const n = f.times.length - 1;
  // Datei- zu echter Zeit ist im ausgewerteten Teil gleichmäßig
  const speed = (f.fileTimes[n]! - f.fileTimes[0]!) / (f.times[n]! - f.times[0]!);
  const toFile = (t: number): number => f.fileTimes[0]! + (t - f.times[0]!) * speed;
  const start = app.now.value >= to - 0.03 || app.now.value < from ? from : app.now.value;
  await reader.show(toFile(start));
  const stretched = reader.toShown(1);
  // 30 Bilder je Sekunde zeigen: 120er-Aufnahmen laufen damit in vierfacher Zeitlupe
  const slow = Math.min(1, 45 / f.fps);
  try {
    video.playbackRate = Math.max(0.1, stretched * speed * slow);
  } catch {
    video.playbackRate = 1;
  }
  app.playing.value = true;
  await video.play().catch(() => undefined);
  const tick = (): void => {
    if (!app.playing.value) return;
    const t = f.times[0]! + (video.currentTime / stretched - f.fileTimes[0]!) / speed;
    app.now.value = Math.min(to, Math.max(from, t));
    if (t >= to || video.ended) {
      pause();
      void seek(to);
      return;
    }
    ticking = requestAnimationFrame(tick);
  };
  ticking = requestAnimationFrame(tick);
}

// ───────────── Speichern ─────────────

async function keepFilm(f: Blob): Promise<void> {
  await drop('stand');
  await save('film', f);
}

let timer = 0;
effect(() => {
  const f = app.film.value;
  const state: Omit<Saved, 'at'> | null = f && {
    source: f.source,
    choice: f.choice,
    step: app.step.value,
    film: f,
    finding: app.finding.value,
    scale: app.scale.value,
    noScale: app.noScale.value,
    bodies: app.bodies.value,
    active: app.active.value,
    trim: app.trim.value,
    more: { deep: app.deep.value, charts: app.charts.value, zero: app.zero.value, formulas: app.formulas.value },
  };
  if (!state || app.view.value !== 'messung') return;
  clearTimeout(timer);
  timer = window.setTimeout(() => void save('stand', { ...state, at: Date.now() }), 250);
});

export interface Resumable {
  open(): Promise<void>;
  /** gerade eben unterbrochen: ohne Nachfrage weiter */
  fresh: boolean;
}

/** Liegt eine unterbrochene Messung auf dem Gerät? Alte Videos werden dabei gelöscht. */
export async function findSaved(): Promise<Resumable | null> {
  app.past.value = (await load<app.Past[]>('frueher')) ?? [];
  const s = await load<Saved>('stand');
  if (!s || Date.now() - s.at > DAY) {
    await drop('stand');
    await drop('film');
    return null;
  }
  const f = await load<Blob>('film');
  if (!f) return null;
  return { fresh: Date.now() - s.at < 10 * 60_000, open: () => begin(f, s.source, s.choice, s) };
}

/** Objekt wieder entfernen; eins bleibt immer übrig. */
export function removeBody(k: number): void {
  if (app.bodies.value.length < 2) return;
  app.bodies.value = app.bodies.value.filter((_, i) => i !== k);
  app.active.value = Math.min(app.active.value, app.bodies.value.length - 1);
  app.charts.value = null;
}

export async function forget(): Promise<void> {
  clear();
  file = null;
  reader.close();
  await drop('stand');
  await drop('film');
}

/** Von der Startseite zurück in die offene Messung */
export function reopen(): void {
  app.view.value = 'messung';
  goTo(app.bodies.value.length && app.finding.value === 'sicher' ? 4 : app.scale.value || app.noScale.value ? 3 : 2);
}
