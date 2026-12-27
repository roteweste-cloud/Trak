// Videobühne: zeigt das Video, zeichnet Maßstab und Bahn darüber und nimmt Tipps entgegen.

import { useEffect, useRef, useState } from 'preact/hooks';
import { useSignalEffect } from '@preact/signals';
import { clamp } from '../../core/math.ts';
import { apply, IDENTITY, invert, type Similarity } from '../../vision/similarity.ts';
import {
  active,
  aiming,
  bodies,
  ends,
  film,
  deep,
  motion,
  now,
  panel,
  pointing,
  zero,
  playing,
  progress,
  scale,
  shownFrame,
  step,
  still,
} from '../../state/app.ts';
import { pickAt, seek, video } from '../../state/measure.ts';
import { metresPerPixel } from '../../physics/scale.ts';
import { zeroHeight } from '../series.ts';

/** Lage des Videos in der Bühne */
interface Box {
  x: number;
  y: number;
  /** Bühnenpixel je Bildpunkt der Auswertung */
  k: number;
}

const LENS = 132;

export function VideoStage() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lens = useRef<HTMLCanvasElement>(null);
  const stillHost = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const gesture = useRef<{ x: number; y: number; from: number; mode: 'tipp' | 'wischen' | 'punkt' } | null>(null);

  useEffect(() => {
    const el = host.current!;
    el.prepend(video);
    const measure = (): void => setSize({ w: el.clientWidth, h: el.clientHeight });
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, []);

  const f = film.value;
  const box: Box | null = (() => {
    if (!f || !size.w || !size.h) return null;
    const k = Math.min(size.w / f.w, size.h / f.h);
    return { x: (size.w - f.w * k) / 2, y: (size.h - f.h * k) / 2, k };
  })();
  const boxRef = useRef(box);
  boxRef.current = box;

  const showStill = step.value === 2;
  useSignalEffect(() => {
    const c = still.value;
    const el = stillHost.current;
    if (!el) return;
    el.replaceChildren();
    if (c) el.append(c);
  });

  const shift = (): Similarity => (step.value === 2 ? IDENTITY : (film.value?.shifts[shownFrame.value] ?? IDENTITY));

  // Zeichnen
  useSignalEffect(() => {
    const c = canvas.current;
    const b = boxRef.current;
    // Abhängigkeiten auch dann lesen, wenn noch nichts zu zeichnen ist
    const scene = { f: film.value, ends: ends.value, scale: scale.value, bodies: bodies.value, active: active.value, t: now.value, step: step.value, m: motion.value, busy: progress.value, zero: deep.value && panel.value === 'energie' ? zeroLine() : null };
    if (!c || !b || !scene.f) return;
    draw(c, b, size, scene, shift());
  });
  useEffect(() => {
    const c = canvas.current;
    if (c && box && f)
      draw(c, box, size, { f, ends: ends.value, scale: scale.value, bodies: bodies.value, active: active.value, t: now.value, step: step.value, m: motion.value, busy: progress.value, zero: deep.value && panel.value === 'energie' ? zeroLine() : null }, shift());
  });

  const toImage = (e: PointerEvent): [number, number] => {
    const r = host.current!.getBoundingClientRect();
    const b = boxRef.current!;
    return [clamp((e.clientX - r.left - b.x) / b.k, 0, f!.w), clamp((e.clientY - r.top - b.y) / b.k, 0, f!.h)];
  };

  const magnify = (p: [number, number] | null): void => {
    const c = lens.current!;
    const s = still.value;
    const b = boxRef.current;
    if (!p || !s || !b || !f) {
      c.style.display = 'none';
      return;
    }
    const dpr = Math.min(2, devicePixelRatio || 1);
    c.width = c.height = LENS * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const zoom = 3 * b.k;
    const q = s.width / f.w;
    const half = LENS / 2 / zoom;
    ctx.fillStyle = '#0f1a33';
    ctx.fillRect(0, 0, LENS, LENS);
    ctx.drawImage(s, (p[0] - half) * q, (p[1] - half) * q, 2 * half * q, 2 * half * q, 0, 0, LENS, LENS);
    cross(ctx, LENS / 2, LENS / 2);
    const x = b.x + p[0] * b.k;
    const y = b.y + p[1] * b.k;
    // Über dem Finger; ganz oben im Bild daneben
    const above = y - LENS - 44 >= 4;
    const left = above ? x - LENS / 2 : x > size.w / 2 ? x - LENS - 60 : x + 60;
    c.style.display = 'block';
    c.style.transform = `translate(${clamp(left, 4, size.w - LENS - 4)}px, ${above ? y - LENS - 44 : 4}px)`;
  };

  const setsPoints = step.value === 2 && !progressBlocks();

  const down = (e: PointerEvent): void => {
    if (!box || !f || !e.isPrimary) return;
    host.current!.setPointerCapture(e.pointerId);
    if (setsPoints) {
      gesture.current = { x: e.clientX, y: e.clientY, from: 0, mode: 'punkt' };
      aiming.value = true;
      magnify(toImage(e));
    } else gesture.current = { x: e.clientX, y: e.clientY, from: now.value, mode: 'tipp' };
  };
  const move = (e: PointerEvent): void => {
    const g = gesture.current;
    if (!g || !e.isPrimary) return;
    if (g.mode === 'punkt') return magnify(toImage(e));
    if (step.value < 3 || progress.value) return;
    if (g.mode === 'tipp' && Math.abs(e.clientX - g.x) > 10) g.mode = 'wischen';
    if (g.mode === 'wischen') {
      const m = step.value === 4 ? motion.value : null;
      const from = m ? m.start : f!.times[0]!;
      const to = m ? m.start + m.to : f!.times[f!.times.length - 1]!;
      void seek(clamp(g.from + ((e.clientX - g.x) / (size.w * 0.8)) * (to - from), from, to));
    }
  };
  const up = (e: PointerEvent): void => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || !e.isPrimary) return;
    const p = toImage(e);
    if (g.mode === 'punkt') {
      magnify(null);
      aiming.value = false;
      return setEnd(p);
    }
    if (g.mode !== 'tipp' || progress.value) return;
    const [x, y] = apply(invert(shift()), p[0], p[1]);
    if (step.value === 4 && pointing.value === 'null') {
      zero.value = y;
      pointing.value = null;
    } else if (step.value === 4 && pointing.value === 'objekt') {
      pointing.value = null;
      void pickAt(x, y, true);
    } else if (step.value === 3) void pickAt(x, y);
  };
  const cancel = (): void => {
    gesture.current = null;
    aiming.value = false;
    magnify(null);
  };

  return (
    <div
      ref={host}
      class="lr-stage tk-video"
      data-busy={progress.value && !showStill ? '' : undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
    >
      <div ref={stillHost} class="tk-still" hidden={!showStill} />
      <canvas ref={canvas} class="tk-over" aria-hidden="true" />
      <canvas ref={lens} class="tk-lens" aria-hidden="true" />
      {step.value >= 3 && !progress.value && f && <Timebar />}
    </div>
  );
}

/** Beim Öffnen gibt es noch kein Bild zum Tippen. */
const progressBlocks = (): boolean => !still.value;

/** Setzt ein Ende des Maßstabs. Sind schon beide gesetzt, rückt das nähere nach. */
function setEnd(p: [number, number]): void {
  const e = ends.value;
  if (e.length < 2) {
    if (e[0] && Math.hypot(e[0][0] - p[0], e[0][1] - p[1]) < 8) ends.value = [p];
    else ends.value = [...e, p];
    return;
  }
  const [a, b] = e as [[number, number], [number, number]];
  const nearA = Math.hypot(a[0] - p[0], a[1] - p[1]) < Math.hypot(b[0] - p[0], b[1] - p[1]);
  ends.value = nearA ? [p, b] : [a, p];
}

function Timebar() {
  const f = film.value!;
  const m = step.value === 4 ? motion.value : null;
  const from = m ? m.start : f.times[0]!;
  const to = m ? m.start + m.to : f.times[f.times.length - 1]!;
  const share = clamp((now.value - from) / Math.max(1e-6, to - from), 0, 1);
  const track = useRef<HTMLDivElement>(null);
  const go = (e: PointerEvent): void => {
    if (e.type === 'pointermove' && !e.buttons) return;
    e.stopPropagation();
    if (e.type === 'pointerdown') track.current!.setPointerCapture(e.pointerId);
    const r = track.current!.getBoundingClientRect();
    void seek(from + clamp((e.clientX - r.left - 12) / (r.width - 24), 0, 1) * (to - from));
  };
  const nudge = (e: KeyboardEvent): void => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    void seek(clamp(f.times[clamp(shownFrame.value + d, 0, f.times.length - 1)]!, from, to));
  };
  return (
    <div
      ref={track}
      class="tk-time"
      role="slider"
      tabIndex={0}
      aria-label="Zeit im Video"
      aria-valuemin={0}
      aria-valuemax={Math.round((to - from) * 1000) / 1000}
      aria-valuenow={Math.round((now.value - from) * 1000) / 1000}
      data-playing={playing.value ? '' : undefined}
      onPointerDown={go}
      onPointerMove={go}
      onPointerUp={(e) => e.stopPropagation()}
      onKeyDown={nudge}
    >
      <i style={{ width: `calc(12px + (100% - 24px) * ${share})` }} />
      <b style={{ left: `calc(12px + (100% - 24px) * ${share})` }} />
    </div>
  );
}

function cross(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  for (const [w, color] of [
    [4, 'rgba(9,16,36,.8)'],
    [1.75, '#ffd166'],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      ctx.moveTo(x + dx * 5, y + dy * 5);
      ctx.lineTo(x + dx * 17, y + dy * 17);
    }
    ctx.stroke();
  }
}

/** Punktformen unterscheiden Objekte auch ohne Farbe. */
export function marker(ctx: CanvasRenderingContext2D, kind: number, x: number, y: number, r: number): void {
  ctx.beginPath();
  if (kind === 1) ctx.rect(x - r * 0.9, y - r * 0.9, 1.8 * r, 1.8 * r);
  else if (kind === 2) {
    ctx.moveTo(x, y - 1.2 * r);
    ctx.lineTo(x + 1.15 * r, y + 0.85 * r);
    ctx.lineTo(x - 1.15 * r, y + 0.85 * r);
    ctx.closePath();
  } else if (kind === 3) {
    ctx.moveTo(x, y - 1.3 * r);
    ctx.lineTo(x + 1.3 * r, y);
    ctx.lineTo(x, y + 1.3 * r);
    ctx.lineTo(x - 1.3 * r, y);
    ctx.closePath();
  } else ctx.arc(x, y, r, 0, 7);
}

interface Scene {
  f: NonNullable<typeof film.value>;
  ends: [number, number][];
  scale: typeof scale.value;
  bodies: typeof bodies.value;
  active: number;
  t: number;
  step: number;
  m: typeof motion.value;
  busy: unknown;
  /** Nullhöhe im Bezugsbild */
  zero: number | null;
}

function zeroLine(): number | null {
  const k = metresPerPixel(scale.value);
  if (zero.value !== null) return zero.value;
  return k && Number.isFinite(zeroHeight.value) ? -zeroHeight.value / k : null;
}

function draw(c: HTMLCanvasElement, b: Box, size: { w: number; h: number }, s: Omit<Scene, 'f'> & { f: Scene['f'] | null }, shift: Similarity): void {
  const f = s.f;
  if (!f) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = Math.round(size.w * dpr);
  const H = Math.round(size.h * dpr);
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const ctx = c.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size.w, size.h);
  const at = (x: number, y: number): [number, number] => {
    const [u, v] = apply(shift, x, y);
    return [b.x + u * b.k, b.y + v * b.k];
  };

  // Maßstab
  if (s.step === 2) {
    const e = s.ends.map((p) => at(p[0], p[1]));
    if (e.length === 2) {
      for (const [w, col] of [[6, 'rgba(9,16,36,.7)'], [3, '#ffd166']] as const) {
        ctx.strokeStyle = col;
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(...e[0]!);
        ctx.lineTo(...e[1]!);
        ctx.stroke();
      }
    }
    for (const p of e) cross(ctx, ...p);
    return;
  }
  if (s.busy) return;
  if (s.zero !== null) {
    const l = at(0, s.zero);
    const r = at(f.w, s.zero);
    ctx.setLineDash([9, 6]);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#b892ff';
    ctx.beginPath();
    ctx.moveTo(...l);
    ctx.lineTo(...r);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Bahnen: helle Punkte mit dunklem Rand, das gezeigte Bild hervorgehoben
  let here = 0;
  for (let i = 1; i < f.times.length; i++) if (Math.abs(f.times[i]! - s.t) < Math.abs(f.times[here]! - s.t)) here = i;
  s.bodies.forEach((body, k) => {
    const t = body.track;
    const mine = k === s.active;
    ctx.globalAlpha = mine ? 1 : 0.6;
    const every = Math.max(1, Math.round(f.fps / 40));
    const m = mine && s.step === 4 ? s.m : null;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(9,16,36,.85)';
    for (let i = 0; i < t.x.length; i++) {
      if (Number.isNaN(t.x[i]!) || (i % every !== 0 && i !== here)) continue;
      if (m && (f.times[i]! < m.start - 1e-6 || f.times[i]! > m.start + m.to + 1e-6)) continue;
      const p = at(t.x[i]!, t.y[i]!);
      ctx.fillStyle = t.q[i]! < 0.35 ? '#fbbf24' : i <= here ? '#5cc8ff' : 'rgba(255,255,255,.75)';
      marker(ctx, k, p[0], p[1], 3.6);
      ctx.fill();
      ctx.stroke();
    }
    if (!Number.isNaN(t.x[here]!)) {
      const p = at(t.x[here]!, t.y[here]!);
      if (mine) c.dataset.here = JSON.stringify(p.map(Math.round));
      const r = Math.max(9, (Math.max(t.rx, t.ry) + 2) * b.k);
      for (const [w, col] of [[5, 'rgba(9,16,36,.7)'], [2.5, '#5cc8ff']] as const) {
        ctx.strokeStyle = col;
        ctx.lineWidth = w;
        marker(ctx, 0, p[0], p[1], r);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  });
}
