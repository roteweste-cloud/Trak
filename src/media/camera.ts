/**
 * Direktaufnahme im Browser (Safari / iPadOS 15+, Chrome, Edge, Firefox).
 *
 * Maximale FPS-Strategie (Safari-15- & Chrome/Edge-optimiert):
 * 1. Einmaliges Öffnen ohne `min`/`exact`-Absturz (kein mehrfacher Safari-Berechtigungsdialog!),
 *    mit `frameRate: { ideal: 240 }` und sofortigem Wechsel auf die Rückkamera, falls Windows
 *    Chrome/Edge trotz `facingMode: 'environment'` zuerst die Frontkamera öffnet.
 * 2. Auslesen der echten Hardware-Grenzen über `track.getCapabilities()` (`frameRate.max`).
 * 3. Gezieltes Hochschalten auf maximale Hardware-FPS per `applyConstraints` (erst 720p, im
 *    Max.-FPS-Modus auch 480p) und – falls ein Windows-/USB-Treiber den High-FPS-Modus nur bei
 *    Neustart des Streams freischaltet – genau einem gezielten Re-Open mit `min`-Constraint.
 * 4. Hardware-H.264 / schnelles VP8 vor CPU-lastigem VP9 im MediaRecorder.
 * 5. Kontinuierlicher Live-FPS-Monitor (erkennt z. B. Zimmerlicht-Drosselung sofort).
 */

export type CameraFacing = 'environment' | 'user';
export type CameraQualityMode = 'maxfps' | 'hd';

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
  guessedFacing: CameraFacing | 'unknown';
}

export interface CameraSession {
  stream: MediaStream;
  track: MediaStreamTrack;
  deviceId: string;
  label: string;
  facing: CameraFacing;
  width: number;
  height: number;
  settingsFps: number;
  maxFps: number;
  devices: CameraDeviceInfo[];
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

function guessFacingFromLabel(label: string): CameraFacing | 'unknown' {
  const l = label.toLowerCase();
  if (/(back|rear|rück|rueck|environment|world|haupt|tele|wide|ultra)/.test(l)) return 'environment';
  if (/(front|user|selfie|facetime|vorder|integrated|webcam)/.test(l)) return 'user';
  return 'unknown';
}

export async function listVideoCameras(): Promise<CameraDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    return list
      .filter((d) => d.kind === 'videoinput' && d.deviceId)
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Kamera ${idx + 1}`,
        guessedFacing: guessFacingFromLabel(d.label || ''),
      }));
  } catch {
    return [];
  }
}

function mapDomError(err: unknown): CameraError {
  const name = (err as DOMException)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return new CameraError('denied');
  if (name === 'NotReadableError' || name === 'AbortError') return new CameraError('busy');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new CameraError('none');
  return new CameraError('unsupported');
}

async function openInitialStream(
  target: { deviceId?: string; facing?: CameraFacing; strictFacing?: boolean },
  mode: CameraQualityMode,
): Promise<MediaStream> {
  const baseTarget: MediaTrackConstraints = target.deviceId
    ? { deviceId: { exact: target.deviceId } }
    : target.facing
      ? { facingMode: target.strictFacing ? { exact: target.facing } : { ideal: target.facing } }
      : {};

  // Im Max.-FPS-Modus 720p als Ideal (hohe FPS ohne 4K/1080p-Drosselung) und ideal 240 B/s anfragen
  const idealW = mode === 'hd' ? 1280 : 1280;
  const idealH = mode === 'hd' ? 720 : 720;

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...baseTarget,
        width: { ideal: idealW },
        height: { ideal: idealH },
        frameRate: { ideal: 240 },
      },
    });
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'NotReadableError') {
      throw mapDomError(err);
    }
    // Falls strictFacing oder Auflösungs-Ideal scheiterte: universeller Fallback
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: target.deviceId
          ? { deviceId: { exact: target.deviceId } }
          : target.facing
            ? { facingMode: { ideal: target.facing } }
            : true,
      });
    } catch (err2) {
      throw mapDomError(err2);
    }
  }
}

/**
 * Reizt nach dem Öffnen die echte Hardware-Obergrenze (`getCapabilities().frameRate.max`) aus:
 * 1) per `applyConstraints` (erst 720p, dann im Max.-FPS-Modus 480p),
 * 2) falls der OS-Treiber den High-FPS-Modus nur beim Öffnen freigibt (Windows/USB-Webcams),
 *    per gezieltem Re-Open auf genau dieser `deviceId`.
 */
async function maximizeFrameRate(
  stream: MediaStream,
  mode: CameraQualityMode,
): Promise<{ stream: MediaStream; track: MediaStreamTrack; maxFps: number }> {
  let curStream = stream;
  let track = curStream.getVideoTracks()[0];
  let maxFps = 0;

  try {
    const caps = track.getCapabilities?.() as { frameRate?: { max?: number } } | undefined;
    maxFps = caps?.frameRate?.max ?? 0;
  } catch {
    return { stream: curStream, track, maxFps: 0 };
  }

  const curSettings = track.getSettings();
  const curFps = curSettings.frameRate ?? 0;
  const targetFps = maxFps > 0 ? Math.min(240, maxFps) : 60;
  const minLock = targetFps >= 50 ? Math.floor(targetFps * 0.9) : Math.min(28, Math.floor(targetFps * 0.9));

  // Stufe 1: Schnell über applyConstraints hochschalten (ohne Kamera-Neustart)
  if (targetFps > curFps + 3 || (curFps > 0 && curFps < 28 && targetFps >= 29)) {
    const attempts: MediaTrackConstraints[] = [
      { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { min: minLock, ideal: targetFps } },
      { frameRate: { min: minLock, ideal: targetFps } },
      { frameRate: { ideal: targetFps } },
    ];
    if (mode === 'maxfps' && targetFps >= 50) {
      attempts.splice(1, 0, {
        width: { ideal: 640, max: 854 },
        height: { ideal: 480, max: 640 },
        frameRate: { min: minLock, ideal: targetFps },
      });
    }
    for (const c of attempts) {
      try {
        await track.applyConstraints(c);
        const nowFps = track.getSettings().frameRate ?? 0;
        if (nowFps >= minLock) return { stream: curStream, track, maxFps };
      } catch {
        /* nächste Stufe testen */
      }
    }
  }

  // Stufe 2: Wenn Hardware nachweislich >= 55 B/s kann, aber noch bei <= 35 B/s hängt
  // (typisch für Windows Chrome/Edge USB-/Surface-Treiber), einmal gezielt neu öffnen!
  const afterApplyFps = track.getSettings().frameRate ?? 0;
  const devId = track.getSettings().deviceId;
  if (devId && maxFps >= 55 && afterApplyFps < 45) {
    const reopenTiers: MediaTrackConstraints[] =
      mode === 'maxfps'
        ? [
            { deviceId: { exact: devId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { min: minLock, ideal: targetFps } },
            { deviceId: { exact: devId }, width: { ideal: 640, max: 854 }, height: { ideal: 480, max: 640 }, frameRate: { min: minLock, ideal: targetFps } },
          ]
        : [
            { deviceId: { exact: devId }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { min: minLock, ideal: targetFps } },
          ];

    stopCamera(curStream);
    let reopened: MediaStream | null = null;
    for (const video of reopenTiers) {
      try {
        reopened = await navigator.mediaDevices.getUserMedia({ audio: false, video });
        break;
      } catch {
        /* nächste Stufe */
      }
    }
    if (reopened) {
      curStream = reopened;
      track = curStream.getVideoTracks()[0];
    } else {
      // Sicherer Rückfall auf Standard-Öffnen dieser Kamera
      curStream = await openInitialStream({ deviceId: devId }, mode);
      track = curStream.getVideoTracks()[0];
    }
  }

  return { stream: curStream, track, maxFps };
}

export interface OpenCameraOptions {
  facing?: CameraFacing;
  deviceId?: string;
  strictFacing?: boolean;
  mode?: CameraQualityMode;
}

export async function openCamera(opts: OpenCameraOptions = {}): Promise<CameraSession> {
  if (!window.isSecureContext) throw new CameraError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('unsupported');

  const wantFacing: CameraFacing = opts.facing ?? 'environment';
  const mode: CameraQualityMode = opts.mode ?? 'maxfps';

  let stream = await openInitialStream(
    { deviceId: opts.deviceId, facing: wantFacing, strictFacing: opts.strictFacing },
    mode,
  );
  let track = stream.getVideoTracks()[0];
  let devices = await listVideoCameras();

  // Windows Surface / Desktop Chrome & Edge Fix:
  // `facingMode: { ideal: 'environment' }` öffnet dort oft trotzdem die Frontkamera,
  // obwohl eine dedizierte Rückkamera existiert -> direkt auf Rückkamera wechseln!
  if (!opts.deviceId && wantFacing === 'environment' && devices.length >= 2) {
    const activeId = track.getSettings().deviceId ?? '';
    const activeGuess = guessFacingFromLabel(track.label || '');
    const rearCandidate = devices.find((d) => d.guessedFacing === 'environment' && d.deviceId !== activeId);
    if (activeGuess !== 'environment' && rearCandidate) {
      stopCamera(stream);
      try {
        stream = await openInitialStream({ deviceId: rearCandidate.deviceId }, mode);
        track = stream.getVideoTracks()[0];
        devices = await listVideoCameras();
      } catch {
        stream = await openInitialStream({ facing: wantFacing }, mode);
        track = stream.getVideoTracks()[0];
      }
    }
  }

  const boosted = await maximizeFrameRate(stream, mode);
  stream = boosted.stream;
  track = boosted.track;

  const s = track.getSettings();
  const actualFacing: CameraFacing =
    s.facingMode === 'user' || s.facingMode === 'environment'
      ? s.facingMode
      : guessFacingFromLabel(track.label || '') === 'user'
        ? 'user'
        : wantFacing;

  return {
    stream,
    track,
    deviceId: s.deviceId ?? '',
    label: track.label || (actualFacing === 'user' ? 'Frontkamera' : 'Hauptkamera'),
    facing: actualFacing,
    width: s.width ?? 1280,
    height: s.height ?? 720,
    settingsFps: s.frameRate ?? 30,
    maxFps: boosted.maxFps,
    devices,
  };
}

/** Wählt beim Umschalten sauber die nächste Kamera (Front <-> Hauptkamera bzw. nächste Webcam). */
export function pickNextCameraTarget(cur: CameraSession): {
  deviceId?: string;
  facing: CameraFacing;
  strictFacing: boolean;
} {
  const nextFacing: CameraFacing = cur.facing === 'environment' ? 'user' : 'environment';
  const list = cur.devices;
  if (list.length >= 2) {
    const byFacing = list.find((d) => d.deviceId !== cur.deviceId && d.guessedFacing === nextFacing);
    if (byFacing) return { deviceId: byFacing.deviceId, facing: nextFacing, strictFacing: false };
    const curIdx = list.findIndex((d) => d.deviceId === cur.deviceId);
    const nextDev = list[(curIdx + 1) % list.length];
    if (nextDev && nextDev.deviceId !== cur.deviceId) {
      return {
        deviceId: nextDev.deviceId,
        facing: nextDev.guessedFacing === 'unknown' ? nextFacing : nextDev.guessedFacing,
        strictFacing: false,
      };
    }
  }
  return { facing: nextFacing, strictFacing: true };
}

export function pickRecordingMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  // Hardware-H.264 (MP4/WebM) & schnelles VP8 klar vor CPU-lastigem VP9 bevorzugen!
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=h264',
    'video/webm;codecs=vp8',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m));
}

export class CameraRecorder {
  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly done: Promise<Blob>;
  readonly mime: string;

  constructor(stream: MediaStream, targetFps = 30) {
    const mime = pickRecordingMime();
    const bps = targetFps >= 90 ? 8_000_000 : targetFps >= 50 ? 6_000_000 : 4_500_000;
    const opts: MediaRecorderOptions = mime
      ? { mimeType: mime, videoBitsPerSecond: bps }
      : { videoBitsPerSecond: bps };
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

/**
 * Kontinuierlicher Live-FPS-Messer über requestVideoFrameCallback.
 * Aktualisiert sich alle 800 ms, damit Kaltstart-Frames den Wert nicht dauerhaft verfälschen.
 */
export function startLiveFpsMonitor(
  video: HTMLVideoElement,
  onFps: (fps: number) => void,
): () => void {
  const v = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: (now: number, md: { presentedFrames?: number }) => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  if (!v.requestVideoFrameCallback) return () => undefined;

  let active = true;
  let cbId = 0;
  let winStart = 0;
  let winStartFrames = 0;
  let winCallbacks = 0;

  const tick = (now: number, md: { presentedFrames?: number }) => {
    if (!active) return;
    const presented = md.presentedFrames ?? 0;
    if (winStart === 0) {
      winStart = now;
      winStartFrames = presented;
      winCallbacks = 0;
    } else {
      winCallbacks++;
      const dt = now - winStart;
      if (dt >= 800) {
        const deltaPresented = presented > winStartFrames ? presented - winStartFrames : 0;
        const count = Math.max(winCallbacks, deltaPresented);
        onFps((count * 1000) / dt);
        winStart = now;
        winStartFrames = presented;
        winCallbacks = 0;
      }
    }
    cbId = v.requestVideoFrameCallback!(tick);
  };

  cbId = v.requestVideoFrameCallback(tick);
  return () => {
    active = false;
    if (cbId && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(cbId);
  };
}
