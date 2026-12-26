/**
 * Universeller Zero-Copy-MP4/fMP4-Retimer für Safari 15 (iPad Air 2).
 *
 * Streckt High-FPS-Videos (>= 45 B/s, z. B. 60/90/120 B/s) – sowohl klassische MP4/MOV
 * als auch fragmentierte MP4s aus MediaRecorder – für das <video>-Element auf ca. 25–30 B/s.
 *
 * Trick: Es wird ausschließlich eine kleine Kopie der `moov`-Box (typ. 5–200 KB) mit
 * identischer Byte-Länge gepatcht:
 * - `mdhd.timescale` des Video-Tracks wird durch den Streckfaktor geteilt.
 *   Bei fragmentierten MP4s bleiben alle `moof`/`tfdt`/`trun`-Werte automatisch 100 % gültig,
 *   weil sie in `mdhd.timescale`-Ticks definiert sind!
 * - `mvhd.duration`, `tkhd.duration`, `mvex/mehd.fragment_duration` werden entsprechend skaliert.
 * - Audio-/Metadata-Tracks sowie Rampen-`edts` werden in-place als `'free'` neutralisiert.
 * - `mdat`/`moof` werden per `Blob.slice` zero-copy angehängt (kein Speicherkopieren!).
 */
import { boxes, child, describeTimes, fourcc, u64, type Box, type Mp4Timeline } from './mp4-inspect';

export interface RetimedVideo {
  blob: Blob;
  factor: number;
  seekTimes: Float64Array;
}

function writeFourcc(bytes: Uint8Array, off: number, s: string): void {
  bytes[off] = s.charCodeAt(0);
  bytes[off + 1] = s.charCodeAt(1);
  bytes[off + 2] = s.charCodeAt(2);
  bytes[off + 3] = s.charCodeAt(3);
}

function writeU64(dv: DataView, off: number, val: number): void {
  const hi = Math.floor(val / 4294967296);
  const lo = Math.floor(val - hi * 4294967296) >>> 0;
  dv.setUint32(off, hi >>> 0);
  dv.setUint32(off + 4, lo);
}

function scaleDuration(dv: DataView, off: number, version: number, factor: number): void {
  if (version === 1) {
    const cur = u64(dv, off);
    if (cur > 0 && cur < Number.MAX_SAFE_INTEGER / factor) {
      writeU64(dv, off, Math.round(cur * factor));
    }
  } else {
    const cur = dv.getUint32(off);
    if (cur > 0) {
      dv.setUint32(off, Math.min(0xffffffff, Math.round(cur * factor)));
    }
  }
}

function isVideoTrack(dv: DataView, trak: Box): boolean {
  const mdia = child(dv, trak, 'mdia');
  const hdlr = mdia ? child(dv, mdia, 'hdlr') : null;
  if (!hdlr || hdlr.payload + 12 > hdlr.end) return false;
  return fourcc(dv, hdlr.payload + 8) === 'vide';
}

export async function retimeHighFpsVideo(
  file: Blob,
  tl: Mp4Timeline,
  targetFps = 28,
): Promise<RetimedVideo | null> {
  if (tl.moovOffset < 0 || tl.moovSize <= 8) return null;
  const stats = describeTimes(tl.times);
  if (stats.fps < 45) return null;

  const nominalFactor = Math.max(2, Math.round(stats.fps / targetFps));
  const oldTs = tl.videoTimescale;
  const newTs = Math.max(1, Math.round(oldTs / nominalFactor));
  if (newTs >= oldTs) return null;
  const actualFactor = oldTs / newTs;

  const moovBuf = await file.slice(tl.moovOffset, tl.moovOffset + tl.moovSize).arrayBuffer();
  const bytes = new Uint8Array(moovBuf);
  const dv = new DataView(moovBuf);
  const root: Box = { type: 'moov', start: 0, payload: 8, end: dv.byteLength };

  let patchedVideo = false;

  for (const b of boxes(dv, root.payload, root.end)) {
    if (b.type === 'mvhd') {
      const v = dv.getUint8(b.payload);
      const durOff = b.payload + (v === 1 ? 24 : 16);
      if (durOff + (v === 1 ? 8 : 4) <= b.end) scaleDuration(dv, durOff, v, actualFactor);
    } else if (b.type === 'mvex') {
      const mehd = child(dv, b, 'mehd');
      if (mehd) {
        const mv = dv.getUint8(mehd.payload);
        const durOff = mehd.payload + 4;
        if (durOff + (mv === 1 ? 8 : 4) <= mehd.end) scaleDuration(dv, durOff, mv, actualFactor);
      }
    } else if (b.type === 'trak') {
      if (!patchedVideo && isVideoTrack(dv, b)) {
        patchedVideo = true;
        const tkhd = child(dv, b, 'tkhd');
        if (tkhd) {
          const tv = dv.getUint8(tkhd.payload);
          const durOff = tkhd.payload + (tv === 1 ? 28 : 20);
          if (durOff + (tv === 1 ? 8 : 4) <= tkhd.end) scaleDuration(dv, durOff, tv, actualFactor);
        }
        const mdia = child(dv, b, 'mdia');
        const mdhd = mdia ? child(dv, mdia, 'mdhd') : null;
        if (mdhd) {
          const mv = dv.getUint8(mdhd.payload);
          const tsOff = mdhd.payload + (mv === 1 ? 20 : 12);
          if (tsOff + 4 <= mdhd.end) dv.setUint32(tsOff, newTs);
        }
        const edts = child(dv, b, 'edts');
        if (edts) {
          // Edit-Listen bei High-FPS-Retiming immer sauber neutralisieren (gleiche Byte-Länge)
          writeFourcc(bytes, edts.start + 4, 'free');
        }
      } else {
        // Audio- / Metadaten-Spuren neutralisieren, damit Safari stumm und bildgenau abspielt
        writeFourcc(bytes, b.start + 4, 'free');
      }
    }
  }

  if (!patchedVideo) return null;

  const seekTimes = new Float64Array(tl.times.length);
  for (let i = 0; i < tl.times.length; i++) {
    seekTimes[i] = tl.times[i] * actualFactor;
  }

  const parts: BlobPart[] = [];
  if (tl.moovOffset > 0) parts.push(file.slice(0, tl.moovOffset));
  parts.push(bytes);
  const after = tl.moovOffset + tl.moovSize;
  if (after < file.size) parts.push(file.slice(after));

  return {
    blob: new Blob(parts, { type: file.type || 'video/mp4' }),
    factor: actualFactor,
    seekTimes,
  };
}
