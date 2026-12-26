/**
 * Zentrale VisionSession (DOM-frei): hält geladene Analyse-Frames, Kamera-Stabilisierung
 * und Hintergrundmodell vor und führt Auto-Erkennung, Segmentierung & bidirektionales Tracking aus.
 * Läuft identisch im Web Worker (Browser) und direkt in Vitest-Benchmarks (Node).
 */
import type { CameraShift, MotionProposal, Rect, TrackPoint, Vec2 } from '../core/types';
import { makeVisionFrame, type VisionFrame } from './frame';
import {
  buildStabilizedBackground,
  discoverMovingObjects,
  type ShiftArrays,
  type StabilizedBackground,
} from './motion';
import { reconcileTrack } from './reconcile';
import { buildObjectAppearance } from './segment';
import { estimateCameraShift } from './stabilizer';
import { MultiCueTracker } from './tracker';

export interface VisionClipInput {
  width: number;
  height: number;
  analysisW: number;
  analysisH: number;
  chromaW: number;
  chromaH: number;
  analysisScale: number;
  timesSec: Float64Array;
  yPlanes: Uint8Array[];
  cbPlanes: Uint8Array[];
  crPlanes: Uint8Array[];
}

export interface TrackRunResult {
  points: (TrackPoint | null)[];
  boxVideo: Rect;
  lostAt: number | null;
}

export class VisionSession {
  private frames: VisionFrame[] = [];
  private timesSec: Float64Array = new Float64Array(0);
  private analysisScale = 1;
  private shiftAnalysis: ShiftArrays = { dx: new Float32Array(0), dy: new Float32Array(0) };
  private shiftVideo: CameraShift = {
    dx: new Float32Array(0),
    dy: new Float32Array(0),
    maxPanFraction: 0,
    panWarning: false,
  };
  private bg: StabilizedBackground | null = null;
  private cancelled = false;

  load(input: VisionClipInput): { shift: CameraShift; proposals: MotionProposal[] } {
    this.cancelled = false;
    this.analysisScale = input.analysisScale;
    this.timesSec = input.timesSec;
    this.frames = [];
    for (let i = 0; i < input.yPlanes.length; i++) {
      this.frames.push(
        makeVisionFrame(
          input.analysisW,
          input.analysisH,
          input.chromaW,
          input.chromaH,
          input.yPlanes[i],
          input.cbPlanes[i],
          input.crPlanes[i],
        ),
      );
    }

    const stab = estimateCameraShift(this.frames);
    this.shiftAnalysis = stab.shiftAnalysis;

    // Video-Pixel-Verschiebung berechnen
    const n = this.frames.length;
    const vdx = new Float32Array(n);
    const vdy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      vdx[i] = this.shiftAnalysis.dx[i] * this.analysisScale;
      vdy[i] = this.shiftAnalysis.dy[i] * this.analysisScale;
    }
    this.shiftVideo = {
      dx: vdx,
      dy: vdy,
      maxPanFraction: stab.shiftVideo.maxPanFraction,
      panWarning: stab.shiftVideo.panWarning,
    };

    this.bg = buildStabilizedBackground(this.frames, this.shiftAnalysis);
    const proposals = this.discover(0);
    return { shift: this.shiftVideo, proposals };
  }

  getShift(): CameraShift {
    return this.shiftVideo;
  }

  discover(targetFrame: number): MotionProposal[] {
    if (!this.bg || this.frames.length < 4) return [];
    const f = Math.max(0, Math.min(this.frames.length - 1, Math.round(targetFrame)));
    return discoverMovingObjects(this.frames, this.bg, this.shiftAnalysis, f, this.analysisScale);
  }

  /** Erkennt den Objektrahmen (in Video-Pixeln) am Fingertipp. */
  segmentAt(frameIdx: number, tapVideo: Vec2): Rect | null {
    if (!this.bg || !this.frames.length) return null;
    const f = Math.max(0, Math.min(this.frames.length - 1, Math.round(frameIdx)));
    const s = this.analysisScale;
    const app = buildObjectAppearance(this.frames, this.bg, this.shiftAnalysis, f, {
      x: tapVideo.x / s,
      y: tapVideo.y / s,
    });
    return {
      x: app.box.x * s,
      y: app.box.y * s,
      width: app.box.width * s,
      height: app.box.height * s,
    };
  }

  cancel(): void {
    this.cancelled = true;
  }

  /**
   * Verfolgt ein Objekt ab `startFrame` vorwärts und (falls `direction === 'both'`) auch rückwärts.
   */
  trackObject(
    startFrame: number,
    tapOrBoxVideo: { tap?: Vec2; box?: Rect },
    direction: 'both' | 'forward' | 'backward' = 'both',
    onProgress?: (frame: number, point: TrackPoint, doneCount: number, totalCount: number) => void,
  ): TrackRunResult {
    this.cancelled = false;
    const n = this.frames.length;
    const points: (TrackPoint | null)[] = new Array(n).fill(null);
    if (!this.bg || n === 0) {
      return { points, boxVideo: { x: 0, y: 0, width: 20, height: 20 }, lostAt: null };
    }

    const f0 = Math.max(0, Math.min(n - 1, Math.round(startFrame)));
    const s = this.analysisScale;
    const manualBoxA = tapOrBoxVideo.box
      ? {
          x: tapOrBoxVideo.box.x / s,
          y: tapOrBoxVideo.box.y / s,
          width: tapOrBoxVideo.box.width / s,
          height: tapOrBoxVideo.box.height / s,
        }
      : undefined;
    const tapA = tapOrBoxVideo.tap
      ? { x: tapOrBoxVideo.tap.x / s, y: tapOrBoxVideo.tap.y / s }
      : manualBoxA
        ? { x: manualBoxA.x + manualBoxA.width * 0.5, y: manualBoxA.y + manualBoxA.height * 0.5 }
        : { x: this.frames[f0].w * 0.5, y: this.frames[f0].h * 0.5 };

    const app = buildObjectAppearance(this.frames, this.bg, this.shiftAnalysis, f0, tapA, manualBoxA);
    const boxVideo: Rect = {
      x: app.box.x * s,
      y: app.box.y * s,
      width: app.box.width * s,
      height: app.box.height * s,
    };

    const startRawX = app.box.x + app.box.width * 0.5;
    const startRawY = app.box.y + app.box.height * 0.5;
    const startStabX = startRawX - this.shiftAnalysis.dx[f0];
    const startStabY = startRawY - this.shiftAnalysis.dy[f0];

    points[f0] = {
      x: startRawX * s,
      y: startRawY * s,
      status: 'manual',
      confidence: 1,
    };

    const dirs: (1 | -1)[] =
      direction === 'both' ? [1, -1] : direction === 'forward' ? [1] : [-1];
    const totalCount =
      (dirs.includes(1) ? n - 1 - f0 : 0) + (dirs.includes(-1) ? f0 : 0) + 1;
    let doneCount = 1;
    let lostAt: number | null = null;

    for (const dir of dirs) {
      if (this.cancelled) break;
      if (dir === 1 && f0 >= n - 1) continue;
      if (dir === -1 && f0 <= 0) continue;

      const tracker = new MultiCueTracker(app, startStabX, startStabY, this.timesSec[f0]);
      for (let k = f0 + dir; k >= 0 && k < n; k += dir) {
        if (this.cancelled) break;
        const res = tracker.step(this.frames, this.bg, this.shiftAnalysis, k, this.timesSec[k]);
        const pt: TrackPoint = {
          x: res.rawX * s,
          y: res.rawY * s,
          status: res.status,
          confidence: res.confidence,
        };
        points[k] = pt;
        doneCount++;
        onProgress?.(k, pt, doneCount, totalCount);
        if (res.lost) {
          if (lostAt === null) lostAt = k;
          break;
        }
      }
    }

    const reconciled = reconcileTrack(
      points,
      this.timesSec,
      this.shiftVideo,
      Math.max(boxVideo.width, boxVideo.height),
    );
    return { points: reconciled, boxVideo, lostAt };
  }
}
