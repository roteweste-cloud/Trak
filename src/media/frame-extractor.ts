/**
 * Video-Inspektion und Single-Pass-Frame-Extraktion für Safari 15 (iPad Air 2).
 *
 * Warum Single-Pass?
 * Zufälliges Springen (`video.currentTime = t`) in Safari 15 ist langsam und ungenau.
 * Trak v2 dekodiert den zugeschnittenen Bewegungs-Ausschnitt (typ. 1–5 s) EINMALIG
 * sequenziell über den Hardware-Dekoder in kompakte Analyse- und Anzeige-Arrays:
 *   - Analyse: <= 480 px breit, Y + halbaufgelöstes Cb/Cr (~194 KB/Frame)
 *   - Anzeige: <= 960 px breit, JPEG 0.80 (~30 KB/Frame)
 * Gesamt-RAM für 150 Frames: ~34 MB (sicher auf 2-GB-iPad Air 2!).
 */
import type { ClipFrames, VideoInfo, VideoOrigin } from '../core/types';
import { describeTimes, readMp4Timeline } from './mp4-inspect';
import { retimeHighFpsVideo } from './mp4-retime';

const MAX_EXTRACTED_FRAMES = 240;
const ANALYSIS_MAX_W = 480;
const DISPLAY_MAX_W = 960;

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, md: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export interface OpenedVideo {
  blob: Blob;
  /** Eventuell zero-copy retimtes Blob für bildgenaue Safari-15-Extraktion. */
  decodeBlob: Blob;
  /** ObjectURL für die flüssige Vorschau in Schritt 1 (Original-Blob!). */
  previewUrl: string;
  info: VideoInfo;
  dispose: () => void;
}

function waitEvent(el: EventTarget, ok: string, bad = 'error', timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeoutMs);
    const onOk = () => {
      cleanup();
      resolve();
    };
    const onBad = () => {
      cleanup();
      reject(new Error('error'));
    };
    function cleanup() {
      clearTimeout(timer);
      el.removeEventListener(ok, onOk);
      el.removeEventListener(bad, onBad);
    }
    el.addEventListener(ok, onOk);
    el.addEventListener(bad, onBad);
  });
}

function createHiddenVideo(url: string): HTMLVideoElement {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  v.src = url;
  document.body.appendChild(v);
  return v;
}

function releaseVideo(v: HTMLVideoElement): void {
  v.pause();
  v.removeAttribute('src');
  v.load();
  v.remove();
}

function releaseCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}

async function fixInfiniteDuration(v: HTMLVideoElement): Promise<void> {
  if (Number.isFinite(v.duration) && v.duration > 0) return;
  v.currentTime = 1e101;
  try {
    await waitEvent(v, 'durationchange', 'error', 3500);
  } catch {
    /* weiter */
  }
  v.currentTime = 0;
  try {
    await waitEvent(v, 'seeked', 'error', 3500);
  } catch {
    /* weiter */
  }
}

/** Fallback: Bildzeiten durch Abspielen messen, falls kein MP4/MOV-Container (z. B. WebM). */
async function measureTimelineByPlayback(v: HTMLVideoElement): Promise<Float64Array> {
  await fixInfiniteDuration(v);
  const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 3;
  const rv = v as VideoWithRvfc;
  if (!rv.requestVideoFrameCallback) {
    const fps = 30;
    const count = Math.max(2, Math.round(dur * fps));
    const times = new Float64Array(count);
    for (let i = 0; i < count; i++) times[i] = i / fps;
    return times;
  }
  v.currentTime = 0;
  try {
    await waitEvent(v, 'seeked', 'error', 4000);
  } catch {
    /* ok */
  }
  const times: number[] = [];
  // Bei <= 10 s halbes Tempo fahren, damit auch 60-B/s-WebM auf 60-Hz-Displays kein Bild verliert
  v.playbackRate = dur <= 10 ? 0.5 : 1;
  return new Promise<Float64Array>((resolve) => {
    let done = false;
    const guard = setTimeout(() => finish(), Math.max(6000, dur * 4500));
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      v.pause();
      if (times.length < 2) {
        const count = Math.max(2, Math.round(dur * 30));
        const fallback = new Float64Array(count);
        for (let i = 0; i < count; i++) fallback[i] = i / 30;
        resolve(fallback);
      } else {
        const t0 = times[0];
        const out = new Float64Array(times.length);
        for (let i = 0; i < times.length; i++) out[i] = times[i] - t0;
        resolve(out);
      }
    };
    const tick = (_now: number, md: { mediaTime: number }) => {
      if (done) return;
      const last = times[times.length - 1];
      if (last === undefined || md.mediaTime > last + 1e-5) times.push(md.mediaTime);
      rv.requestVideoFrameCallback!(tick);
    };
    rv.requestVideoFrameCallback!(tick);
    v.addEventListener('ended', finish, { once: true });
    v.play().catch(() => finish());
  });
}

/** Öffnet eine Videodatei oder Aufnahme blitzschnell für Schritt 1 (Vorschau & Zuschnitt). */
export async function inspectVideoBlob(
  blob: Blob,
  name: string,
  origin: VideoOrigin,
): Promise<OpenedVideo> {
  const tl = await readMp4Timeline(blob);
  let decodeBlob = blob;
  let wasRetimed = false;
  let seekTimes: Float64Array | null = tl ? (tl.playbackTimes ?? tl.times) : null;

  if (tl) {
    const retimed = await retimeHighFpsVideo(blob, tl, 28);
    if (retimed) {
      decodeBlob = retimed.blob;
      seekTimes = retimed.seekTimes;
      wasRetimed = true;
    }
  }

  const previewUrl = URL.createObjectURL(blob);
  const probe = createHiddenVideo(previewUrl);
  let width = 0;
  let height = 0;
  let times: Float64Array;
  let warning: string | null = null;

  try {
    await waitEvent(probe, 'loadeddata', 'error', 12000);
    width = probe.videoWidth;
    height = probe.videoHeight;
    if (!width || !height) throw new Error('open');

    if (tl && tl.times.length >= 2) {
      times = tl.times;
    } else {
      times = await measureTimelineByPlayback(probe);
      seekTimes = times;
      warning = 'Bildzeiten wurden geschätzt (kein MP4-Zeitstempel gefunden).';
    }
  } catch {
    releaseVideo(probe);
    URL.revokeObjectURL(previewUrl);
    throw new Error('open');
  }
  releaseVideo(probe);

  // Prüfen ob das gepatchte Retime-Blob in diesem Browser sauber öffnet
  if (wasRetimed && decodeBlob !== blob) {
    const testUrl = URL.createObjectURL(decodeBlob);
    const testVid = createHiddenVideo(testUrl);
    try {
      await waitEvent(testVid, 'loadeddata', 'error', 6000);
      if (!testVid.videoWidth) throw new Error('retime-reject');
    } catch {
      wasRetimed = false;
      decodeBlob = blob;
      seekTimes = tl ? (tl.playbackTimes ?? tl.times) : times;
    } finally {
      releaseVideo(testVid);
      URL.revokeObjectURL(testUrl);
    }
  }

  const stats = describeTimes(times);
  const maybeExportedSlowMo = origin === 'file' && stats.fps <= 31 && stats.fps >= 20;

  const info: VideoInfo = {
    name,
    origin,
    width,
    height,
    timestamps: times,
    seekTimes: seekTimes ?? times,
    fps: stats.fps,
    durationSec: stats.duration,
    isVariableFrameRate: stats.variable,
    wasRetimed,
    maybeExportedSlowMo,
    hadSlowMoRamp: tl?.hadElstRamp ?? false,
    taggedCaptureFps: tl?.taggedCaptureFps,
    warning,
  };

  return {
    blob,
    decodeBlob,
    previewUrl,
    info,
    dispose: () => {
      URL.revokeObjectURL(previewUrl);
    },
  };
}

/** Konvertiert RGBA-ImageData blitzschnell in Y (volle Analyse-Auflösung) + Cb/Cr (halbe Auflösung). */
export function rgbaToYCbCr(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): { y: Uint8Array; cb: Uint8Array; cr: Uint8Array } {
  const y = new Uint8Array(w * h);
  const cw = w >> 1;
  const ch = h >> 1;
  const cb = new Uint8Array(cw * ch);
  const cr = new Uint8Array(cw * ch);

  for (let i = 0, p = 0; i < y.length; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    y[i] = (77 * r + 150 * g + 29 * b) >> 8;
  }

  for (let cy = 0; cy < ch; cy++) {
    const r0 = cy * 2 * w;
    const r1 = r0 + w;
    for (let cx = 0; cx < cw; cx++) {
      const p00 = (r0 + cx * 2) * 4;
      const p01 = p00 + 4;
      const p10 = (r1 + cx * 2) * 4;
      const p11 = p10 + 4;
      const r = (rgba[p00] + rgba[p01] + rgba[p10] + rgba[p11]) >> 2;
      const g = (rgba[p00 + 1] + rgba[p01 + 1] + rgba[p10 + 1] + rgba[p11 + 1]) >> 2;
      const b = (rgba[p00 + 2] + rgba[p01 + 2] + rgba[p10 + 2] + rgba[p11 + 2]) >> 2;
      const idx = cy * cw + cx;
      const cbVal = 128 + ((-43 * r - 85 * g + 128 * b) >> 8);
      const crVal = 128 + ((128 * r - 107 * g - 21 * b) >> 8);
      cb[idx] = cbVal < 0 ? 0 : cbVal > 255 ? 255 : cbVal;
      cr[idx] = crVal < 0 ? 0 : crVal > 255 ? 255 : crVal;
    }
  }
  return { y, cb, cr };
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.8): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('toBlob failed'));
      },
      'image/jpeg',
      quality,
    );
  });
}

async function seekExact(video: HTMLVideoElement, targetTime: number): Promise<void> {
  const t = Math.max(0, Math.min(Number.isFinite(video.duration) ? video.duration : targetTime, targetTime));
  if (Math.abs(video.currentTime - t) < 1e-4 && !video.seeking) return;
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    const onSeeked = () => {
      const rv = video as VideoWithRvfc;
      if (rv.requestVideoFrameCallback) {
        const wait = setTimeout(finish, 90);
        rv.requestVideoFrameCallback(() => {
          clearTimeout(wait);
          finish();
        });
      } else {
        finish();
      }
    };
    const guard = setTimeout(finish, 2500);
    video.addEventListener('seeked', onSeeked);
    video.currentTime = t;
  });
}

/**
 * Extrahiert die Bilder des gewählten Bereichs [startFrame .. endFrame] einmalig in ClipFrames.
 * Nutzt sequenzielles Abspielen + rVFC (Hardware-Dekoder!) und füllt eventuelle Lücken gezielt per Seek.
 */
export async function extractClipFrames(
  opened: OpenedVideo,
  startFrame: number,
  endFrame: number,
  timeScale: number,
  onProgress?: (fraction: number, label: string) => void,
): Promise<ClipFrames> {
  const { info } = opened;
  const sIdx = Math.max(0, Math.min(info.timestamps.length - 1, Math.round(startFrame)));
  const eIdx = Math.max(sIdx + 1, Math.min(info.timestamps.length - 1, Math.round(endFrame)));
  const spanCount = eIdx - sIdx + 1;
  const stride = Math.max(1, Math.ceil(spanCount / MAX_EXTRACTED_FRAMES));

  const wantedIndices: number[] = [];
  for (let f = sIdx; f <= eIdx; f += stride) wantedIndices.push(f);
  if (wantedIndices[wantedIndices.length - 1] !== eIdx && wantedIndices.length < MAX_EXTRACTED_FRAMES) {
    wantedIndices.push(eIdx);
  }
  const N = wantedIndices.length;

  // Gerade Abmessungen für saubere 2×2-Chroma-Halbierung
  const analysisW = Math.max(64, (Math.min(info.width, ANALYSIS_MAX_W) >> 1) << 1);
  const analysisH = Math.max(64, (Math.round((analysisW * info.height) / info.width) >> 1) << 1);
  const chromaW = analysisW >> 1;
  const chromaH = analysisH >> 1;
  const displayW = Math.min(info.width, DISPLAY_MAX_W);
  const displayH = Math.round((displayW * info.height) / info.width);

  const timesSec = new Float64Array(N);
  const t0 = info.timestamps[wantedIndices[0]];
  for (let k = 0; k < N; k++) {
    timesSec[k] = (info.timestamps[wantedIndices[k]] - t0) / Math.max(1e-6, timeScale);
  }

  const jpegs: (Blob | null)[] = new Array(N).fill(null);
  const yPlanes: (Uint8Array | null)[] = new Array(N).fill(null);
  const cbPlanes: (Uint8Array | null)[] = new Array(N).fill(null);
  const crPlanes: (Uint8Array | null)[] = new Array(N).fill(null);

  const dispCanvas = document.createElement('canvas');
  dispCanvas.width = displayW;
  dispCanvas.height = displayH;
  const dispCtx = dispCanvas.getContext('2d')!;

  const anaCanvas = document.createElement('canvas');
  anaCanvas.width = analysisW;
  anaCanvas.height = analysisH;
  const anaCtx = anaCanvas.getContext('2d', { willReadFrequently: true })!;

  const decodeUrl = URL.createObjectURL(opened.decodeBlob);
  const video = createHiddenVideo(decodeUrl);

  const captureSlot = async (slot: number): Promise<void> => {
    dispCtx.drawImage(video, 0, 0, displayW, displayH);
    anaCtx.drawImage(video, 0, 0, analysisW, analysisH);
    const imgData = anaCtx.getImageData(0, 0, analysisW, analysisH);
    const yuv = rgbaToYCbCr(imgData.data, analysisW, analysisH);
    yPlanes[slot] = yuv.y;
    cbPlanes[slot] = yuv.cb;
    crPlanes[slot] = yuv.cr;
    jpegs[slot] = await canvasToJpegBlob(dispCanvas, 0.8);
  };

  try {
    onProgress?.(0.05, 'Video wird vorbereitet …');
    await waitEvent(video, 'loadeddata', 'error', 12000);

    const rv = video as VideoWithRvfc;
    const seekTimes = info.seekTimes;
    const wantedSeekTimes = new Float64Array(N);
    for (let k = 0; k < N; k++) wantedSeekTimes[k] = seekTimes[wantedIndices[k]];
    const frameGap = N > 1 ? Math.max(0.004, (wantedSeekTimes[N - 1] - wantedSeekTimes[0]) / (N - 1)) : 0.033;

    // Schnellweg: sequenzielles Abspielen mit rVFC (nutzt Hardware-Dekoder ohne Seek-Stottern!)
    // Hinweis: bei kurzen Clips <= 12 s ist sequenzielles Abspielen deutlich zuverlässiger und schneller.
    const playbackSpanSec = wantedSeekTimes[N - 1] - wantedSeekTimes[0];
    let capturedCount = 0;

    if (rv.requestVideoFrameCallback && playbackSpanSec > 0.05 && playbackSpanSec <= 18) {
      await seekExact(video, Math.max(0, wantedSeekTimes[0] - frameGap * 0.4));
      // Bei > 32 B/s langsamer abspielen, damit 60-Hz-Display kein Bild überspringt
      const playbackFps = (N - 1) / Math.max(0.05, playbackSpanSec);
      video.playbackRate = playbackFps > 32 ? 0.5 : 1;

      await new Promise<void>((resolve) => {
        let finished = false;
        let nextSlot = 0;
        let inFlight = 0;
        let pendingEncode: Promise<void> = Promise.resolve();
        const endLimit = wantedSeekTimes[N - 1] + frameGap * 0.6;
        const guard = setTimeout(() => finish(), Math.max(6000, playbackSpanSec * 3500));

        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(guard);
          video.pause();
          pendingEncode.finally(() => resolve());
        };

        const onFrame = (_now: number, md: { mediaTime: number }) => {
          if (finished) return;
          const mt = md.mediaTime;
          while (nextSlot < N - 1 && wantedSeekTimes[nextSlot] + frameGap * 0.45 < mt) {
            nextSlot++;
          }
          if (nextSlot < N && Math.abs(mt - wantedSeekTimes[nextSlot]) <= frameGap * 0.65 && !yPlanes[nextSlot]) {
            const slot = nextSlot;
            anaCtx.drawImage(video, 0, 0, analysisW, analysisH);
            const imgData = anaCtx.getImageData(0, 0, analysisW, analysisH);
            const yuv = rgbaToYCbCr(imgData.data, analysisW, analysisH);
            yPlanes[slot] = yuv.y;
            cbPlanes[slot] = yuv.cb;
            crPlanes[slot] = yuv.cr;
            // Strikte Speichergrenze für iPad Air 2: max. 3 aktive Display-Canvases gleichzeitig
            if (inFlight < 3) {
              inFlight++;
              const snap = document.createElement('canvas');
              snap.width = displayW;
              snap.height = displayH;
              snap.getContext('2d')!.drawImage(video, 0, 0, displayW, displayH);
              pendingEncode = pendingEncode.then(async () => {
                try {
                  jpegs[slot] = await canvasToJpegBlob(snap, 0.8);
                } finally {
                  releaseCanvas(snap);
                  inFlight--;
                }
              });
            }
            capturedCount++;
            nextSlot++;
            onProgress?.(0.08 + 0.72 * (slot / Math.max(1, N - 1)), `Bilder werden gelesen (${capturedCount}/${N}) …`);
          }
          if (mt >= endLimit || nextSlot >= N) {
            finish();
            return;
          }
          rv.requestVideoFrameCallback!(onFrame);
        };

        rv.requestVideoFrameCallback!(onFrame);
        video.addEventListener('ended', finish, { once: true });
        video.play().catch(() => finish());
      });
    }

    // Fehlende Bilder (z. B. übersprungene Frames oder älteres iPadOS ohne rVFC) gezielt nachholen
    const missing: number[] = [];
    for (let k = 0; k < N; k++) {
      if (!yPlanes[k] || !jpegs[k]) missing.push(k);
    }

    if (missing.length > 0) {
      video.pause();
      for (let m = 0; m < missing.length; m++) {
        const slot = missing[m];
        const t = wantedSeekTimes[slot];
        const nextT = slot + 1 < N ? wantedSeekTimes[slot + 1] : t + frameGap;
        const target = t + Math.min(nextT - t, 0.04) * 0.35;
        await seekExact(video, target);
        await captureSlot(slot);
        onProgress?.(
          0.8 + 0.18 * ((m + 1) / missing.length),
          `Bilder werden vervollständigt (${N - missing.length + m + 1}/${N}) …`,
        );
      }
    }
  } finally {
    releaseVideo(video);
    URL.revokeObjectURL(decodeUrl);
    releaseCanvas(dispCanvas);
    releaseCanvas(anaCanvas);
  }

  // Sicherstellen, dass alle Slots gefüllt sind (Not-Fallback: Nachbar kopieren)
  for (let k = 0; k < N; k++) {
    if (!yPlanes[k]) {
      const ref = k > 0 ? k - 1 : yPlanes.findIndex((p) => p !== null);
      if (ref >= 0 && yPlanes[ref]) {
        yPlanes[k] = yPlanes[ref]!.slice();
        cbPlanes[k] = cbPlanes[ref]!.slice();
        crPlanes[k] = crPlanes[ref]!.slice();
        jpegs[k] = jpegs[ref]!;
      }
    }
  }

  const effStats = describeTimes(timesSec);
  onProgress?.(1, 'Fertig');

  return {
    count: N,
    width: info.width,
    height: info.height,
    analysisW,
    analysisH,
    chromaW,
    chromaH,
    analysisScale: info.width / analysisW,
    timesSec,
    effectiveFps: effStats.fps,
    jpegs: jpegs as Blob[],
    yPlanes: yPlanes as Uint8Array[],
    cbPlanes: cbPlanes as Uint8Array[],
    crPlanes: crPlanes as Uint8Array[],
  };
}

/**
 * Kleiner LRU-Cache (max. 6 Bilder), der JPEG-Blobs in HTMLImageElement dekodiert
 * und alte ObjectURLs sauber freigibt – verhindert Safari-15-Speicherüberlauf.
 */
export class FrameImageCache {
  private readonly cache = new Map<number, { img: HTMLImageElement; url: string }>();
  private readonly maxEntries = 6;
  private clip: ClipFrames | null = null;

  attach(clip: ClipFrames | null): void {
    this.clear();
    this.clip = clip;
  }

  async get(frame: number): Promise<HTMLImageElement | null> {
    const clip = this.clip;
    if (!clip || clip.count === 0) return null;
    const idx = Math.max(0, Math.min(clip.count - 1, Math.round(frame)));
    const hit = this.cache.get(idx);
    if (hit) {
      this.cache.delete(idx);
      this.cache.set(idx, hit);
      return hit.img;
    }
    const blob = clip.jpegs[idx];
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    try {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('decode'));
        img.src = url;
      });
    } catch {
      URL.revokeObjectURL(url);
      return null;
    }
    this.cache.set(idx, { img, url });
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value as number;
      const entry = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (entry) URL.revokeObjectURL(entry.url);
    }
    return img;
  }

  clear(): void {
    for (const entry of this.cache.values()) {
      URL.revokeObjectURL(entry.url);
    }
    this.cache.clear();
  }
}
