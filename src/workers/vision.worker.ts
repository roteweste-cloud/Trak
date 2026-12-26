/**
 * Web Worker für die komplette Vision-Engine (IIFE-Bundle, 100 % Safari-15-sicher).
 * Hält die UI auf dem iPad Air 2 (A8X) während Stabilisierung und Tracking bei 60 FPS flüssig.
 */
import type { Rect, Vec2 } from '../core/types';
import { VisionSession, type VisionClipInput } from '../vision/session';

export type WorkerRequest =
  | { id: number; type: 'load'; clip: VisionClipInput }
  | { id: number; type: 'discover'; targetFrame: number }
  | { id: number; type: 'segment'; frame: number; tap: Vec2 }
  | {
      id: number;
      type: 'track';
      startFrame: number;
      tap?: Vec2;
      box?: Rect;
      direction: 'both' | 'forward' | 'backward';
    }
  | { id: number; type: 'cancel' };

const session = new VisionSession();

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'cancel') {
      session.cancel();
      return;
    }
    if (msg.type === 'load') {
      const res = session.load(msg.clip);
      self.postMessage({ id: msg.id, ok: true, result: res });
      return;
    }
    if (msg.type === 'discover') {
      const proposals = session.discover(msg.targetFrame);
      self.postMessage({ id: msg.id, ok: true, result: proposals });
      return;
    }
    if (msg.type === 'segment') {
      const box = session.segmentAt(msg.frame, msg.tap);
      self.postMessage({ id: msg.id, ok: true, result: box });
      return;
    }
    if (msg.type === 'track') {
      const result = session.trackObject(
        msg.startFrame,
        { tap: msg.tap, box: msg.box },
        msg.direction,
        (frame, point, done, total) => {
          self.postMessage({ id: msg.id, progress: true, frame, point, done, total });
        },
      );
      self.postMessage({ id: msg.id, ok: true, result });
    }
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: (err as Error)?.message || 'Vision-Fehler' });
  }
};
