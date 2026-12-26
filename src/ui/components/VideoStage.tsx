/**
 * Canvas-2D-Video-Bühne mit:
 *  - Scharfem Retina-Rendering (devicePixelRatio)
 *  - Großen Touch-Griffen (Maßstab, Achsenkreuz, Track-Punkte)
 *  - 2,5× Finger-Lupe (erscheint 90 px ÜBER dem Finger beim Ziehen oder manuellen Setzen!)
 *  - Optionalem Box-Aufziehen (wenn Schüler ein Objekt manuell einrahmen wollen)
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Rect, TrackStatus, Vec2 } from '../../core/types';
import { store } from '../../state/store';

export interface StageHandle {
  id: string;
  pos: Vec2;
  color: string;
  label?: string;
  shape?: 'circle' | 'square' | 'diamond';
}

export interface StageTransform {
  scale: number;
  ox: number;
  oy: number;
  width: number;
  height: number;
  toScreen: (p: Vec2) => Vec2;
  toVideo: (p: Vec2) => Vec2;
}

export function drawPointDot(
  ctx: CanvasRenderingContext2D,
  s: Vec2,
  color: string,
  status: TrackStatus,
  radius: number,
  highlight = false,
): void {
  const fill = status === 'uncertain' || status === 'predicted' ? '#f59e0b' : color;
  ctx.save();
  ctx.beginPath();
  ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = highlight ? 3 : 2;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  if (highlight) {
    ctx.beginPath();
    ctx.arc(s.x, s.y, radius + 6, 0, Math.PI * 2);
    ctx.strokeStyle = fill + 'aa';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  ctx.restore();
}

export function VideoStage(props: {
  handles?: StageHandle[];
  drawOverlay?: (ctx: CanvasRenderingContext2D, t: StageTransform) => void;
  onTap?: (videoPos: Vec2) => void;
  onBoxDrag?: (videoBox: Rect) => void;
  onHandleDown?: (id: string) => void;
  onHandleMove?: (id: string, videoPos: Vec2) => void;
  onHandleUp?: (id: string) => void;
  allowBoxDrag?: boolean;
  loupeOnTouch?: boolean;
  hint?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 640, h: 420 });

  // Interaktionszustand (in Ref für 60-FPS-Pointer-Handling ohne unnötige Re-Renders)
  const dragRef = useRef<{
    kind: 'none' | 'handle' | 'box' | 'aim';
    pointerId: number;
    handleId?: string;
    startScreen: Vec2;
    curScreen: Vec2;
    startVideo: Vec2;
    curVideo: Vec2;
    moved: boolean;
  }>({
    kind: 'none',
    pointerId: -1,
    startScreen: { x: 0, y: 0 },
    curScreen: { x: 0, y: 0 },
    startVideo: { x: 0, y: 0 },
    curVideo: { x: 0, y: 0 },
    moved: false,
  });
  const [dragTick, setDragTick] = useState(0);

  const clip = store.clip.value;
  const img = store.frameImage.value;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) setSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const vw = clip?.width ?? 640;
  const vh = clip?.height ?? 420;
  const scale = Math.min(size.w / vw, size.h / vh);
  const ox = (size.w - vw * scale) * 0.5;
  const oy = (size.h - vh * scale) * 0.5;

  const transform: StageTransform = {
    scale,
    ox,
    oy,
    width: size.w,
    height: size.h,
    toScreen: (p) => ({ x: ox + p.x * scale, y: oy + p.y * scale }),
    toVideo: (p) => ({
      x: Math.max(0, Math.min(vw, (p.x - ox) / scale)),
      y: Math.max(0, Math.min(vh, (p.y - oy) / scale)),
    }),
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, size.w, size.h);

    if (img) {
      ctx.drawImage(img, ox, oy, vw * scale, vh * scale);
    }

    // Custom-Overlay (Stroboskop, Vorschläge, Maßstab, Vektoren)
    props.drawOverlay?.(ctx, transform);

    // Interaktive Griffe zeichnen
    for (const h of props.handles ?? []) {
      const s = transform.toScreen(h.pos);
      ctx.save();
      ctx.fillStyle = h.color;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 6;
      if (h.shape === 'square') {
        ctx.fillRect(s.x - 10, s.y - 10, 20, 20);
        ctx.strokeRect(s.x - 10, s.y - 10, 20, 20);
      } else if (h.shape === 'diamond') {
        ctx.beginPath();
        ctx.moveTo(s.x, s.y - 13);
        ctx.lineTo(s.x + 13, s.y);
        ctx.lineTo(s.x, s.y + 13);
        ctx.lineTo(s.x - 13, s.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(s.x, s.y, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Aktuell aufgezogener Rahmen (falls Schüler einen Kasten zieht)
    const d = dragRef.current;
    if (d.kind === 'box' && d.moved) {
      const x = Math.min(d.startScreen.x, d.curScreen.x);
      const y = Math.min(d.startScreen.y, d.curScreen.y);
      const w = Math.abs(d.curScreen.x - d.startScreen.x);
      const h = Math.abs(d.curScreen.y - d.startScreen.y);
      ctx.save();
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 5]);
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255, 210, 63, 0.14)';
      ctx.fillRect(x, y, w, h);
      ctx.restore();
    }

    // 2,5× Finger-Lupe beim Ziehen eines Griffs oder beim manuellen Setzen!
    if ((d.kind === 'handle' || d.kind === 'aim') && img) {
      const lr = 54; // Lupen-Radius in CSS-px
      const zoom = 2.6;
      const lx = Math.max(lr + 10, Math.min(size.w - lr - 10, d.curScreen.x));
      const ly = d.curScreen.y - 96 > lr + 10 ? d.curScreen.y - 96 : d.curScreen.y + 96;

      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, lr, 0, Math.PI * 2);
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = 14;
      ctx.fillStyle = '#0b1220';
      ctx.fill();
      ctx.clip();

      // Vergrößerten Bildausschnitt exakt um curVideo zentrieren
      const srcW = (lr * 2) / (scale * zoom);
      const srcH = (lr * 2) / (scale * zoom);
      const imgScaleX = img.naturalWidth / vw;
      const imgScaleY = img.naturalHeight / vh;
      ctx.drawImage(
        img,
        (d.curVideo.x - srcW * 0.5) * imgScaleX,
        (d.curVideo.y - srcH * 0.5) * imgScaleY,
        srcW * imgScaleX,
        srcH * imgScaleY,
        lx - lr,
        ly - lr,
        lr * 2,
        lr * 2,
      );

      // Fadenkreuz in der Lupe
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(lx - 18, ly);
      ctx.lineTo(lx - 4, ly);
      ctx.moveTo(lx + 4, ly);
      ctx.lineTo(lx + 18, ly);
      ctx.moveTo(lx, ly - 18);
      ctx.lineTo(lx, ly - 4);
      ctx.moveTo(lx, ly + 4);
      ctx.lineTo(lx, ly + 18);
      ctx.stroke();
      ctx.fillStyle = '#ff6b1a';
      ctx.beginPath();
      ctx.arc(lx, ly, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Lupen-Rand
      ctx.save();
      ctx.beginPath();
      ctx.arc(lx, ly, lr, 0, Math.PI * 2);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();
    }
  }, [size, img, ox, oy, scale, vw, vh, props.handles, props.drawOverlay, dragTick]);

  function localPoint(e: PointerEvent): Vec2 {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function onPointerDown(e: PointerEvent): void {
    const sc = localPoint(e);
    const vid = transform.toVideo(sc);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

    // 1. Griff getroffen? (großzügiger 34-px-Touch-Radius!)
    let bestH: StageHandle | null = null;
    let bestD = 34;
    for (const h of props.handles ?? []) {
      const hs = transform.toScreen(h.pos);
      const d = Math.hypot(sc.x - hs.x, sc.y - hs.y);
      if (d < bestD) {
        bestD = d;
        bestH = h;
      }
    }

    if (bestH) {
      dragRef.current = {
        kind: 'handle',
        pointerId: e.pointerId,
        handleId: bestH.id,
        startScreen: sc,
        curScreen: sc,
        startVideo: vid,
        curVideo: vid,
        moved: false,
      };
      props.onHandleDown?.(bestH.id);
      setDragTick((t) => t + 1);
      return;
    }

    // 2. Manueller Punkt-Modus mit Lupe
    if (props.loupeOnTouch) {
      dragRef.current = {
        kind: 'aim',
        pointerId: e.pointerId,
        startScreen: sc,
        curScreen: sc,
        startVideo: vid,
        curVideo: vid,
        moved: false,
      };
      setDragTick((t) => t + 1);
      return;
    }

    // 3. Normaler Tipp oder Rahmen-Ziehen
    dragRef.current = {
      kind: props.allowBoxDrag ? 'box' : 'none',
      pointerId: e.pointerId,
      startScreen: sc,
      curScreen: sc,
      startVideo: vid,
      curVideo: vid,
      moved: false,
    };
  }

  function onPointerMove(e: PointerEvent): void {
    const d = dragRef.current;
    if (d.pointerId !== e.pointerId) return;
    const sc = localPoint(e);
    const vid = transform.toVideo(sc);
    d.curScreen = sc;
    d.curVideo = vid;
    if (Math.hypot(sc.x - d.startScreen.x, sc.y - d.startScreen.y) > 10) {
      d.moved = true;
    }
    if (d.kind === 'handle' && d.handleId) {
      props.onHandleMove?.(d.handleId, vid);
      setDragTick((t) => t + 1);
    } else if (d.kind === 'aim' || (d.kind === 'box' && d.moved)) {
      setDragTick((t) => t + 1);
    }
  }

  function onPointerUp(e: PointerEvent): void {
    const d = dragRef.current;
    if (d.pointerId !== e.pointerId) return;
    const sc = localPoint(e);
    const vid = transform.toVideo(sc);

    if (d.kind === 'handle' && d.handleId) {
      props.onHandleUp?.(d.handleId);
    } else if (d.kind === 'aim') {
      props.onTap?.(vid);
    } else if (d.kind === 'box' && d.moved) {
      const x = Math.min(d.startVideo.x, vid.x);
      const y = Math.min(d.startVideo.y, vid.y);
      const width = Math.abs(vid.x - d.startVideo.x);
      const height = Math.abs(vid.y - d.startVideo.y);
      if (width >= 10 && height >= 10) props.onBoxDrag?.({ x, y, width, height });
      else props.onTap?.(vid);
    } else {
      props.onTap?.(vid);
    }

    dragRef.current = {
      kind: 'none',
      pointerId: -1,
      startScreen: { x: 0, y: 0 },
      curScreen: { x: 0, y: 0 },
      startVideo: { x: 0, y: 0 },
      curVideo: { x: 0, y: 0 },
      moved: false,
    };
    setDragTick((t) => t + 1);
  }

  return (
    <div ref={hostRef} className="stage-canvas-wrap">
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      {props.hint && <div className="stage-hint">{props.hint}</div>}
    </div>
  );
}
