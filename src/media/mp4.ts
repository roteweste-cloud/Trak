/**
 * Liest nur die Zeitleiste eines MP4/MOV (kein Dekodieren). Die echten Präsentationszeiten
 * jedes Bildes sind die Grundlage jeder Zeitmessung: iPhone-/iPad-Videos haben oft variable
 * Bildabstände, und `currentTime` des Video-Elements ist nicht bildgenau.
 *
 * Unterstützt: stts, ctts (v0/v1), mehrteilige elst inkl. mediaRate (QuickTime-Zeitlupenrampen),
 * mdhd, QuickTime-Metadaten (moov/meta/keys+ilst), fragmentiertes MP4 (moof/traf/tfhd/tfdt/trun,
 * wie MediaRecorder es in Safari erzeugt). Liest per Blob.slice nur die nötigen Boxen, nie die ganze Datei.
 */

export interface Mp4Timeline {
  /** Echte Präsentationszeiten in Sekunden, in Anzeigereihenfolge (bei HFR-Rampen unverzerrte Sensorzeit). */
  times: Float64Array;
  /** Optionale Wiedergabe-Zeitachse (wie `video.currentTime`), falls elst eine Zeitlupen-Rampe enthält. */
  playbackTimes?: Float64Array;
  fragmented: boolean;
  codecBox: string | null;
  /** Byte-Position und Größe der moov-Box in der Datei (für Zero-Copy-Retiming). */
  moovOffset: number;
  moovSize: number;
  videoTimescale: number;
  movieTimescale: number;
  /** True, wenn elst mindestens ein Segment mit mediaRate < 0.9 enthielt (QuickTime-Slow-Mo-Rampe). */
  hadElstRamp: boolean;
  /** Aus QuickTime-Metadaten ausgelesene Aufnahmerate (z. B. 120), falls vorhanden. */
  taggedCaptureFps?: number;
  /** QuickTime full-frame-rate-playback-intent (0 = Zeitlupe, 1 = volle Rate). */
  fullFrameRateIntent?: number;
  /** Gerätename aus QuickTime-Metadaten (z. B. "Apple iPad Air 2"), falls vorhanden. */
  appleDevice?: string;
}

export interface Box {
  type: string;
  start: number;
  payload: number;
  end: number;
}

export function fourcc(dv: DataView, off: number): string {
  return String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
}

export function u64(dv: DataView, off: number): number {
  return dv.getUint32(off) * 4294967296 + dv.getUint32(off + 4);
}

export function* boxes(dv: DataView, from: number, to: number): Generator<Box> {
  let pos = from;
  while (pos + 8 <= to) {
    let size = dv.getUint32(pos);
    const type = fourcc(dv, pos + 4);
    let hdr = 8;
    if (size === 1) {
      if (pos + 16 > to) return;
      size = u64(dv, pos + 8);
      hdr = 16;
    } else if (size === 0) {
      size = to - pos;
    }
    if (size < hdr || pos + size > to) return;
    yield { type, start: pos, payload: pos + hdr, end: pos + size };
    pos += size;
  }
}

export function child(dv: DataView, box: Box, type: string): Box | null {
  for (const b of boxes(dv, box.payload, box.end)) if (b.type === type) return b;
  return null;
}

interface Edit {
  duration: number;
  mediaTime: number;
  /** Fixkomma 16.16 (1.0 = normal, 0.25 = 4× Zeitlupe). */
  mediaRate: number;
}

interface TrackInfo {
  id: number;
  timescale: number;
  handler: string;
  codecBox: string | null;
  dts: number[];
  cto: number[];
  edits: Edit[];
  defaultDuration: number;
}

function parseTrak(dv: DataView, trak: Box): TrackInfo | null {
  const tkhd = child(dv, trak, 'tkhd');
  const mdia = child(dv, trak, 'mdia');
  if (!tkhd || !mdia) return null;
  const tkv = dv.getUint8(tkhd.payload);
  const id = dv.getUint32(tkhd.payload + (tkv === 1 ? 20 : 12));
  const mdhd = child(dv, mdia, 'mdhd');
  const hdlr = child(dv, mdia, 'hdlr');
  if (!mdhd || !hdlr) return null;
  const mv = dv.getUint8(mdhd.payload);
  const timescale = dv.getUint32(mdhd.payload + (mv === 1 ? 20 : 12));
  const handler = fourcc(dv, hdlr.payload + 8);
  const info: TrackInfo = { id, timescale, handler, codecBox: null, dts: [], cto: [], edits: [], defaultDuration: 0 };

  const edts = child(dv, trak, 'edts');
  const elst = edts ? child(dv, edts, 'elst') : null;
  if (elst && elst.payload + 8 <= elst.end) {
    const v = dv.getUint8(elst.payload);
    const n = dv.getUint32(elst.payload + 4);
    let p = elst.payload + 8;
    for (let i = 0; i < n; i++) {
      if (v === 1) {
        if (p + 20 > elst.end) break;
        const rate = dv.getInt16(p + 16) + dv.getUint16(p + 18) / 65536;
        info.edits.push({ duration: u64(dv, p), mediaTime: Number(dv.getBigInt64(p + 8)), mediaRate: rate || 1 });
        p += 20;
      } else {
        if (p + 12 > elst.end) break;
        const rate = dv.getInt16(p + 8) + dv.getUint16(p + 10) / 65536;
        info.edits.push({ duration: dv.getUint32(p), mediaTime: dv.getInt32(p + 4), mediaRate: rate || 1 });
        p += 12;
      }
    }
  }

  const minf = child(dv, mdia, 'minf');
  const stbl = minf ? child(dv, minf, 'stbl') : null;
  if (stbl) {
    const stsd = child(dv, stbl, 'stsd');
    if (stsd && stsd.payload + 16 <= stsd.end) {
      const count = dv.getUint32(stsd.payload + 4);
      if (count >= 1) info.codecBox = fourcc(dv, stsd.payload + 12);
    }
    const stts = child(dv, stbl, 'stts');
    if (stts) {
      const n = dv.getUint32(stts.payload + 4);
      let p = stts.payload + 8;
      let t = 0;
      for (let i = 0; i < n; i++) {
        if (p + 8 > stts.end) break;
        const count = dv.getUint32(p);
        const delta = dv.getUint32(p + 4);
        for (let k = 0; k < count; k++) {
          info.dts.push(t);
          t += delta;
        }
        p += 8;
      }
    }
    const ctts = child(dv, stbl, 'ctts');
    if (ctts && info.dts.length) {
      const n = dv.getUint32(ctts.payload + 4);
      let p = ctts.payload + 8;
      for (let i = 0; i < n; i++) {
        if (p + 8 > ctts.end) break;
        const count = dv.getUint32(p);
        const off = dv.getInt32(p + 4);
        for (let k = 0; k < count; k++) info.cto.push(off);
        p += 8;
      }
    }
  }
  return info;
}

interface QuickTimeMeta {
  taggedCaptureFps?: number;
  fullFrameRateIntent?: number;
  appleDevice?: string;
}

function decodeUtf8(dv: DataView, start: number, len: number): string {
  const bytes = new Uint8Array(dv.buffer, dv.byteOffset + start, len);
  return new TextDecoder('utf-8').decode(bytes);
}

/** Liest Apple QuickTime-Metadaten aus moov/meta (keys + ilst). */
function parseQuickTimeMeta(dv: DataView, meta: Box): QuickTimeMeta {
  const out: QuickTimeMeta = {};
  if (meta.payload + 8 > meta.end) return out;
  // QuickTime-meta startet direkt mit Child-Boxen (hdlr/keys/ilst); ISO-BMFF-meta hat 4-Byte version+flags.
  const firstType = fourcc(dv, meta.payload + 4);
  const start = firstType === 'hdlr' || firstType === 'keys' || firstType === 'ilst' ? meta.payload : meta.payload + 4;
  if (start >= meta.end) return out;

  let keysBox: Box | null = null;
  let ilstBox: Box | null = null;
  for (const b of boxes(dv, start, meta.end)) {
    if (b.type === 'keys') keysBox = b;
    else if (b.type === 'ilst') ilstBox = b;
  }
  if (!keysBox || !ilstBox || keysBox.payload + 8 > keysBox.end) return out;

  const keyCount = dv.getUint32(keysBox.payload + 4);
  const keys: string[] = [];
  let kp = keysBox.payload + 8;
  for (let i = 0; i < keyCount && kp + 8 <= keysBox.end; i++) {
    const ksize = dv.getUint32(kp);
    if (ksize < 8 || kp + ksize > keysBox.end) break;
    keys.push(decodeUtf8(dv, kp + 8, ksize - 8));
    kp += ksize;
  }

  let make = '';
  let model = '';
  for (const item of boxes(dv, ilstBox.payload, ilstBox.end)) {
    // 1-basierter Index steht als uint32 im 4-Byte-Typfeld der Item-Box
    const idx = dv.getUint32(item.start + 4);
    const key = keys[idx - 1];
    if (!key) continue;
    const data = child(dv, item, 'data');
    if (!data || data.payload + 8 > data.end) continue;
    const typeInd = dv.getUint32(data.payload) & 0xffffff;
    const vStart = data.payload + 8;
    const vLen = data.end - vStart;
    if (vLen <= 0) continue;

    let numVal: number | null = null;
    let strVal: string | null = null;
    if (typeInd === 1) {
      strVal = decodeUtf8(dv, vStart, vLen).trim();
      const parsed = Number(strVal);
      if (Number.isFinite(parsed)) numVal = parsed;
    } else if (typeInd === 23 && vLen >= 4) {
      numVal = dv.getFloat32(vStart);
    } else if (typeInd === 24 && vLen >= 8) {
      numVal = dv.getFloat64(vStart);
    } else if ((typeInd === 21 || typeInd === 22 || typeInd === 65 || typeInd === 66 || typeInd === 67) && vLen >= 1) {
      if (vLen === 1) numVal = typeInd === 22 ? dv.getUint8(vStart) : dv.getInt8(vStart);
      else if (vLen === 2) numVal = typeInd === 22 ? dv.getUint16(vStart) : dv.getInt16(vStart);
      else if (vLen >= 4) numVal = typeInd === 22 ? dv.getUint32(vStart) : dv.getInt32(vStart);
    }

    if ((key === 'com.apple.quicktime.video-framerate' || key === 'com.apple.quicktime.camera.framerate') && numVal && numVal > 0) {
      out.taggedCaptureFps = numVal;
    } else if (key === 'com.apple.quicktime.full-frame-rate-playback-intent' && numVal !== null) {
      out.fullFrameRateIntent = numVal;
    } else if (key === 'com.apple.quicktime.make' && strVal) {
      make = strVal;
    } else if (key === 'com.apple.quicktime.model' && strVal) {
      model = strVal;
    }
  }
  if (make || model) out.appleDevice = [make, model].filter(Boolean).join(' ');
  return out;
}

async function readSlice(file: Blob, start: number, end: number): Promise<DataView> {
  const buf = await file.slice(start, end).arrayBuffer();
  return new DataView(buf);
}

/** Wendet mehrteilige elst-Segmente (inkl. mediaRate) auf sortierte Media-PTS (in Media-Einheiten) an. */
function mapPlaybackTimes(
  rawSorted: number[],
  edits: Edit[],
  videoTs: number,
  movieTs: number,
): Float64Array {
  const out = new Float64Array(rawSorted.length);
  let moviePos = 0;
  let assigned = 0;

  // Hilfsliste der Segmente mit [mediaStart, mediaEnd, movieStart, rate]
  const segs: { mStart: number; mEnd: number; tStart: number; rate: number }[] = [];
  for (const e of edits) {
    const durSec = e.duration / movieTs;
    if (e.mediaTime === -1) {
      moviePos += durSec;
      continue;
    }
    const rate = e.mediaRate > 0 ? e.mediaRate : 1;
    const mStart = e.mediaTime / videoTs;
    const mSpan = durSec * rate;
    segs.push({ mStart, mEnd: mStart + mSpan, tStart: moviePos, rate });
    moviePos += durSec;
  }

  for (let i = 0; i < rawSorted.length; i++) {
    const mSec = rawSorted[i] / videoTs;
    let mapped: number | null = null;
    for (let s = 0; s < segs.length; s++) {
      const seg = segs[s];
      const isLast = s === segs.length - 1;
      if (mSec >= seg.mStart - 1e-6 && (mSec < seg.mEnd + 1e-6 || isLast)) {
        mapped = seg.tStart + (mSec - seg.mStart) / seg.rate;
        break;
      }
    }
    if (mapped !== null) {
      out[i] = mapped;
      assigned++;
    } else {
      out[i] = i > 0 ? out[i - 1] : 0;
    }
  }
  return assigned > 0 ? out : Float64Array.from(rawSorted, (r) => r / videoTs);
}

export async function readMp4Timeline(file: Blob): Promise<Mp4Timeline | null> {
  try {
    const total = file.size;
    let pos = 0;
    let moov: DataView | null = null;
    let moovOffset = -1;
    let moovSize = 0;
    const moofs: { dv: DataView; abs: number }[] = [];
    let sawFtyp = false;
    while (pos + 8 <= total) {
      const head = await readSlice(file, pos, Math.min(total, pos + 16));
      let size = head.getUint32(0);
      const type = fourcc(head, 4);
      if (size === 1 && head.byteLength >= 16) size = u64(head, 8);
      else if (size === 0) size = total - pos;
      if (size < 8) break;
      if (type === 'ftyp') sawFtyp = true;
      if (type === 'moov' && size < 256 * 1024 * 1024) {
        moovOffset = pos;
        moovSize = size;
        moov = await readSlice(file, pos, pos + size);
      }
      if (type === 'moof') moofs.push({ dv: await readSlice(file, pos, pos + size), abs: pos });
      pos += size;
    }
    if (!moov || !sawFtyp) return null;

    const root = { type: 'moov', start: 0, payload: 8, end: moov.byteLength };
    let video: TrackInfo | null = null;
    let movieTimescale = 1000;
    let defaultDur = 0;
    let qtMeta: QuickTimeMeta = {};
    for (const b of boxes(moov, root.payload, root.end)) {
      if (b.type === 'mvhd') {
        const v = moov.getUint8(b.payload);
        movieTimescale = moov.getUint32(b.payload + (v === 1 ? 20 : 12));
      } else if (b.type === 'trak' && !video) {
        const t = parseTrak(moov, b);
        if (t && t.handler === 'vide') video = t;
      } else if (b.type === 'mvex') {
        const trex = child(moov, b, 'trex');
        if (trex) defaultDur = moov.getUint32(trex.payload + 12);
      } else if (b.type === 'meta') {
        qtMeta = parseQuickTimeMeta(moov, b);
      }
    }
    if (!video) return null;

    const dts = video.dts.slice();
    const cto = video.cto.slice();
    const fragmented = moofs.length > 0 && dts.length === 0;
    if (fragmented || moofs.length > 0) {
      let next = dts.length ? dts[dts.length - 1] : 0;
      for (const m of moofs) {
        const mroot = { payload: 8, end: m.dv.byteLength };
        for (const traf of boxes(m.dv, mroot.payload, mroot.end)) {
          if (traf.type !== 'traf') continue;
          const tfhd = child(m.dv, traf, 'tfhd');
          if (!tfhd) continue;
          const flags = m.dv.getUint32(tfhd.payload) & 0xffffff;
          const trackId = m.dv.getUint32(tfhd.payload + 4);
          if (trackId !== video.id) continue;
          let p = tfhd.payload + 8;
          if (flags & 0x1) p += 8;
          if (flags & 0x2) p += 4;
          let trafDur = defaultDur;
          if (flags & 0x8) trafDur = m.dv.getUint32(p);
          const tfdt = child(m.dv, traf, 'tfdt');
          if (tfdt) {
            const v = m.dv.getUint8(tfdt.payload);
            next = v === 1 ? u64(m.dv, tfdt.payload + 4) : m.dv.getUint32(tfdt.payload + 4);
          }
          for (const trun of boxes(m.dv, traf.payload, traf.end)) {
            if (trun.type !== 'trun') continue;
            const tf = m.dv.getUint32(trun.payload) & 0xffffff;
            const count = m.dv.getUint32(trun.payload + 4);
            let q = trun.payload + 8;
            if (tf & 0x1) q += 4;
            if (tf & 0x4) q += 4;
            for (let i = 0; i < count; i++) {
              let dur = trafDur;
              let off = 0;
              if (tf & 0x100) { dur = m.dv.getUint32(q); q += 4; }
              if (tf & 0x200) q += 4;
              if (tf & 0x400) q += 4;
              if (tf & 0x800) { off = m.dv.getInt32(q); q += 4; }
              dts.push(next);
              cto.push(off);
              next += dur;
            }
          }
        }
      }
    }
    if (dts.length < 2) return null;

    const ts = video.timescale;
    let delay = 0;
    let mediaStart = 0;
    let seen = false;
    let hadElstRamp = false;
    let nonEmptyEdits = 0;
    for (const e of video.edits) {
      if (e.mediaTime === -1) {
        if (!seen) delay += e.duration / movieTimescale;
      } else {
        nonEmptyEdits++;
        if (e.mediaRate > 0 && e.mediaRate < 0.9) hadElstRamp = true;
        if (!seen) {
          mediaStart = e.mediaTime;
          seen = true;
        }
      }
    }

    const rawPts: number[] = [];
    for (let i = 0; i < dts.length; i++) {
      const raw = dts[i] + (cto[i] ?? 0);
      if (raw < mediaStart) continue; // vom Edit abgeschnitten
      rawPts.push(raw);
    }
    rawPts.sort((a, b) => a - b);

    // Echte Sensor-/Kamera-Zeitstempel (unverzerrt durch Slow-Mo-Rampe)
    const times = new Float64Array(rawPts.length);
    for (let i = 0; i < rawPts.length; i++) {
      times[i] = (rawPts[i] - mediaStart) / ts + delay;
    }

    // Wiedergabe-Zeitachse für <video>.currentTime, wenn elst eine Rampe / mehrere Segmente enthält
    let playbackTimes: Float64Array | undefined;
    if (hadElstRamp || nonEmptyEdits > 1) {
      playbackTimes = mapPlaybackTimes(rawPts, video.edits, ts, movieTimescale);
    }

    return {
      times,
      playbackTimes,
      fragmented: moofs.length > 0,
      codecBox: video.codecBox,
      moovOffset,
      moovSize,
      videoTimescale: ts,
      movieTimescale,
      hadElstRamp,
      taggedCaptureFps: qtMeta.taggedCaptureFps,
      fullFrameRateIntent: qtMeta.fullFrameRateIntent,
      appleDevice: qtMeta.appleDevice,
    };
  } catch {
    return null;
  }
}

/** Bildstatistik aus Zeitstempeln. */
export function describeTimes(times: ArrayLike<number>): { fps: number; variable: boolean; duration: number } {
  const n = times.length;
  if (n < 2) return { fps: 0, variable: false, duration: 0 };
  const d: number[] = [];
  for (let i = 1; i < n; i++) d.push(times[i] - times[i - 1]);
  const sorted = d.slice().sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  const variable = d.some((v) => Math.abs(v - med) / med > 0.05);
  const last = times[n - 1] - times[0];
  return { fps: 1 / med, variable, duration: last + med };
}
