/**
 * Liest die Video-Sample-Tabelle eines nicht-fragmentierten MP4/MOV für WebCodecs (VideoDecoder).
 * Extrahiert Codec-Konfiguration (avcC / hvcC), Keyframes (stss), Sample-Größen (stsz),
 * Byte-Offsets (stsc + stco/co64), Dekodier-/Anzeigereihenfolge und tkhd-Rotation.
 */
import { boxes, child, fourcc, u64, type Box, type Mp4Timeline } from './mp4';

export interface Mp4Sample {
  /** Byte-Offset in der Datei. */
  offset: number;
  /** Größe in Bytes. */
  size: number;
  /** True, wenn dieses Sample ein Keyframe (Sync-Sample) ist. */
  isKey: boolean;
  /** Präsentationszeit in Mikrosekunden (für EncodedVideoChunk). */
  timestampUs: number;
  /** Dauer in Mikrosekunden. */
  durationUs: number;
  /** Zugehöriger Index in der Anzeigereihenfolge (`displayOrder`). */
  displayIndex: number;
}

export interface Mp4TrackSamples {
  codec: string;
  description: Uint8Array;
  codedWidth: number;
  codedHeight: number;
  /** Drehung aus der tkhd-Matrix im Uhrzeigersinn (0, 90, 180, 270). */
  rotationDeg: 0 | 90 | 180 | 270;
  /** Samples in Dekodierreihenfolge (DTS). */
  samples: Mp4Sample[];
  /** Zuordnung: Anzeigebild-Index (0..n-1) -> Index in `samples` (Dekodierreihenfolge). */
  displayToDecode: Int32Array;
}

function hex2(n: number): string {
  return n.toString(16).padStart(2, '0').toUpperCase();
}

function parseRotation(dv: DataView, tkhd: Box): 0 | 90 | 180 | 270 {
  const v = dv.getUint8(tkhd.payload);
  const matOff = tkhd.payload + (v === 1 ? 52 : 40);
  if (matOff + 36 > tkhd.end) return 0;
  const a = dv.getInt32(matOff) / 65536;
  const b = dv.getInt32(matOff + 4) / 65536;
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  const norm = ((deg % 360) + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

function parseHvcCCodec(desc: Uint8Array): string {
  if (desc.length < 13) return 'hvc1.1.6.L93.B0';
  const profileSpace = (desc[1] >> 6) & 0x3;
  const tierFlag = (desc[1] >> 5) & 0x1;
  const profileIdc = desc[1] & 0x1f;
  const compat = ((desc[2] << 24) | (desc[3] << 16) | (desc[4] << 8) | desc[5]) >>> 0;
  // Bit-reverse compat für ISO-Codec-String
  let rev = 0;
  for (let i = 0; i < 32; i++) if (compat & (1 << i)) rev |= 1 << (31 - i);
  const levelIdc = desc[12];
  const space = ['', 'A', 'B', 'C'][profileSpace] ?? '';
  const tier = tierFlag ? 'H' : 'L';
  return `hvc1.${space}${profileIdc}.${(rev >>> 0).toString(16)}.${tier}${levelIdc}.B0`;
}

export async function readMp4TrackSamples(file: Blob, tl: Mp4Timeline): Promise<Mp4TrackSamples | null> {
  if (tl.fragmented || tl.moovOffset < 0 || tl.moovSize <= 8) return null;
  try {
    const moovBuf = await file.slice(tl.moovOffset, tl.moovOffset + tl.moovSize).arrayBuffer();
    const dv = new DataView(moovBuf);
    const root: Box = { type: 'moov', start: 0, payload: 8, end: dv.byteLength };

    let videoTrak: Box | null = null;
    for (const b of boxes(dv, root.payload, root.end)) {
      if (b.type !== 'trak') continue;
      const mdia = child(dv, b, 'mdia');
      const hdlr = mdia ? child(dv, mdia, 'hdlr') : null;
      if (hdlr && hdlr.payload + 12 <= hdlr.end && fourcc(dv, hdlr.payload + 8) === 'vide') {
        videoTrak = b;
        break;
      }
    }
    if (!videoTrak) return null;

    const tkhd = child(dv, videoTrak, 'tkhd');
    const rotationDeg = tkhd ? parseRotation(dv, tkhd) : 0;
    const mdia = child(dv, videoTrak, 'mdia')!;
    const minf = child(dv, mdia, 'minf');
    const stbl = minf ? child(dv, minf, 'stbl') : null;
    if (!stbl) return null;

    // 1. stsd -> Codec + Description (avcC / hvcC)
    const stsd = child(dv, stbl, 'stsd');
    if (!stsd || stsd.payload + 16 > stsd.end) return null;
    const entryStart = stsd.payload + 8;
    const entrySize = dv.getUint32(entryStart);
    if (entrySize < 86 || entryStart + entrySize > stsd.end) return null;
    const entryType = fourcc(dv, entryStart + 4);
    const codedWidth = dv.getUint16(entryStart + 32);
    const codedHeight = dv.getUint16(entryStart + 34);
    const entryBox: Box = { type: entryType, start: entryStart, payload: entryStart + 86, end: entryStart + entrySize };

    let codec = '';
    let description: Uint8Array | null = null;
    if (entryType === 'avc1' || entryType === 'avc3') {
      const avcC = child(dv, entryBox, 'avcC');
      if (!avcC || avcC.payload + 4 > avcC.end) return null;
      description = new Uint8Array(moovBuf, avcC.payload, avcC.end - avcC.payload);
      codec = `${entryType}.${hex2(description[1])}${hex2(description[2])}${hex2(description[3])}`;
    } else if (entryType === 'hvc1' || entryType === 'hev1') {
      const hvcC = child(dv, entryBox, 'hvcC');
      if (!hvcC || hvcC.payload + 13 > hvcC.end) return null;
      description = new Uint8Array(moovBuf, hvcC.payload, hvcC.end - hvcC.payload);
      codec = parseHvcCCodec(description);
    } else {
      return null;
    }

    // 2. stsz -> Sample-Größen
    const stsz = child(dv, stbl, 'stsz');
    if (!stsz || stsz.payload + 12 > stsz.end) return null;
    const uniformSize = dv.getUint32(stsz.payload + 4);
    const sampleCount = dv.getUint32(stsz.payload + 8);
    if (sampleCount < 2) return null;
    const sizes = new Uint32Array(sampleCount);
    if (uniformSize > 0) {
      sizes.fill(uniformSize);
    } else {
      if (stsz.payload + 12 + sampleCount * 4 > stsz.end) return null;
      for (let i = 0; i < sampleCount; i++) sizes[i] = dv.getUint32(stsz.payload + 12 + i * 4);
    }

    // 3. stco / co64 -> Chunk-Offsets
    const stco = child(dv, stbl, 'stco');
    const co64 = child(dv, stbl, 'co64');
    let chunkOffsets: number[] = [];
    if (stco && stco.payload + 8 <= stco.end) {
      const n = dv.getUint32(stco.payload + 4);
      chunkOffsets = new Array(n);
      for (let i = 0; i < n; i++) chunkOffsets[i] = dv.getUint32(stco.payload + 8 + i * 4);
    } else if (co64 && co64.payload + 8 <= co64.end) {
      const n = dv.getUint32(co64.payload + 4);
      chunkOffsets = new Array(n);
      for (let i = 0; i < n; i++) chunkOffsets[i] = u64(dv, co64.payload + 8 + i * 8);
    } else {
      return null;
    }

    // 4. stsc -> Sample-zu-Chunk-Zuordnung -> Byte-Offsets je Sample
    const stsc = child(dv, stbl, 'stsc');
    if (!stsc || stsc.payload + 8 > stsc.end) return null;
    const stscCount = dv.getUint32(stsc.payload + 4);
    const stscEntries: { firstChunk: number; perChunk: number }[] = [];
    for (let i = 0; i < stscCount; i++) {
      const p = stsc.payload + 8 + i * 12;
      if (p + 12 > stsc.end) break;
      stscEntries.push({ firstChunk: dv.getUint32(p), perChunk: dv.getUint32(p + 4) });
    }
    const offsets = new Float64Array(sampleCount);
    let sIdx = 0;
    for (let e = 0; e < stscEntries.length && sIdx < sampleCount; e++) {
      const startChunk = stscEntries[e].firstChunk - 1;
      const endChunk = e + 1 < stscEntries.length ? stscEntries[e + 1].firstChunk - 1 : chunkOffsets.length;
      const perChunk = stscEntries[e].perChunk;
      for (let c = startChunk; c < endChunk && c < chunkOffsets.length && sIdx < sampleCount; c++) {
        let off = chunkOffsets[c];
        for (let k = 0; k < perChunk && sIdx < sampleCount; k++) {
          offsets[sIdx] = off;
          off += sizes[sIdx];
          sIdx++;
        }
      }
    }
    if (sIdx < sampleCount) return null;

    // 5. stss -> Keyframes (1-basiert); fehlt stss, sind alle Frames Keyframes
    const stss = child(dv, stbl, 'stss');
    const keySet = new Uint8Array(sampleCount);
    if (stss && stss.payload + 8 <= stss.end) {
      const n = dv.getUint32(stss.payload + 4);
      for (let i = 0; i < n; i++) {
        const idx = dv.getUint32(stss.payload + 8 + i * 4) - 1;
        if (idx >= 0 && idx < sampleCount) keySet[idx] = 1;
      }
    } else {
      keySet.fill(1);
    }

    // 6. stts + ctts -> DTS, Dauer & PTS in Dekodierreihenfolge
    const stts = child(dv, stbl, 'stts');
    if (!stts) return null;
    const dts = new Float64Array(sampleCount);
    const dur = new Float64Array(sampleCount);
    {
      const n = dv.getUint32(stts.payload + 4);
      let p = stts.payload + 8;
      let t = 0;
      let idx = 0;
      for (let i = 0; i < n && idx < sampleCount; i++) {
        const count = dv.getUint32(p);
        const delta = dv.getUint32(p + 4);
        for (let k = 0; k < count && idx < sampleCount; k++) {
          dts[idx] = t;
          dur[idx] = delta;
          t += delta;
          idx++;
        }
        p += 8;
      }
    }
    const cto = new Int32Array(sampleCount);
    const ctts = child(dv, stbl, 'ctts');
    if (ctts) {
      const n = dv.getUint32(ctts.payload + 4);
      let p = ctts.payload + 8;
      let idx = 0;
      for (let i = 0; i < n && idx < sampleCount; i++) {
        const count = dv.getUint32(p);
        const off = dv.getInt32(p + 4);
        for (let k = 0; k < count && idx < sampleCount; k++) cto[idx++] = off;
        p += 8;
      }
    }

    const ts = tl.videoTimescale;
    const order = Array.from({ length: sampleCount }, (_, i) => i).sort((a, b) => dts[a] + cto[a] - (dts[b] + cto[b]));
    const displayToDecode = Int32Array.from(order);
    const decodeToDisplay = new Int32Array(sampleCount);
    for (let d = 0; d < sampleCount; d++) decodeToDisplay[order[d]] = d;

    const samples: Mp4Sample[] = new Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = {
        offset: offsets[i],
        size: sizes[i],
        isKey: keySet[i] === 1,
        timestampUs: Math.round(((dts[i] + cto[i]) / ts) * 1_000_000),
        durationUs: Math.max(1, Math.round((dur[i] / ts) * 1_000_000)),
        displayIndex: decodeToDisplay[i],
      };
    }

    return {
      codec,
      description: description.slice(),
      codedWidth,
      codedHeight,
      rotationDeg,
      samples,
      displayToDecode,
    };
  } catch {
    return null;
  }
}
