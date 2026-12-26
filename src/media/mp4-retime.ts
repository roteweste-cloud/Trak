/**
 * Zero-Copy-MP4/MOV-Strecker für Safari 15 (iPad Air 2 ohne WebCodecs).
 *
 * Streckt ein nicht-fragmentiertes High-FPS-Video (>= 75 B/s, z. B. 120 oder 240 B/s)
 * für das <video>-Element auf ca. 30 B/s, indem NUR eine Kopie der kleinen moov-Box
 * (typ. 50–300 KB) in-place gepatcht wird:
 *  - Byte-Länge der moov-Box bleibt auf das Byte identisch → mdat verschiebt sich nicht,
 *    alle stco/co64-Offsets bleiben 100 % gültig.
 *  - mdat wird per Blob.slice ohne Kopieren im Speicher eingebunden (Zero-Copy).
 *  - Video-mdhd.timescale wird durch `factor` geteilt (z. B. 600 → 150 für 4×).
 *  - mvhd.duration & tkhd.duration werden entsprechend multipliziert.
 *  - Mehrteilige/Rampen-edts sowie Nicht-Video-Tracks (Audio, Timed Metadata) werden
 *    in-place als 'free'-Box neutralisiert, sodass Safari 15.6 jedes einzelne Bild
 *    sauber im 33,3-ms-Raster anspringen kann.
 */
import { boxes, child, describeTimes, fourcc, u64, type Box, type Mp4Timeline } from './mp4';

export interface RetimedVideo {
  /** Zero-Copy-Blob für <video> (nur geklonte moov-Box gepatcht). */
  blob: Blob;
  /** Exakter Streckfaktor (z. B. 4.0 bei 120 -> 30 B/s). */
  factor: number;
  /** Seek-Zeiten in Sekunden für <video>.currentTime (= echte Zeiten * factor). */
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

export async function retimeHighFpsForVideoElement(
  file: Blob,
  tl: Mp4Timeline,
  targetFps = 30,
): Promise<RetimedVideo | null> {
  if (tl.fragmented || tl.moovOffset < 0 || tl.moovSize <= 8) return null;
  const stats = describeTimes(tl.times);
  if (stats.fps < 75) return null;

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
  let clearedEdts = false;

  for (const b of boxes(dv, root.payload, root.end)) {
    if (b.type === 'mvhd') {
      const v = dv.getUint8(b.payload);
      const durOff = b.payload + (v === 1 ? 24 : 16);
      if (durOff + (v === 1 ? 8 : 4) <= b.end) scaleDuration(dv, durOff, v, actualFactor);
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
          const elst = child(dv, edts, 'elst');
          let canScaleInPlace = false;
          if (elst && elst.payload + 8 <= elst.end && !tl.hadElstRamp) {
            const ev = dv.getUint8(elst.payload);
            const n = dv.getUint32(elst.payload + 4);
            if (n === 1) {
              const rateOff = elst.payload + 8 + (ev === 1 ? 16 : 8);
              const rate = dv.getInt16(rateOff) + dv.getUint16(rateOff + 2) / 65536;
              if (Math.abs(rate - 1) < 0.01) {
                scaleDuration(dv, elst.payload + 8, ev, actualFactor);
                canScaleInPlace = true;
              }
            }
          }
          if (!canScaleInPlace) {
            // Mehrteilige oder Rampen-Edit-List in-place neutralisieren (gleiche Byte-Länge)
            writeFourcc(bytes, edts.start + 4, 'free');
            clearedEdts = true;
          }
        }
      } else {
        // Audio- / Timed-Metadata-Tracks in-place neutralisieren, damit Safari 15.6 stumm und linear dekodiert
        writeFourcc(bytes, b.start + 4, 'free');
      }
    }
  }

  if (!patchedVideo) return null;

  // Seek-Zeiten für <video>.currentTime berechnen
  const t0 = clearedEdts ? tl.times[0] : 0;
  const seekTimes = new Float64Array(tl.times.length);
  for (let i = 0; i < tl.times.length; i++) {
    seekTimes[i] = (tl.times[i] - t0) * actualFactor;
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
