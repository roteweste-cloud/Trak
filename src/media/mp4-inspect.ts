/**
 * Zero-Copy MP4/MOV- & fMP4-Zeitleisten-Parser (liest per Blob.slice nur Container-Boxen).
 * Unterstützt klassische MP4/MOV (stts, ctts, elst inkl. QuickTime-Zeitlupenrampen, Apple-Metadaten)
 * sowie fragmentierte MP4s (moof/traf/tfhd/tfdt/trun aus Safari MediaRecorder).
 */

export interface Box {
  type: string;
  start: number;
  payload: number;
  end: number;
}

export interface Mp4Timeline {
  /** Echte Präsentationszeiten in Sekunden ab 0 (bei Zeitlupenrampen unverzerrte Sensorzeit). */
  times: Float64Array;
  /** Wiedergabezeiten im <video>-Element (falls elst eine Rampe enthielt). */
  playbackTimes: Float64Array | null;
  fragmented: boolean;
  moovOffset: number;
  moovSize: number;
  videoTimescale: number;
  movieTimescale: number;
  hadElstRamp: boolean;
  taggedCaptureFps?: number;
  appleDevice?: string;
}

export function fourcc(dv: DataView, off: number): string {
  return String.fromCharCode(
    dv.getUint8(off),
    dv.getUint8(off + 1),
    dv.getUint8(off + 2),
    dv.getUint8(off + 3),
  );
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
  for (const b of boxes(dv, box.payload, box.end)) {
    if (b.type === type) return b;
  }
  return null;
}

interface EditEntry {
  duration: number;
  mediaTime: number;
  mediaRate: number;
}

interface TrackBoxInfo {
  id: number;
  timescale: number;
  handler: string;
  dts: number[];
  cto: number[];
  edits: EditEntry[];
  defaultSampleDuration: number;
}

function parseTrak(dv: DataView, trak: Box): TrackBoxInfo | null {
  const tkhd = child(dv, trak, 'tkhd');
  const mdia = child(dv, trak, 'mdia');
  if (!tkhd || !mdia) return null;
  const tkv = dv.getUint8(tkhd.payload);
  const id = dv.getUint32(tkhd.payload + (tkv === 1 ? 20 : 12));
  const mdhd = child(dv, mdia, 'mdhd');
  const hdlr = child(dv, mdia, 'hdlr');
  if (!mdhd || !hdlr || hdlr.payload + 12 > hdlr.end) return null;
  const mv = dv.getUint8(mdhd.payload);
  const timescale = dv.getUint32(mdhd.payload + (mv === 1 ? 20 : 12));
  const handler = fourcc(dv, hdlr.payload + 8);

  const info: TrackBoxInfo = {
    id,
    timescale,
    handler,
    dts: [],
    cto: [],
    edits: [],
    defaultSampleDuration: 0,
  };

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
        // Safari 15 sicher: 64-Bit-signed ohne BigInt-Zwang
        const mtHi = dv.getInt32(p + 8);
        const mtLo = dv.getUint32(p + 12);
        const mediaTime = mtHi * 4294967296 + mtLo;
        info.edits.push({ duration: u64(dv, p), mediaTime, mediaRate: rate || 1 });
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
    const stts = child(dv, stbl, 'stts');
    if (stts && stts.payload + 8 <= stts.end) {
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
    if (ctts && ctts.payload + 8 <= ctts.end && info.dts.length > 0) {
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

function decodeUtf8(dv: DataView, start: number, len: number): string {
  const bytes = new Uint8Array(dv.buffer, dv.byteOffset + start, len);
  return new TextDecoder('utf-8').decode(bytes);
}

function parseQuickTimeMeta(dv: DataView, meta: Box): { taggedCaptureFps?: number; appleDevice?: string } {
  const out: { taggedCaptureFps?: number; appleDevice?: string } = {};
  if (meta.payload + 8 > meta.end) return out;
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

interface TopBox {
  type: string;
  start: number;
  end: number;
}

async function scanTopBoxes(file: Blob): Promise<TopBox[]> {
  const out: TopBox[] = [];
  let pos = 0;
  let guard = 0;
  while (pos + 8 <= file.size && guard++ < 50000) {
    const hdr = await readSlice(file, pos, Math.min(pos + 16, file.size));
    let size = hdr.getUint32(0);
    const type = fourcc(hdr, 4);
    if (size === 1) {
      if (hdr.byteLength < 16) break;
      size = u64(hdr, 8);
    } else if (size === 0) {
      size = file.size - pos;
    }
    if (size < 8 || pos + size > file.size) break;
    out.push({ type, start: pos, end: pos + size });
    pos += size;
  }
  return out;
}

function parseMoof(dv: DataView, videoId: number, defaultDur: number): number[] {
  const pts: number[] = [];
  const root: Box = { type: 'moof', start: 0, payload: 8, end: dv.byteLength };
  for (const traf of boxes(dv, root.payload, root.end)) {
    if (traf.type !== 'traf') continue;
    const tfhd = child(dv, traf, 'tfhd');
    if (!tfhd || tfhd.payload + 8 > tfhd.end) continue;
    const tfFlags = dv.getUint32(tfhd.payload) & 0xffffff;
    const trackId = dv.getUint32(tfhd.payload + 4);
    if (trackId !== videoId) continue;

    let p = tfhd.payload + 8;
    if (tfFlags & 0x000001) p += 8;
    if (tfFlags & 0x000002) p += 4;
    let sampleDur = defaultDur;
    if (tfFlags & 0x000008 && p + 4 <= tfhd.end) {
      sampleDur = dv.getUint32(p);
      p += 4;
    }

    let baseTime = 0;
    const tfdt = child(dv, traf, 'tfdt');
    if (tfdt && tfdt.payload + 8 <= tfdt.end) {
      const v = dv.getUint8(tfdt.payload);
      baseTime = v === 1 && tfdt.payload + 12 <= tfdt.end ? u64(dv, tfdt.payload + 4) : dv.getUint32(tfdt.payload + 4);
    }

    let cur = baseTime;
    for (const trun of boxes(dv, traf.payload, traf.end)) {
      if (trun.type !== 'trun' || trun.payload + 8 > trun.end) continue;
      const v = dv.getUint8(trun.payload);
      const flags = dv.getUint32(trun.payload) & 0xffffff;
      const count = dv.getUint32(trun.payload + 4);
      let q = trun.payload + 8;
      if (flags & 0x000001) q += 4; // data_offset
      if (flags & 0x000004) q += 4; // first_sample_flags
      for (let i = 0; i < count; i++) {
        let dur = sampleDur;
        let cto = 0;
        if (flags & 0x000100 && q + 4 <= trun.end) {
          dur = dv.getUint32(q);
          q += 4;
        }
        if (flags & 0x000200) q += 4; // sample_size
        if (flags & 0x000400) q += 4; // sample_flags
        if (flags & 0x000800 && q + 4 <= trun.end) {
          cto = v === 0 ? dv.getUint32(q) : dv.getInt32(q);
          q += 4;
        }
        pts.push(cur + cto);
        cur += dur;
      }
    }
  }
  return pts;
}

export interface TimeStats {
  fps: number;
  duration: number;
  variable: boolean;
}

export function describeTimes(times: Float64Array): TimeStats {
  const n = times.length;
  if (n < 2) return { fps: 30, duration: 0, variable: false };
  const duration = Math.max(0, times[n - 1] - times[0]);
  const diffs: number[] = [];
  for (let i = 1; i < n; i++) {
    const d = times[i] - times[i - 1];
    if (d > 1e-6) diffs.push(d);
  }
  if (!diffs.length) return { fps: 30, duration, variable: false };
  diffs.sort((a, b) => a - b);
  const med = diffs[diffs.length >> 1];
  const p10 = diffs[Math.floor(diffs.length * 0.1)];
  const p90 = diffs[Math.floor(diffs.length * 0.9)];
  const variable = (p90 - p10) / med > 0.08;
  return { fps: 1 / med, duration, variable };
}

export async function readMp4Timeline(file: Blob): Promise<Mp4Timeline | null> {
  if (file.size < 16) return null;
  try {
    const top = await scanTopBoxes(file);
    const moovBox = top.find((b) => b.type === 'moov');
    if (!moovBox || moovBox.end - moovBox.start > 32 * 1024 * 1024) return null;

    const moovDv = await readSlice(file, moovBox.start, moovBox.end);
    const moovRoot: Box = { type: 'moov', start: 0, payload: 8, end: moovDv.byteLength };
    const mvhd = child(moovDv, moovRoot, 'mvhd');
    if (!mvhd || mvhd.payload + 16 > mvhd.end) return null;
    const mv = moovDv.getUint8(mvhd.payload);
    const movieTimescale = moovDv.getUint32(mvhd.payload + (mv === 1 ? 20 : 12)) || 1000;

    let video: TrackBoxInfo | null = null;
    for (const b of boxes(moovDv, moovRoot.payload, moovRoot.end)) {
      if (b.type !== 'trak') continue;
      const t = parseTrak(moovDv, b);
      if (t && t.handler === 'vide') {
        video = t;
        break;
      }
    }
    if (!video || !video.timescale) return null;

    // Default-Sample-Dauer aus mvex/trex (für fragmentierte MP4s)
    const mvex = child(moovDv, moovRoot, 'mvex');
    if (mvex) {
      for (const b of boxes(moovDv, mvex.payload, mvex.end)) {
        if (b.type !== 'trex' || b.payload + 24 > b.end) continue;
        const tid = moovDv.getUint32(b.payload + 4);
        if (tid === video.id) {
          video.defaultSampleDuration = moovDv.getUint32(b.payload + 12);
        }
      }
    }

    const metaBox = child(moovDv, moovRoot, 'meta');
    const qtMeta = metaBox ? parseQuickTimeMeta(moovDv, metaBox) : {};

    const moofs = top.filter((b) => b.type === 'moof');
    const fragmented = moofs.length > 0;
    const rawPts: number[] = [];

    if (video.dts.length > 0) {
      for (let i = 0; i < video.dts.length; i++) {
        rawPts.push(video.dts[i] + (video.cto[i] ?? 0));
      }
    }
    if (fragmented) {
      for (const mf of moofs) {
        if (mf.end - mf.start > 8 * 1024 * 1024) continue;
        const mfdv = await readSlice(file, mf.start, mf.end);
        const fpts = parseMoof(mfdv, video.id, video.defaultSampleDuration);
        for (let i = 0; i < fpts.length; i++) rawPts.push(fpts[i]);
      }
    }

    if (rawPts.length < 2) return null;
    rawPts.sort((a, b) => a - b);

    // Doppelte Zeitstempel entfernen
    const uniquePts: number[] = [rawPts[0]];
    for (let i = 1; i < rawPts.length; i++) {
      if (rawPts[i] > uniquePts[uniquePts.length - 1]) uniquePts.push(rawPts[i]);
    }
    if (uniquePts.length < 2) return null;

    const ts = video.timescale;
    const hadElstRamp = video.edits.some((e) => e.mediaTime >= 0 && e.mediaRate > 0 && e.mediaRate < 0.9);

    // Unverzerrte Sensor-Zeitachse ab 0
    const t0 = uniquePts[0];
    const times = new Float64Array(uniquePts.length);
    for (let i = 0; i < uniquePts.length; i++) {
      times[i] = (uniquePts[i] - t0) / ts;
    }

    // Optionale Wiedergabe-Zeitachse (wenn elst Rampen oder Offset enthält)
    let playbackTimes: Float64Array | null = null;
    if (video.edits.length > 0 && !fragmented) {
      const pb = new Float64Array(uniquePts.length);
      let mapped = 0;
      let moviePos = 0;
      for (const e of video.edits) {
        const segDurSec = e.duration / movieTimescale;
        if (e.mediaTime < 0) {
          moviePos += segDurSec;
          continue;
        }
        const mediaStart = e.mediaTime / ts;
        const rate = e.mediaRate || 1;
        const mediaEnd = mediaStart + segDurSec * rate;
        for (let i = 0; i < uniquePts.length; i++) {
          const mt = uniquePts[i] / ts;
          if (mt >= mediaStart - 1e-4 && mt <= mediaEnd + 1e-4) {
            pb[i] = moviePos + (mt - mediaStart) / rate;
            mapped++;
          }
        }
        moviePos += segDurSec;
      }
      if (mapped >= uniquePts.length * 0.8) {
        playbackTimes = pb;
      }
    }

    return {
      times,
      playbackTimes,
      fragmented,
      moovOffset: moovBox.start,
      moovSize: moovBox.end - moovBox.start,
      videoTimescale: ts,
      movieTimescale,
      hadElstRamp,
      taggedCaptureFps: qtMeta.taggedCaptureFps,
      appleDevice: qtMeta.appleDevice,
    };
  } catch {
    return null;
  }
}
