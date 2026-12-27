// Direkt im Browser filmen, mit so vielen Bildern pro Sekunde, wie Gerät und Browser hergeben.

export type Facing = 'environment' | 'user';

export interface Recording {
  file: Blob;
  /** Vor der Aufnahme gemessene Bildrate der Kamera. */
  cameraFps: number;
}

const RATES = [240, 120, 100, 60, 50];
const SIZES: [number, number][] = [
  [1280, 720],
  [1920, 1080],
  [640, 480],
];
const FORMATS = [
  'video/mp4;codecs=avc1.640033',
  'video/mp4;codecs=avc1.4d0033',
  'video/mp4;codecs=avc1.42e033',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=h264',
  'video/webm;codecs=vp8',
  'video/webm',
];
const MEMORY = 'trak3.kamera';

interface Remembered {
  [camera: string]: { width: number; height: number; fps: number };
}

function remembered(): Remembered {
  try {
    return JSON.parse(localStorage.getItem(MEMORY) ?? '{}') as Remembered;
  } catch {
    return {};
  }
}

function remember(label: string, value: Remembered[string]): void {
  try {
    localStorage.setItem(MEMORY, JSON.stringify({ ...remembered(), [label]: value }));
  } catch {
    /* Privates Surfen: dann wird eben jedes Mal neu ausprobiert */
  }
}

export const canRecord = (): boolean =>
  typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices && 'getUserMedia' in navigator.mediaDevices;

export function recordingFormat(): string | undefined {
  return FORMATS.find((f) => MediaRecorder.isTypeSupported(f));
}

/** Klartext zu den Fehlern, die beim Öffnen der Kamera vorkommen. */
export function cameraProblem(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Trak darf die Kamera nicht benutzen. Tippe in der Adresszeile auf „aA“ und erlaube dort die Kamera.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Dieses Gerät hat keine passende Kamera.';
  if (name === 'NotReadableError') return 'Eine andere App benutzt gerade die Kamera.';
  return 'Die Kamera lässt sich hier nicht öffnen.';
}

/** Höchste Bildrate einstellen, die die Kamera annimmt. */
async function tune(track: MediaStreamTrack): Promise<void> {
  const max = (track.getCapabilities?.() as { frameRate?: { max?: number } } | undefined)?.frameRate?.max;
  const now = track.getSettings().frameRate ?? 0;
  for (const fps of RATES) {
    if ((max !== undefined && fps > max + 1) || fps <= now + 1) continue;
    for (const [width, height] of SIZES) {
      try {
        await track.applyConstraints({
          frameRate: { min: fps * 0.95, ideal: fps },
          width: { ideal: width },
          height: { ideal: height },
        });
        if ((track.getSettings().frameRate ?? 0) >= fps * 0.95) return;
      } catch {
        /* Diese Kombination gibt es nicht. */
      }
    }
  }
}

/** Zählt eine Weile mit, wie viele Bilder wirklich ankommen. */
async function countFps(video: HTMLVideoElement, track: MediaStreamTrack, ms: number): Promise<number> {
  const stats = (): number | undefined =>
    (track as unknown as { stats?: { deliveredFrames?: number } }).stats?.deliveredFrames;
  const s0 = stats();
  const t0 = performance.now();
  let shown = 0;
  let first = 0;
  let last = 0;
  let firstCount = 0;
  if ('requestVideoFrameCallback' in video) {
    const v = video as unknown as {
      requestVideoFrameCallback(cb: (now: number, m: { presentedFrames: number }) => void): number;
    };
    const tick = (now: number, m: { presentedFrames: number }): void => {
      if (!first) {
        first = now;
        firstCount = m.presentedFrames;
      }
      last = now;
      shown = m.presentedFrames - firstCount;
      if (performance.now() - t0 < ms) v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
  }
  await new Promise((r) => setTimeout(r, ms));
  const s1 = stats();
  const byStats = s0 !== undefined && s1 !== undefined ? ((s1 - s0) * 1000) / (performance.now() - t0) : 0;
  const byView = last > first ? (shown * 1000) / (last - first) : 0;
  return Math.max(byStats, byView);
}

export class LiveCamera {
  readonly stream: MediaStream;
  readonly facing: Facing;
  /** Wirklich gelieferte Bilder pro Sekunde; 0, solange noch gemessen wird. */
  fps = 0;
  private recorder: MediaRecorder | null = null;
  private parts: Blob[] = [];

  private constructor(stream: MediaStream, facing: Facing) {
    this.stream = stream;
    this.facing = facing;
  }

  static async open(video: HTMLVideoElement, facing: Facing = 'environment'): Promise<LiveCamera> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: facing },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 60 },
      },
    });
    const cam = new LiveCamera(stream, facing);
    const track = cam.track;
    const known = remembered()[track.label];
    if (known) {
      await track
        .applyConstraints({
          frameRate: { ideal: known.fps },
          width: { ideal: known.width },
          height: { ideal: known.height },
        })
        .catch(() => undefined);
    } else await tune(track);
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play().catch(() => undefined);
    return cam;
  }

  get track(): MediaStreamTrack {
    return this.stream.getVideoTracks()[0]!;
  }

  /** Misst die gelieferte Bildrate und merkt sich die Einstellung für das nächste Mal. */
  async measure(video: HTMLVideoElement): Promise<number> {
    await new Promise((r) => setTimeout(r, 300)); // Anlaufen abwarten
    this.fps = await countFps(video, this.track, 900);
    const s = this.track.getSettings();
    if (this.fps > 0 && s.width && s.height && s.frameRate) {
      remember(this.track.label, { width: s.width, height: s.height, fps: s.frameRate });
    }
    return this.fps;
  }

  start(): void {
    const mimeType = recordingFormat();
    this.parts = [];
    const r = new MediaRecorder(this.stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: 16_000_000,
    });
    r.ondataavailable = (e) => {
      if (e.data.size) this.parts.push(e.data);
    };
    r.start();
    this.recorder = r;
  }

  async stop(): Promise<Recording> {
    const r = this.recorder;
    if (!r) throw new Error('Es läuft keine Aufnahme.');
    this.recorder = null;
    await new Promise<void>((resolve, reject) => {
      r.onstop = () => resolve();
      r.onerror = () => reject(new Error('Die Aufnahme ist fehlgeschlagen.'));
      if (r.state === 'inactive') resolve();
      else r.stop();
    });
    return { file: new Blob(this.parts, { type: r.mimeType || 'video/mp4' }), cameraFps: this.fps };
  }

  close(): void {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.recorder = null;
    for (const t of this.stream.getTracks()) t.stop();
  }
}
