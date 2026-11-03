/**
 * Liest nur die Zeitleiste eines MP4/MOV (kein Dekodieren). Die echten Präsentationszeiten
 * jedes Bildes sind die Grundlage jeder Zeitmessung: iPhone-Videos haben oft variable
 * Bildabstände, und `currentTime` des Video-Elements ist nicht bildgenau.
 *
 * Unterstützt: stts, ctts (v0/v1), elst (leere und echte Edits), mdhd, fragmentiertes MP4
 * (moof/traf/tfhd/tfdt/trun, wie MediaRecorder es in Safari erzeugt). Liest per Blob.slice
 * nur die nötigen Boxen, nie die ganze Datei.
 */

export interface Mp4Timeline {
  /** Präsentationszeiten in Sekunden, in Anzeigereihenfolge (Zeitachse wie `video.currentTime`). */
  times: Float64Array;
  fragmented: boolean;
  codecBox: string | null;
}

interface Box {
  type: string;
  start: number;
  payload: number;
  end: number;
}

function fourcc(dv: DataView, off: number): string {
  return String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
}

function u64(dv: DataView, off: number): number {
  return dv.getUint32(off) * 4294967296 + dv.getUint32(off + 4);
}

function* boxes(dv: DataView, from: number, to: number): Generator<Box> {
  let pos = from;
  while (pos + 8 <= to) {
    let size = dv.getUint32(pos);
    const type = fourcc(dv, pos + 4);
    let hdr = 8;
    if (size === 1) {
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

function child(dv: DataView, box: Box, type: string): Box | null {
  for (const b of boxes(dv, box.payload, box.end)) if (b.type === type) return b;
  return null;
}

interface Edit {
  duration: number;
  mediaTime: number;
}

interface TrackInfo {
  id: number;
  timescale: number;
  handler: string;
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
  const info: TrackInfo = { id, timescale, handler, dts: [], cto: [], edits: [], defaultDuration: 0 };

  const edts = child(dv, trak, 'edts');
  const elst = edts ? child(dv, edts, 'elst') : null;
  if (elst) {
    const v = dv.getUint8(elst.payload);
    const n = dv.getUint32(elst.payload + 4);
    let p = elst.payload + 8;
    for (let i = 0; i < n; i++) {
      if (v === 1) {
        info.edits.push({ duration: u64(dv, p), mediaTime: Number(dv.getBigInt64(p + 8)) });
        p += 20;
      } else {
        info.edits.push({ duration: dv.getUint32(p), mediaTime: dv.getInt32(p + 4) });
        p += 12;
      }
    }
  }

  const minf = child(dv, mdia, 'minf');
  const stbl = minf ? child(dv, minf, 'stbl') : null;
  if (stbl) {
    const stts = child(dv, stbl, 'stts');
    if (stts) {
      const n = dv.getUint32(stts.payload + 4);
      let p = stts.payload + 8;
      let t = 0;
      for (let i = 0; i < n; i++) {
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
      const v = dv.getUint8(ctts.payload);
      const n = dv.getUint32(ctts.payload + 4);
      let p = ctts.payload + 8;
      for (let i = 0; i < n; i++) {
        const count = dv.getUint32(p);
        const off = v === 1 ? dv.getInt32(p + 4) : dv.getInt32(p + 4);
        for (let k = 0; k < count; k++) info.cto.push(off);
        p += 8;
      }
    }
  }
  return info;
}

async function readSlice(file: Blob, start: number, end: number): Promise<DataView> {
  const buf = await file.slice(start, end).arrayBuffer();
  return new DataView(buf);
}

export async function readMp4Timeline(file: Blob): Promise<Mp4Timeline | null> {
  try {
    const total = file.size;
    let pos = 0;
    let moov: DataView | null = null;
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
      if (type === 'moov' && size < 256 * 1024 * 1024) moov = await readSlice(file, pos, pos + size);
      if (type === 'moof') moofs.push({ dv: await readSlice(file, pos, pos + size), abs: pos });
      pos += size;
    }
    if (!moov || !sawFtyp) return null;

    const root = { type: 'moov', start: 0, payload: 8, end: moov.byteLength };
    let video: TrackInfo | null = null;
    let movieTimescale = 1000;
    let defaultDur = 0;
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
            const v = m.dv.getUint8(trun.payload);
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
              if (tf & 0x800) { off = v === 1 ? m.dv.getInt32(q) : m.dv.getInt32(q); q += 4; }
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
    for (const e of video.edits) {
      if (e.mediaTime === -1) {
        if (!seen) delay += e.duration / movieTimescale;
      } else if (!seen) {
        mediaStart = e.mediaTime;
        seen = true;
      }
    }
    const pts: number[] = [];
    for (let i = 0; i < dts.length; i++) {
      const raw = dts[i] + (cto[i] ?? 0);
      if (raw < mediaStart) continue; // vom Edit abgeschnitten
      pts.push((raw - mediaStart) / ts + delay);
    }
    pts.sort((a, b) => a - b);
    return { times: Float64Array.from(pts), fragmented: moofs.length > 0, codecBox: null };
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
