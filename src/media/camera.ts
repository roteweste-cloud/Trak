/**
 * Direktaufnahme im Browser (Hauptweg auf dem iPad Air 2 / Safari 15).
 * Optimiert auf A8X-Hardware-Encoder: 720p, 5 Mbps, ideal 60 B/s, keine Audio-Spur.
 */

export interface CameraSession {
  stream: MediaStream;
  track: MediaStreamTrack;
  width: number;
  height: number;
  settingsFps: number;
  maxFps: number;
}

export type CameraErrorKind = 'denied' | 'none' | 'insecure' | 'unsupported' | 'busy';

export class CameraError extends Error {
  constructor(readonly kind: CameraErrorKind) {
    super(kind);
  }
}

export function isCameraSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export async function openRearCamera(): Promise<CameraSession> {
  if (!window.isSecureContext) throw new CameraError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('unsupported');

  const portrait = window.innerHeight > window.innerWidth;
  const idealW = portrait ? 720 : 1280;
  const idealH = portrait ? 1280 : 720;

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: idealW },
        height: { ideal: idealH },
        frameRate: { ideal: 60 },
      },
    });
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') throw new CameraError('denied');
    if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new CameraError('none');
    if (name === 'NotReadableError') throw new CameraError('busy');
    throw new CameraError('unsupported');
  }

  const track = stream.getVideoTracks()[0];
  let maxFps = 0;
  try {
    const caps = track.getCapabilities?.() as { frameRate?: { max?: number } } | undefined;
    maxFps = caps?.frameRate?.max ?? 0;
  } catch {
    /* nicht verfügbar in Safari 15 */
  }

  const target = maxFps > 0 ? Math.min(60, maxFps) : 60;
  if (target > 30) {
    try {
      await track.applyConstraints({ frameRate: { ideal: target } });
    } catch {
      /* bleibt bei Geräte-Standard */
    }
  }

  const s = track.getSettings();
  return {
    stream,
    track,
    width: s.width ?? idealW,
    height: s.height ?? idealH,
    settingsFps: s.frameRate ?? 30,
    maxFps,
  };
}

export function pickRecordingMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m));
}

export class CameraRecorder {
  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly done: Promise<Blob>;
  readonly mime: string;

  constructor(stream: MediaStream) {
    const mime = pickRecordingMime();
    // 5 Mbps H.264: sauber, scharf und ohne Frame-Drops auf dem iPad Air 2 (A8X)
    const opts: MediaRecorderOptions = mime
      ? { mimeType: mime, videoBitsPerSecond: 5_000_000 }
      : { videoBitsPerSecond: 5_000_000 };
    this.recorder = new MediaRecorder(stream, opts);
    this.mime = this.recorder.mimeType || mime || 'video/mp4';
    this.done = new Promise<Blob>((resolve) => {
      this.recorder.addEventListener('dataavailable', (ev) => {
        if (ev.data && ev.data.size > 0) this.chunks.push(ev.data);
      });
      this.recorder.addEventListener('stop', () => {
        resolve(new Blob(this.chunks, { type: this.mime }));
      });
    });
    this.recorder.start(1000);
  }

  stop(): Promise<Blob> {
    if (this.recorder.state !== 'inactive') {
      this.recorder.stop();
    }
    return this.done;
  }
}

export function stopCamera(stream: MediaStream | null): void {
  if (!stream) return;
  for (const t of stream.getTracks()) t.stop();
}

/** Misst die echte Live-Bildrate der Vorschau über requestVideoFrameCallback. */
export function measurePreviewFps(video: HTMLVideoElement, durationMs = 1000): Promise<number> {
  const v = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: (now: number, md: { presentedFrames?: number }) => void) => number;
  };
  if (!v.requestVideoFrameCallback) return Promise.resolve(0);
  return new Promise((resolve) => {
    let first: { t: number; n: number } | null = null;
    let finished = false;
    const finish = (fps: number) => {
      if (finished) return;
      finished = true;
      resolve(fps);
    };
    const tick = (now: number, md: { presentedFrames?: number }) => {
      if (finished) return;
      const n = md.presentedFrames ?? 0;
      if (!first) first = { t: now, n };
      else if (now - first.t >= durationMs) {
        finish(((n - first.n) * 1000) / (now - first.t));
        return;
      }
      v.requestVideoFrameCallback!(tick);
    };
    v.requestVideoFrameCallback!(tick);
    setTimeout(() => finish(0), durationMs * 2.5);
  });
}
