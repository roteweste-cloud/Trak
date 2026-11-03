/**
 * Video-Bühne: zeigt das Bild, zoomt mit zwei Fingern (Pinch), schiebt mit zwei Fingern,
 * hat verschiebbare Griffe und eine Lupe, die versetzt über dem Finger erscheint.
 * Alles über Pointer Events: Finger, Apple Pencil und Maus funktionieren gleich.
 */
import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import type { DisplayImage, Vec2 } from '../core/types';
import { project } from '../state/project';
import { Icon } from './Icons';

export interface StageHandle {
  id: string;
  pos: Vec2;
  color: string;
  shape?: 'circle' | 'square' | 'diamond';
  /** Versatz der sichtbaren Fläche gegenüber `pos` in Bildschirm-Pixeln (kleine Objekte: Griffe nach außen). */
  offset?: Vec2;
}

export interface ViewApi {
  /** Video-Pixel → Bildschirm (CSS-Pixel im Canvas) */
  toScreen(p: Vec2): Vec2;
  toVideo(p: Vec2): Vec2;
  /** Bildschirm-Pixel je Video-Pixel */
  scale: number;
  width: number;
  height: number;
}

export interface StageProps {
  draw?: (ctx: CanvasRenderingContext2D, v: ViewApi) => void;
  handles?: StageHandle[];
  onHandleDown?: (id: string) => void;
  onHandleMove?: (id: string, pos: Vec2) => void;
  onHandleUp?: (id: string) => void;
  onTap?: (pos: Vec2) => void;
  /** Beim Drücken Lupe zeigen und erst beim Loslassen übernehmen. */
  aim?: boolean;
  /** Ein Finger im freien Bild schiebt die Ansicht. */
  panWithOneFinger?: boolean;
  hint?: string;
}

const view = signal({ z: 1, tx: 0, ty: 0 });
const aimState = signal<{ sx: number; sy: number; vp: Vec2; handle: boolean } | null>(null);

export function resetView(): void {
  view.value = { z: 1, tx: 0, ty: 0 };
}

const LUPE_R = 64;
const LUPE_ZOOM = 3.2;

export function Stage(props: StageProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef({ w: 300, h: 200, dpr: 1 });
  const propsRef = useRef(props);
  propsRef.current = props;
  const paintRef = useRef<() => void>(() => undefined);

  const meta = project.meta.value;
  const image = project.image.value as DisplayImage | null;
  const v = view.value;
  void aimState.value; // Lupe: Änderungen lösen ein Neuzeichnen aus

  const pointers = useRef(new Map<number, Vec2>());
  const gesture = useRef<
    | { kind: 'none' }
    | { kind: 'handle'; id: string; grab: Vec2; off: Vec2 }
    | { kind: 'bg'; start: Vec2; t: number; moved: boolean; startView: { tx: number; ty: number } }
    | { kind: 'pinch'; d0: number; mid0: Vec2; z0: number; tx0: number; ty0: number }
  >({ kind: 'none' });

  function geometry() {
    const { w, h } = sizeRef.current;
    const vw = meta?.width ?? 1;
    const vh = meta?.height ?? 1;
    const base = Math.min(w / vw, h / vh);
    const cur = view.peek();
    const S = base * cur.z;
    const toScreen = (p: Vec2): Vec2 => ({ x: w / 2 + (p.x - vw / 2) * S + cur.tx, y: h / 2 + (p.y - vh / 2) * S + cur.ty });
    const toVideo = (p: Vec2): Vec2 => ({ x: (p.x - w / 2 - cur.tx) / S + vw / 2, y: (p.y - h / 2 - cur.ty) / S + vh / 2 });
    return { w, h, vw, vh, base, S, toScreen, toVideo, cur };
  }

  function clampView(z: number, tx: number, ty: number) {
    const { w, h } = sizeRef.current;
    const vw = meta?.width ?? 1;
    const vh = meta?.height ?? 1;
    const base = Math.min(w / vw, h / vh);
    const S = base * z;
    const maxX = Math.max(0, (vw * S) / 2 + w / 2 - 60);
    const maxY = Math.max(0, (vh * S) / 2 + h / 2 - 60);
    return { z, tx: Math.max(-maxX, Math.min(maxX, tx)), ty: Math.max(-maxY, Math.min(maxY, ty)) };
  }

  function paint(): void {
    const canvas = canvasRef.current;
    if (!canvas || !meta) return;
    const { w, h, dpr } = sizeRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0c141c';
    ctx.fillRect(0, 0, w, h);
    const g = geometry();
    const tl = g.toScreen({ x: 0, y: 0 });
    if (image) {
      ctx.imageSmoothingEnabled = g.S < 3;
      ctx.drawImage(image, 0, 0, image.width, image.height, tl.x, tl.y, g.vw * g.S, g.vh * g.S);
    }
    const api: ViewApi = { toScreen: g.toScreen, toVideo: g.toVideo, scale: g.S, width: w, height: h };
    const p = propsRef.current;
    if (p.draw) {
      ctx.save();
      p.draw(ctx, api);
      ctx.restore();
    }
    for (const hd of p.handles ?? []) {
      const s0 = g.toScreen(hd.pos);
      if (hd.offset) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,.8)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(s0.x, s0.y);
        ctx.lineTo(s0.x + hd.offset.x, s0.y + hd.offset.y);
        ctx.stroke();
        ctx.restore();
      }
      drawHandle(ctx, { x: s0.x + (hd.offset?.x ?? 0), y: s0.y + (hd.offset?.y ?? 0) }, hd);
    }
    const a = aimState.peek();
    if (a && image) drawLupe(ctx, a, g, image, w);
  }

  function drawHandle(ctx: CanvasRenderingContext2D, s: Vec2, hd: StageHandle): void {
    ctx.save();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = hd.color;
    ctx.shadowColor = 'rgba(0,0,0,.5)';
    ctx.shadowBlur = 5;
    ctx.beginPath();
    const r = 11;
    if (hd.shape === 'square') ctx.rect(s.x - r, s.y - r, 2 * r, 2 * r);
    else if (hd.shape === 'diamond') {
      ctx.moveTo(s.x, s.y - r - 3);
      ctx.lineTo(s.x + r + 3, s.y);
      ctx.lineTo(s.x, s.y + r + 3);
      ctx.lineTo(s.x - r - 3, s.y);
      ctx.closePath();
    } else ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawLupe(
    ctx: CanvasRenderingContext2D,
    a: { sx: number; sy: number; vp: Vec2 },
    g: ReturnType<typeof geometry>,
    img: DisplayImage,
    w: number,
  ): void {
    // Lupe versetzt über dem Finger; am oberen Rand seitlich ausweichen
    let cx = a.sx;
    let cy = a.sy - (LUPE_R + 52);
    if (cy - LUPE_R < 6) {
      cy = a.sy + 20 + LUPE_R * 0.4;
      cx = a.sx < w / 2 ? a.sx + LUPE_R + 56 : a.sx - LUPE_R - 56;
    }
    const k = img.width / g.vw; // Bildpunkte je Video-Pixel
    const srcHalf = LUPE_R / (LUPE_ZOOM * Math.max(g.S, 0.0001)); // Video-Pixel
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, LUPE_R, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = '#0c141c';
    ctx.fillRect(cx - LUPE_R, cy - LUPE_R, LUPE_R * 2, LUPE_R * 2);
    ctx.imageSmoothingEnabled = LUPE_ZOOM * g.S < 3;
    ctx.drawImage(
      img,
      (a.vp.x - srcHalf) * k,
      (a.vp.y - srcHalf) * k,
      2 * srcHalf * k,
      2 * srcHalf * k,
      cx - LUPE_R,
      cy - LUPE_R,
      LUPE_R * 2,
      LUPE_R * 2,
    );
    ctx.strokeStyle = 'rgba(255,255,255,.95)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy);
    ctx.lineTo(cx + 14, cy);
    ctx.moveTo(cx, cy - 14);
    ctx.lineTo(cx, cy + 14);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,.6)';
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.save();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, LUPE_R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  paintRef.current = paint;

  // Größe beobachten
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const apply = (): void => {
      const r = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current = { w: Math.max(50, r.width), h: Math.max(50, r.height), dpr };
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      paintRef.current();
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [meta?.width, meta?.height]);

  // Bei jedem Rendern neu zeichnen (Bild, Ansicht, Overlays, Lupe)
  useEffect(() => {
    paint();
  });

  function local(e: PointerEvent): Vec2 {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function clampVideo(p: Vec2): Vec2 {
    return { x: Math.max(0, Math.min(meta?.width ?? 0, p.x)), y: Math.max(0, Math.min(meta?.height ?? 0, p.y)) };
  }

  function onPointerDown(e: PointerEvent): void {
    if (!meta) return;
    const canvas = canvasRef.current!;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* manche Browser lehnen das ab; die Geste funktioniert auch so */
    }
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    const g = geometry();
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      // laufende Einzel-Geste beenden
      if (gesture.current.kind === 'handle') propsRef.current.onHandleUp?.(gesture.current.id);
      aimState.value = null;
      gesture.current = {
        kind: 'pinch',
        d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)),
        mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        z0: g.cur.z,
        tx0: g.cur.tx,
        ty0: g.cur.ty,
      };
      return;
    }
    if (pointers.current.size > 2) return;
    // Griff getroffen?
    const reach = e.pointerType === 'touch' ? 40 : 24;
    let best: { id: string; d: number; pos: Vec2; off: Vec2 } | null = null;
    for (const h of propsRef.current.handles ?? []) {
      const off = h.offset ?? { x: 0, y: 0 };
      const s = g.toScreen(h.pos);
      const d = Math.hypot(s.x + off.x - pt.x, s.y + off.y - pt.y);
      if (d <= reach && (!best || d < best.d)) best = { id: h.id, d, pos: h.pos, off };
    }
    if (best) {
      const vp = g.toVideo({ x: pt.x - best.off.x, y: pt.y - best.off.y });
      gesture.current = { kind: 'handle', id: best.id, off: best.off, grab: { x: best.pos.x - vp.x, y: best.pos.y - vp.y } };
      propsRef.current.onHandleDown?.(best.id);
      aimState.value = { sx: g.toScreen(best.pos).x, sy: g.toScreen(best.pos).y, vp: best.pos, handle: true };
      return;
    }
    gesture.current = { kind: 'bg', start: pt, t: performance.now(), moved: false, startView: { tx: g.cur.tx, ty: g.cur.ty } };
    if (propsRef.current.aim) {
      const vp = clampVideo(g.toVideo(pt));
      aimState.value = { sx: pt.x, sy: pt.y, vp, handle: false };
    }
  }

  function onPointerMove(e: PointerEvent): void {
    if (!pointers.current.has(e.pointerId)) return;
    const pt = local(e);
    pointers.current.set(e.pointerId, pt);
    const gest = gesture.current;
    const g = geometry();
    if (gest.kind === 'pinch' && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const z = Math.max(1, Math.min(24, gest.z0 * (d / gest.d0)));
      const vw = meta!.width;
      const vh = meta!.height;
      const S0 = g.base * gest.z0;
      const S1 = g.base * z;
      // Videopunkt unter der Anfangsmitte bleibt unter der aktuellen Mitte
      const px = (gest.mid0.x - g.w / 2 - gest.tx0) / S0 + vw / 2;
      const py = (gest.mid0.y - g.h / 2 - gest.ty0) / S0 + vh / 2;
      view.value = clampView(z, mid.x - g.w / 2 - (px - vw / 2) * S1, mid.y - g.h / 2 - (py - vh / 2) * S1);
      return;
    }
    if (gest.kind === 'handle') {
      const vp = g.toVideo({ x: pt.x - gest.off.x, y: pt.y - gest.off.y });
      const pos = clampVideo({ x: vp.x + gest.grab.x, y: vp.y + gest.grab.y });
      const s = g.toScreen(pos);
      aimState.value = { sx: s.x, sy: s.y, vp: pos, handle: true };
      propsRef.current.onHandleMove?.(gest.id, pos);
      return;
    }
    if (gest.kind === 'bg') {
      const moved = Math.hypot(pt.x - gest.start.x, pt.y - gest.start.y) > 9;
      if (moved) gest.moved = true;
      if (propsRef.current.aim) {
        aimState.value = { sx: pt.x, sy: pt.y, vp: clampVideo(g.toVideo(pt)), handle: false };
      } else if (gest.moved && propsRef.current.panWithOneFinger !== false) {
        view.value = clampView(g.cur.z, gest.startView.tx + (pt.x - gest.start.x), gest.startView.ty + (pt.y - gest.start.y));
      }
    }
  }

  function onPointerUp(e: PointerEvent): void {
    const pt = local(e);
    const had = pointers.current.delete(e.pointerId);
    if (!had) return;
    const gest = gesture.current;
    const g = geometry();
    if (gest.kind === 'pinch') {
      if (pointers.current.size < 2) gesture.current = { kind: 'none' };
      return;
    }
    if (gest.kind === 'handle') {
      propsRef.current.onHandleUp?.(gest.id);
      aimState.value = null;
    } else if (gest.kind === 'bg') {
      const isTap = !gest.moved && performance.now() - gest.t < 900;
      if (propsRef.current.aim) {
        const vp = clampVideo(g.toVideo(pt));
        aimState.value = null;
        propsRef.current.onTap?.(vp);
      } else if (isTap) {
        propsRef.current.onTap?.(clampVideo(g.toVideo(pt)));
      }
    }
    gesture.current = { kind: 'none' };
  }

  function onPointerCancel(e: PointerEvent): void {
    pointers.current.delete(e.pointerId);
    if (gesture.current.kind === 'handle') propsRef.current.onHandleUp?.(gesture.current.id);
    gesture.current = { kind: 'none' };
    aimState.value = null;
  }

  function onWheel(e: WheelEvent): void {
    if (!meta) return;
    e.preventDefault();
    const g = geometry();
    const r = canvasRef.current!.getBoundingClientRect();
    const m = { x: e.clientX - r.left, y: e.clientY - r.top };
    const z = Math.max(1, Math.min(24, g.cur.z * Math.exp(-e.deltaY * 0.0015)));
    const S1 = g.base * z;
    const p = g.toVideo(m);
    view.value = clampView(z, m.x - g.w / 2 - (p.x - g.vw / 2) * S1, m.y - g.h / 2 - (p.y - g.vh / 2) * S1);
  }

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  });

  const zoomed = v.z > 1.02;

  return (
    <div className="stage" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="stage-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      />
      {!meta && <div className="stage-empty">Noch kein Video</div>}
      {props.hint && <div className="stage-hint">{props.hint}</div>}
      <div className="stage-tools">
        <button type="button" className="chip-btn" aria-label="Vergrößern" onClick={() => zoomBy(1.5)}>
          <Icon name="plus" size={20} />
        </button>
        <button type="button" className="chip-btn" aria-label="Verkleinern" onClick={() => zoomBy(1 / 1.5)}>
          <Icon name="minus" size={20} />
        </button>
        {zoomed && (
          <button type="button" className="chip-btn" aria-label="Ganzes Bild zeigen" onClick={() => resetView()}>
            <Icon name="zoomreset" size={20} />
          </button>
        )}
      </div>
    </div>
  );

  function zoomBy(f: number): void {
    const g = geometry();
    const z = Math.max(1, Math.min(24, g.cur.z * f));
    const S1 = g.base * z;
    const c = { x: g.w / 2, y: g.h / 2 };
    const p = g.toVideo(c);
    view.value = clampView(z, c.x - g.w / 2 - (p.x - g.vw / 2) * S1, c.y - g.h / 2 - (p.y - g.vh / 2) * S1);
  }
}

/** Marker für einen Messpunkt je nach Status. */
export function drawPointMarker(
  ctx: CanvasRenderingContext2D,
  s: Vec2,
  color: string,
  status: string,
  radius = 5,
  highlight = false,
): void {
  ctx.save();
  const unsure = status === 'uncertain' || status === 'predicted';
  ctx.lineWidth = highlight ? 3 : 2;
  if (status === 'predicted') {
    ctx.strokeStyle = '#ff3b3b';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(s.x, s.y, radius + 1, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.fillStyle = unsure ? '#ff3b3b' : color;
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, highlight ? radius + 2 : radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
