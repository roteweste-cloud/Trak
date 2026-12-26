/**
 * Aufnahme im Browser. Ehrlich bleiben: Was das Gerät wirklich liefert, wird gemessen und
 * angezeigt. Safari auf dem iPad ist bei getUserMedia oft auf 30/60 fps begrenzt; die Kamera-App
 * im Zeitlupenmodus nimmt mit 120/240 fps auf.
 */

import { describeTimes, readMp4Timeline } from './mp4';

export interface CameraInfo {
  stream: MediaStream;
  track: MediaStreamTrack;
  width: number;
  height: number;
  /** Höchste vom Gerät gemeldete Bildrate (0 = unbekannt). */
  maxFps: number;
  /** Laut Einstellungen erreichte Bildrate. */
  settingsFps: number;
}

export type CameraError = 'denied' | 'none' | 'insecure' | 'unsupported' | 'busy';

export class CameraFail extends Error {
  constructor(readonly kind: CameraError) {
    super(kind);
  }
}

export function recorderSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export async function openCamera(wantFps = 240, width = 1280, height = 720): Promise<CameraInfo> {
  if (!window.isSecureContext) throw new CameraFail('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraFail('unsupported');
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: wantFps },
      },
    });
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new CameraFail('denied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new CameraFail('none');
    if (name === 'NotReadableError') throw new CameraFail('busy');
    throw new CameraFail('unsupported');
  }
  const track = stream.getVideoTracks()[0];
  let maxFps = 0;
  try {
    const caps = track.getCapabilities?.() as { frameRate?: { max?: number } } | undefined;
    maxFps = caps?.frameRate?.max ?? 0;
  } catch {
    /* unbekannt */
  }
  const target = maxFps > 0 ? Math.min(wantFps, maxFps) : wantFps;
  if (target > 30) {
    try {
      await track.applyConstraints({ frameRate: { ideal: target } });
    } catch {
      /* bleibt bei der Voreinstellung */
    }
  }
  const s = track.getSettings();
  return {
    stream,
    track,
    width: s.width ?? 0,
    height: s.height ?? 0,
    maxFps,
    settingsFps: s.frameRate ?? 0,
  };
}

export interface CameraProbeResult {
  width: number;
  height: number;
  maxFps: number;
  settingsFps: number;
  previewFps: number;
  recordedFps: number;
}

/**
 * Misst die echte Aufnahme-Bildrate bei 720p und 480p per kurzer MediaRecorder-Probeaufnahme
 * (unabhängig vom 60-Hz-Display-Limit von requestVideoFrameCallback).
 */
export async function probeCameraRealFps(video: HTMLVideoElement, wantFps = 240): Promise<CameraProbeResult[]> {
  const presets: [number, number][] = [
    [1280, 720],
    [640, 480],
  ];
  const out: CameraProbeResult[] = [];
  for (const [w, h] of presets) {
    const cam = await openCamera(wantFps, w, h);
    try {
      video.srcObject = cam.stream;
      await video.play().catch(() => undefined);
      const previewFps = await measureLiveFps(video, 1000);
      let recordedFps = 0;
      if (typeof MediaRecorder !== 'undefined') {
        try {
          const rec = new Recording(cam.stream, 8_000_000);
          await new Promise((r) => setTimeout(r, 1200));
          const blob = await rec.stop();
          const tl = await readMp4Timeline(blob);
          if (tl && tl.times.length >= 2) recordedFps = describeTimes(tl.times).fps;
        } catch {
          /* Probeaufnahme fehlgeschlagen */
        }
      }
      out.push({
        width: cam.width,
        height: cam.height,
        maxFps: cam.maxFps,
        settingsFps: cam.settingsFps,
        previewFps,
        recordedFps,
      });
    } finally {
      stopStream(cam.stream);
      video.srcObject = null;
    }
  }
  return out;
}

export function pickMimeType(): string | undefined {
  const list = [
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return list.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));
}

export class Recording {
  private recorder: MediaRecorder;
  private chunks: Blob[] = [];
  private stopped: Promise<Blob>;
  readonly mime: string;

  constructor(stream: MediaStream, bitsPerSecond = 16_000_000) {
    const mime = pickMimeType();
    this.recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bitsPerSecond } : { videoBitsPerSecond: bitsPerSecond });
    this.mime = this.recorder.mimeType || mime || 'video/mp4';
    this.stopped = new Promise((resolve) => {
      this.recorder.addEventListener('dataavailable', (e) => {
        if (e.data && e.data.size) this.chunks.push(e.data);
      });
      this.recorder.addEventListener('stop', () => resolve(new Blob(this.chunks, { type: this.mime })));
    });
    this.recorder.start(500);
  }

  stop(): Promise<Blob> {
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    return this.stopped;
  }
}

/** Misst die tatsächliche Bildrate einer Vorschau über requestVideoFrameCallback. */
export function measureLiveFps(video: HTMLVideoElement, ms = 1200): Promise<number> {
  const v = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: (now: number, md: { mediaTime: number; presentedFrames?: number }) => void) => number;
  };
  if (!v.requestVideoFrameCallback) return Promise.resolve(0);
  return new Promise((resolve) => {
    let first: { t: number; n: number } | null = null;
    const tick = (now: number, md: { presentedFrames?: number }): void => {
      const n = md.presentedFrames ?? 0;
      if (!first) first = { t: now, n };
      else if (now - first.t >= ms) {
        resolve(((n - first.n) * 1000) / (now - first.t));
        return;
      }
      v.requestVideoFrameCallback!(tick);
    };
    v.requestVideoFrameCallback!(tick);
    setTimeout(() => resolve(0), ms * 3);
  });
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}
