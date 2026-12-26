/** Baut kleine MP4/MOV-Dateien (Zeitleiste, optional Samples/mdat/QuickTime-Metadaten) für Parser-Tests. */

function u16(v: number): number[] {
  return [(v >>> 8) & 255, v & 255];
}
function u32(v: number): number[] {
  return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
}
function i32(v: number): number[] {
  return u32(v >>> 0);
}
function str(s: string): number[] {
  return [...s].map((c) => c.charCodeAt(0));
}
function box(type: string, ...parts: number[][]): number[] {
  const body = parts.flat();
  return [...u32(8 + body.length), ...str(type), ...body];
}
function full(type: string, version: number, flags: number, ...parts: number[][]): number[] {
  return box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...(parts.flat().length ? parts : []));
}

export interface EditSpec {
  duration: number;
  mediaTime: number;
  /** Fixkomma-Faktor, Standard 1.0 (0.25 = 4× Zeitlupe). */
  mediaRate?: number;
}

export interface BuildOptions {
  timescale: number;
  /** Dauer jedes Bildes in Media-Einheiten, in Dekodierreihenfolge */
  durations: number[];
  /** Kompositionsversatz je Bild (B-Frames) */
  cto?: number[];
  edit?: { emptyMovieUnits?: number; mediaTime: number; segmentMovieUnits: number };
  /** Mehrteilige Edit-Liste inkl. mediaRate (überschreibt `edit`). */
  edits?: EditSpec[];
  movieTimescale?: number;
  fragmented?: boolean;
  /** Optional: QuickTime-Metadaten (moov/meta/keys+ilst). */
  qtMeta?: { captureFps?: number; fullFrameRateIntent?: number; make?: string; model?: string; isoMeta?: boolean };
  /** Optional: zusätzlichen Audio-Track (soun) einfügen. */
  withAudio?: boolean;
  /** Optional: vollständige Sample-Tabelle (stsd/avc1/avcC, stss, stsz, stsc, stco) + mdat. */
  withSamples?: {
    width?: number;
    height?: number;
    keyFrames?: number[]; // 0-basierte Indizes
    sampleSize?: number;
    rotationDeg?: 0 | 90 | 180 | 270;
  };
}

function fixed1616(rate: number): number[] {
  const intPart = Math.floor(rate);
  const fracPart = Math.round((rate - intPart) * 65536) & 0xffff;
  return [...u16(intPart & 0xffff), ...u16(fracPart)];
}

function rotationMatrix(deg: 0 | 90 | 180 | 270): number[] {
  let a = 1, b = 0, c = 0, d = 1;
  if (deg === 90) { a = 0; b = 1; c = -1; d = 0; }
  else if (deg === 180) { a = -1; b = 0; c = 0; d = -1; }
  else if (deg === 270) { a = 0; b = -1; c = 1; d = 0; }
  return [
    ...i32(a * 0x10000), ...i32(b * 0x10000), ...i32(0),
    ...i32(c * 0x10000), ...i32(d * 0x10000), ...i32(0),
    ...i32(0), ...i32(0), ...i32(0x40000000),
  ];
}

function buildQtMeta(m: NonNullable<BuildOptions['qtMeta']>): number[] {
  const pairs: [string, number, number[]][] = [];
  if (m.captureFps !== undefined) {
    const f = new ArrayBuffer(4);
    new DataView(f).setFloat32(0, m.captureFps);
    pairs.push(['com.apple.quicktime.video-framerate', 23, Array.from(new Uint8Array(f))]);
  }
  if (m.fullFrameRateIntent !== undefined) {
    pairs.push(['com.apple.quicktime.full-frame-rate-playback-intent', 21, u32(m.fullFrameRateIntent)]);
  }
  if (m.make) pairs.push(['com.apple.quicktime.make', 1, str(m.make)]);
  if (m.model) pairs.push(['com.apple.quicktime.model', 1, str(m.model)]);

  const keysBody = pairs.flatMap(([k]) => [...u32(8 + k.length), ...str('mdta'), ...str(k)]);
  const keys = full('keys', 0, 0, u32(pairs.length), keysBody);
  const ilstBody = pairs.flatMap(([, typeInd, val], i) => {
    const data = box('data', u32(typeInd), u32(0), val);
    return [...u32(8 + data.length), ...u32(i + 1), ...data];
  });
  const ilst = box('ilst', ilstBody);
  const hdlr = full('hdlr', 0, 0, u32(0), str('mdta'), u32(0), u32(0), u32(0), [0]);
  return m.isoMeta ? full('meta', 0, 0, hdlr, keys, ilst) : box('meta', hdlr, keys, ilst);
}

export function buildMp4(o: BuildOptions): Blob {
  const movieTs = o.movieTimescale ?? 1000;
  const totalMediaDur = o.durations.reduce((a, b) => a + b, 0);
  const totalMovieDur = Math.round((totalMediaDur / o.timescale) * movieTs);
  const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('mp41'));
  const hdlr = full('hdlr', 0, 0, u32(0), str('vide'), u32(0), u32(0), u32(0), [0]);
  const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(o.timescale), u32(totalMediaDur), [0x55, 0xc4, 0, 0]);
  const w = o.withSamples?.width ?? 640;
  const h = o.withSamples?.height ?? 360;
  const tkhd = full(
    'tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(totalMovieDur), u32(0), u32(0), u32(0), [0, 0, 0, 0],
    rotationMatrix(o.withSamples?.rotationDeg ?? 0), u32(w << 16), u32(h << 16),
  );
  const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(movieTs), u32(totalMovieDur), u32(0x10000), [1, 0], [0, 0], u32(0), u32(0), new Array(36).fill(0), new Array(24).fill(0), u32(3));

  let edts: number[] = [];
  if (o.edits && o.edits.length > 0) {
    const entries = o.edits.flatMap((e) => [...u32(e.duration), ...i32(e.mediaTime), ...fixed1616(e.mediaRate ?? 1)]);
    edts = box('edts', full('elst', 0, 0, u32(o.edits.length), entries));
  } else if (o.edit) {
    const entries: number[] = [];
    let n = 0;
    if (o.edit.emptyMovieUnits) {
      entries.push(...u32(o.edit.emptyMovieUnits), ...i32(-1), ...u32(0x10000));
      n++;
    }
    entries.push(...u32(o.edit.segmentMovieUnits), ...i32(o.edit.mediaTime), ...u32(0x10000));
    n++;
    edts = box('edts', full('elst', 0, 0, u32(n), entries));
  }

  // Bei withSamples legen wir mdat vor moov, damit stco-Offsets direkt bekannt sind
  const sampleSize = o.withSamples?.sampleSize ?? 16;
  const mdatPayload = o.withSamples ? new Array(o.durations.length * sampleSize).fill(0x42) : [];
  const mdat = o.withSamples ? box('mdat', mdatPayload) : [];
  const mdatDataOffset = ftyp.length + 8;

  let stbl: number[];
  let mvex: number[] = [];
  const out: number[] = [...ftyp, ...mdat];
  if (!o.fragmented) {
    const runs: [number, number][] = [];
    for (const d of o.durations) {
      const last = runs[runs.length - 1];
      if (last && last[1] === d) last[0]++;
      else runs.push([1, d]);
    }
    const stts = full('stts', 0, 0, u32(runs.length), runs.flatMap(([c, d]) => [...u32(c), ...u32(d)]));
    const parts = [stts];
    if (o.cto) {
      const cruns: [number, number][] = [];
      for (const c of o.cto) {
        const last = cruns[cruns.length - 1];
        if (last && last[1] === c) last[0]++;
        else cruns.push([1, c]);
      }
      parts.push(full('ctts', 1, 0, u32(cruns.length), cruns.flatMap(([c, d]) => [...u32(c), ...i32(d)])));
    }
    if (o.withSamples) {
      // Minimale avcC (High Profile 0x64, compat 0x00, level 0x28 = 4.0)
      const avcC = box('avcC', [1, 0x64, 0x00, 0x28, 0xff, 0xe1, 0, 2, 0x67, 0x64, 1, 0, 2, 0x68, 0xee]);
      const avc1Body = [
        ...new Array(6).fill(0), ...u16(1), // reserved + data_ref_index
        ...new Array(16).fill(0),           // pre_defined + reserved
        ...u16(w), ...u16(h),               // width, height
        ...u32(0x00480000), ...u32(0x00480000), ...u32(0), ...u16(1),
        ...new Array(32).fill(0),           // compressorname
        ...u16(0x0018), ...u16(0xffff),
        ...avcC,
      ];
      const stsd = full('stsd', 0, 0, u32(1), box('avc1', avc1Body));
      const stsz = full('stsz', 0, 0, u32(sampleSize), u32(o.durations.length));
      const stsc = full('stsc', 0, 0, u32(1), u32(1), u32(o.durations.length), u32(1));
      const stco = full('stco', 0, 0, u32(1), u32(mdatDataOffset));
      parts.unshift(stsd);
      parts.push(stsz, stsc, stco);
      if (o.withSamples.keyFrames) {
        const kf = o.withSamples.keyFrames;
        parts.push(full('stss', 0, 0, u32(kf.length), kf.flatMap((i) => u32(i + 1))));
      }
    }
    stbl = box('stbl', ...parts);
  } else {
    stbl = box('stbl', full('stts', 0, 0, u32(0)));
    mvex = box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0)));
  }

  const trak = box('trak', tkhd, edts, box('mdia', mdhd, hdlr, box('minf', stbl)));
  const audioTrak = o.withAudio
    ? box(
        'trak',
        full('tkhd', 0, 3, u32(0), u32(0), u32(2), u32(0), u32(totalMovieDur), u32(0), u32(0), [0, 0, 0, 0], rotationMatrix(0), u32(0), u32(0)),
        box('mdia', full('mdhd', 0, 0, u32(0), u32(0), u32(44100), u32(44100), [0x55, 0xc4, 0, 0]), full('hdlr', 0, 0, u32(0), str('soun'), u32(0), u32(0), u32(0), [0])),
      )
    : [];
  const meta = o.qtMeta ? buildQtMeta(o.qtMeta) : [];
  out.push(...box('moov', mvhd, trak, audioTrak, meta, mvex));

  if (o.fragmented) {
    let t = 0;
    const per = 4;
    for (let i = 0; i < o.durations.length; i += per) {
      const slice = o.durations.slice(i, i + per);
      const tfhd = full('tfhd', 0, 0x20000, u32(1));
      const tfdt = full('tfdt', 1, 0, u32(0), u32(t));
      const trun = full('trun', 0, 0x100 | 0x800, u32(slice.length), slice.flatMap((d, k) => [...u32(d), ...i32(o.cto ? o.cto[i + k] : 0)]));
      out.push(...box('moof', full('mfhd', 0, 0, u32(i / per + 1)), box('traf', tfhd, tfdt, trun)));
      out.push(...box('mdat', [0, 0, 0, 0]));
      t += slice.reduce((a, b) => a + b, 0);
    }
  }
  return new Blob([new Uint8Array(out)]);
}
