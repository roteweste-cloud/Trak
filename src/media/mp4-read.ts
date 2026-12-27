// Liest Bildzeiten und Eckdaten aus MP4- und MOV-Dateien, ohne das Video selbst zu laden.

import { fpsOf, type VideoTimeline } from './timeline.ts';

export interface Box {
  type: string;
  start: number;
  body: number;
  end: number;
}

export const u64 = (v: DataView, o: number): number => v.getUint32(o) * 4294967296 + v.getUint32(o + 4);

export const fourcc = (v: DataView, o: number): string =>
  String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

/** Kästen („Boxes“) in einem Bytebereich, eine Ebene tief. */
export function boxesIn(v: DataView, from: number, to: number): Box[] {
  const out: Box[] = [];
  let o = from;
  while (o + 8 <= to) {
    let size = v.getUint32(o);
    let body = o + 8;
    if (size === 1) {
      if (o + 16 > to) break;
      size = u64(v, o + 8);
      body = o + 16;
    } else if (size === 0) size = to - o;
    if (size < body - o || o + size > to) break;
    out.push({ type: fourcc(v, o + 4), start: o, body, end: o + size });
    o += size;
  }
  return out;
}

/** Folgt einem Pfad wie „mdia/minf/stbl“. */
export function boxAt(v: DataView, parent: Box, path: string): Box | undefined {
  let cur: Box | undefined = parent;
  for (const type of path.split('/')) {
    cur = boxesIn(v, cur.body, cur.end).find((b) => b.type === type);
    if (!cur) return undefined;
  }
  return cur;
}

const load = async (file: Blob, from: number, to: number): Promise<DataView> =>
  new DataView(await file.slice(from, to).arrayBuffer());

interface TopBox {
  type: string;
  offset: number;
  size: number;
}

async function topLevel(file: Blob): Promise<TopBox[]> {
  const out: TopBox[] = [];
  let o = 0;
  while (o + 8 <= file.size) {
    const v = await load(file, o, Math.min(o + 16, file.size));
    let size = v.getUint32(0);
    const type = fourcc(v, 4);
    if (out.length === 0 && !/^(ftyp|moov|mdat|wide|free|skip|pnot|styp)$/.test(type)) return [];
    if (size === 1) size = v.byteLength >= 16 ? u64(v, 8) : 0;
    else if (size === 0) size = file.size - o;
    if (size < 8) break;
    out.push({ type, offset: o, size: Math.min(size, file.size - o) });
    o += size;
  }
  return out;
}

interface Track {
  id: number;
  timescale: number;
  dts: number[];
  pts: number[];
  /** Dauer des letzten Bildes in Zeiteinheiten der Spur */
  lastDuration: number;
  /** Beginn der Anzeige in der Spur und Leerlauf davor (Schnittliste) */
  mediaStart: number;
  lead: number;
  /** Länge der Anzeige in s, 0 = bis zum Ende */
  shown: number;
  width: number;
  height: number;
  codec: string;
  defaultDuration: number;
}

function parseVideoTrack(v: DataView, trak: Box, movieScale: number): Track | null {
  const hdlr = boxAt(v, trak, 'mdia/hdlr');
  if (!hdlr || fourcc(v, hdlr.body + 8) !== 'vide') return null;
  const mdhd = boxAt(v, trak, 'mdia/mdhd');
  const tkhd = boxAt(v, trak, 'tkhd');
  const stbl = boxAt(v, trak, 'mdia/minf/stbl');
  if (!mdhd || !tkhd || !stbl) return null;

  const long = v.getUint8(tkhd.body) === 1;
  const id = v.getUint32(tkhd.body + (long ? 20 : 12));
  const matrix = tkhd.body + (long ? 52 : 40);
  const turned = Math.abs(v.getInt32(matrix)) < 0x8000; // 90° oder 270°
  const w = v.getUint32(tkhd.end - 8) / 65536;
  const h = v.getUint32(tkhd.end - 4) / 65536;

  const t: Track = {
    id,
    timescale: v.getUint32(mdhd.body + (v.getUint8(mdhd.body) === 1 ? 20 : 12)),
    dts: [],
    pts: [],
    lastDuration: 0,
    mediaStart: 0,
    lead: 0,
    shown: 0,
    width: Math.round(turned ? h : w),
    height: Math.round(turned ? w : h),
    codec: '',
    defaultDuration: 0,
  };
  if (!t.timescale) return null;

  const parts = boxesIn(v, stbl.body, stbl.end);
  const stsd = parts.find((b) => b.type === 'stsd');
  if (stsd && stsd.end - stsd.body >= 16) t.codec = fourcc(v, stsd.body + 12);

  const stts = parts.find((b) => b.type === 'stts');
  if (stts) {
    let dts = 0;
    const n = v.getUint32(stts.body + 4);
    for (let i = 0, o = stts.body + 8; i < n && o + 8 <= stts.end; i++, o += 8) {
      const count = v.getUint32(o);
      const delta = v.getUint32(o + 4);
      for (let k = 0; k < count; k++) {
        t.dts.push(dts);
        dts += delta;
      }
      if (count) t.lastDuration = delta;
    }
  }
  t.pts = t.dts.slice();
  const ctts = parts.find((b) => b.type === 'ctts');
  if (ctts) {
    const n = v.getUint32(ctts.body + 4);
    let s = 0;
    for (let i = 0, o = ctts.body + 8; i < n && o + 8 <= ctts.end; i++, o += 8) {
      const count = v.getUint32(o);
      const off = v.getInt32(o + 4);
      for (let k = 0; k < count && s < t.pts.length; k++, s++) t.pts[s] = t.dts[s]! + off;
    }
  }

  const elst = boxAt(v, trak, 'edts/elst');
  if (elst) {
    const wide = v.getUint8(elst.body) === 1;
    const n = v.getUint32(elst.body + 4);
    for (let i = 0, o = elst.body + 8; i < n && o + (wide ? 20 : 12) <= elst.end; i++, o += wide ? 20 : 12) {
      const dur = (wide ? u64(v, o) : v.getUint32(o)) / movieScale;
      const start = wide ? v.getInt32(o + 8) * 4294967296 + v.getUint32(o + 12) : v.getInt32(o + 4);
      if (start < 0) t.lead += dur;
      else {
        t.mediaStart = start;
        t.shown = dur;
        break;
      }
    }
  }
  return t;
}

/** Bilder aus einem Fragment (moof), wie sie MediaRecorder schreibt. */
function addFragment(v: DataView, moof: Box, t: Track): void {
  for (const traf of boxesIn(v, moof.body, moof.end)) {
    if (traf.type !== 'traf') continue;
    const inner = boxesIn(v, traf.body, traf.end);
    const tfhd = inner.find((b) => b.type === 'tfhd');
    if (!tfhd || v.getUint32(tfhd.body + 4) !== t.id) continue;
    const hf = v.getUint32(tfhd.body) & 0xffffff;
    let o = tfhd.body + 8;
    if (hf & 1) o += 8;
    if (hf & 2) o += 4;
    const fallback = hf & 8 ? v.getUint32(o) : t.defaultDuration;
    const tfdt = inner.find((b) => b.type === 'tfdt');
    let dts = tfdt
      ? v.getUint8(tfdt.body) === 1
        ? u64(v, tfdt.body + 4)
        : v.getUint32(tfdt.body + 4)
      : t.dts.length
        ? t.dts[t.dts.length - 1]! + t.lastDuration
        : 0;
    for (const trun of inner) {
      if (trun.type !== 'trun') continue;
      const f = v.getUint32(trun.body) & 0xffffff;
      const count = v.getUint32(trun.body + 4);
      let p = trun.body + 8;
      if (f & 1) p += 4;
      if (f & 4) p += 4;
      const step = (f & 0x100 ? 4 : 0) + (f & 0x200 ? 4 : 0) + (f & 0x400 ? 4 : 0) + (f & 0x800 ? 4 : 0);
      if (p + step * count > trun.end) break;
      for (let i = 0; i < count; i++) {
        let q = p + i * step;
        let dur = fallback;
        if (f & 0x100) {
          dur = v.getUint32(q);
          q += 4;
        }
        if (f & 0x200) q += 4;
        if (f & 0x400) q += 4;
        t.dts.push(dts);
        t.pts.push(dts + (f & 0x800 ? v.getInt32(q) : 0));
        dts += dur;
        t.lastDuration = dur;
      }
    }
  }
}

/** Angaben zu Gerät und Aufnahmerate (QuickTime-Metadaten „keys/ilst“). */
function readMeta(v: DataView, moov: Box): { device?: string; captureFps?: number } {
  const out: { device?: string; captureFps?: number } = {};
  const holders = [moov, ...boxesIn(v, moov.body, moov.end).filter((b) => b.type === 'udta')];
  for (const holder of holders) {
    const meta = boxesIn(v, holder.body, holder.end).find((b) => b.type === 'meta');
    if (!meta) continue;
    let from = meta.body;
    if (!boxesIn(v, from, meta.end).some((b) => b.type === 'keys')) from += 4;
    const parts = boxesIn(v, from, meta.end);
    const keys = parts.find((b) => b.type === 'keys');
    const ilst = parts.find((b) => b.type === 'ilst');
    if (!keys || !ilst) continue;
    const names: string[] = [];
    const n = v.getUint32(keys.body + 4);
    for (let i = 0, o = keys.body + 8; i < n && o + 8 <= keys.end; i++) {
      const size = v.getUint32(o);
      let s = '';
      for (let k = o + 8; k < o + size && k < keys.end; k++) s += String.fromCharCode(v.getUint8(k));
      names.push(s);
      if (size < 8) break;
      o += size;
    }
    let make = '';
    let model = '';
    for (const item of boxesIn(v, ilst.body, ilst.end)) {
      const name = names[v.getUint32(item.start + 4) - 1] ?? '';
      const data = boxesIn(v, item.body, item.end).find((b) => b.type === 'data');
      if (!data) continue;
      const kind = v.getUint32(data.body);
      const p = data.body + 8;
      if (name === 'com.android.capture.fps' && kind === 23 && p + 4 <= data.end) out.captureFps = v.getFloat32(p);
      if (kind === 1 && /\.(make|model)$/.test(name)) {
        let s = '';
        for (let k = p; k < data.end; k++) s += String.fromCharCode(v.getUint8(k));
        if (name.endsWith('make')) make = s;
        else model = s;
      }
    }
    if (make || model) out.device = `${make} ${model}`.trim();
  }
  return out;
}

export async function readMp4(file: Blob): Promise<VideoTimeline | null> {
  const top = await topLevel(file);
  const moovAt = top.find((b) => b.type === 'moov');
  if (!moovAt || moovAt.size > 64e6) return null;
  const v = await load(file, moovAt.offset, moovAt.offset + moovAt.size);
  const moov = boxesIn(v, 0, v.byteLength)[0];
  if (!moov) return null;

  const mvhd = boxAt(v, moov, 'mvhd');
  const movieScale = mvhd ? v.getUint32(mvhd.body + (v.getUint8(mvhd.body) === 1 ? 20 : 12)) || 600 : 600;
  let track: Track | null = null;
  for (const b of boxesIn(v, moov.body, moov.end)) {
    if (b.type === 'trak' && !track) track = parseVideoTrack(v, b, movieScale);
  }
  if (!track) return null;

  const trex = boxAt(v, moov, 'mvex') && boxesIn(v, boxAt(v, moov, 'mvex')!.body, boxAt(v, moov, 'mvex')!.end);
  for (const b of trex ?? []) {
    if (b.type === 'trex' && v.getUint32(b.body + 4) === track.id) track.defaultDuration = v.getUint32(b.body + 12);
  }
  let fragmented = false;
  for (const b of top) {
    if (b.type !== 'moof') continue;
    fragmented = true;
    const fv = await load(file, b.offset, b.offset + b.size);
    const moof = boxesIn(fv, 0, fv.byteLength)[0];
    if (moof) addFragment(fv, moof, track);
  }
  if (track.pts.length === 0) return null;

  const scale = track.timescale;
  const frame = track.lastDuration / scale;
  const all = track.pts.map((p) => (p - track.mediaStart) / scale + track.lead).sort((a, b) => a - b);
  const stop = track.shown > 0 ? track.lead + track.shown : Infinity;
  // Nur Bilder, die wirklich gezeigt werden: Die Schnittliste kann Anfang und Ende abschneiden.
  const times = Float64Array.from(all.filter((t) => t > -Math.max(frame, 1e-3) / 2 && t < stop - 1e-6));
  if (times.length === 0) return null;
  return {
    container: 'mp4',
    times,
    end: Math.min(times[times.length - 1]! + (frame || 1 / 30), stop),
    width: track.width,
    height: track.height,
    codec: track.codec,
    fps: fpsOf(times),
    fragmented,
    head: { offset: moovAt.offset, size: moovAt.size },
    ...readMeta(v, moov),
  };
}
