/**
 * Hauptthread-Client für den Vision Web Worker (mit automatischem In-Process-Fallback,
 * falls Worker in einer Umgebung gesperrt sein sollten).
 */
import type { CameraShift, ClipFrames, MotionProposal, Rect, TrackPoint, Vec2 } from '../core/types';
import { VisionSession, type TrackRunResult } from '../vision/session';
import type { WorkerRequest } from './vision.worker';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (frame: number, point: TrackPoint, done: number, total: number) => void;
}

export class VisionClient {
  private worker: Worker | null = null;
  private fallback: VisionSession | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (this.fallback) return null;
    try {
      const w = new Worker(new URL('./vision.worker.ts', import.meta.url));
      w.onmessage = (ev: MessageEvent) => {
        const data = ev.data as {
          id: number;
          progress?: boolean;
          ok?: boolean;
          result?: unknown;
          error?: string;
          frame?: number;
          point?: TrackPoint;
          done?: number;
          total?: number;
        };
        const call = this.pending.get(data.id);
        if (!call) return;
        if (data.progress) {
          call.onProgress?.(data.frame!, data.point!, data.done!, data.total!);
          return;
        }
        this.pending.delete(data.id);
        if (data.ok) call.resolve(data.result);
        else call.reject(new Error(data.error || 'Vision-Fehler'));
      };
      w.onerror = () => {
        // Fallback auf Hauptthread-Session bei unerwartetem Worker-Fehler
        this.worker = null;
        this.fallback = new VisionSession();
        for (const [, p] of this.pending) p.reject(new Error('Worker neu gestartet'));
        this.pending.clear();
      };
      this.worker = w;
      return w;
    } catch {
      this.fallback = new VisionSession();
      return null;
    }
  }

  private call<T>(
    msg: Omit<WorkerRequest, 'id'>,
    onProgress?: PendingCall['onProgress'],
  ): Promise<T> {
    const w = this.ensureWorker();
    if (!w) return Promise.reject(new Error('no-worker'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress,
      });
      w.postMessage({ ...msg, id });
    });
  }

  async loadClip(clip: ClipFrames): Promise<{ shift: CameraShift; proposals: MotionProposal[] }> {
    const payload = {
      width: clip.width,
      height: clip.height,
      analysisW: clip.analysisW,
      analysisH: clip.analysisH,
      chromaW: clip.chromaW,
      chromaH: clip.chromaH,
      analysisScale: clip.analysisScale,
      timesSec: clip.timesSec,
      yPlanes: clip.yPlanes,
      cbPlanes: clip.cbPlanes,
      crPlanes: clip.crPlanes,
    };
    const w = this.ensureWorker();
    if (!w) {
      return this.fallback!.load(payload);
    }
    return this.call({ type: 'load', clip: payload } as Omit<WorkerRequest, 'id'>);
  }

  async discover(targetFrame: number): Promise<MotionProposal[]> {
    const w = this.ensureWorker();
    if (!w) return this.fallback!.discover(targetFrame);
    return this.call({ type: 'discover', targetFrame } as Omit<WorkerRequest, 'id'>);
  }

  async segmentAt(frame: number, tap: Vec2): Promise<Rect | null> {
    const w = this.ensureWorker();
    if (!w) return this.fallback!.segmentAt(frame, tap);
    return this.call({ type: 'segment', frame, tap } as Omit<WorkerRequest, 'id'>);
  }

  async track(
    startFrame: number,
    target: { tap?: Vec2; box?: Rect },
    direction: 'both' | 'forward' | 'backward' = 'both',
    onProgress?: (frame: number, point: TrackPoint, done: number, total: number) => void,
  ): Promise<TrackRunResult> {
    const w = this.ensureWorker();
    if (!w) {
      return this.fallback!.trackObject(startFrame, target, direction, onProgress);
    }
    return this.call(
      { type: 'track', startFrame, tap: target.tap, box: target.box, direction } as Omit<WorkerRequest, 'id'>,
      onProgress,
    );
  }

  cancel(): void {
    if (this.worker) {
      this.worker.postMessage({ id: 0, type: 'cancel' });
    }
    this.fallback?.cancel();
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.fallback = null;
    this.pending.clear();
  }
}
