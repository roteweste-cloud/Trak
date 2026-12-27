// Schreibt kleine MP4-Dateien für Tests: fertige H.264-Bilder mit frei gewählten Zeiten.

export interface Sample {
  data: Uint8Array;
  key: boolean;
  /** Dauer in Zeiteinheiten der Spur */
  duration: number;
}

export interface Mp4Options {
  width: number;
  height: number;
  timescale: number;
  /** avcC-Kasten aus dem Encoder */
  avcC: Uint8Array;
  samples: Sample[];
  /** wie eine Browser-Aufnahme in Fragmenten statt mit fertigem Verzeichnis */
  fragmented?: boolean;
  /** Verzeichnis (moov) hinter den Bilddaten, wie bei iPhone und iPad */
  moovLast?: boolean;
}

const enc = new TextEncoder();
const join = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const u8 = (...v: number[]): Uint8Array => Uint8Array.from(v);
const u16 = (...v: number[]): Uint8Array => join(v.map((x) => u8((x >> 8) & 255, x & 255)));
const u32 = (...v: number[]): Uint8Array =>
  join(v.map((x) => u8((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255)));
const box = (type: string, ...parts: Uint8Array[]): Uint8Array => {
  const body = join(parts);
  return join([u32(body.length + 8), enc.encode(type), body]);
};
const full = (type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array =>
  box(type, u32((version << 24) | flags), ...parts);
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

export function writeMp4(o: Mp4Options): Uint8Array {
  const movieScale = 1000;
  const total = o.samples.reduce((s, x) => s + x.duration, 0);
  const movieDur = Math.round((total / o.timescale) * movieScale);
  const stsd = full(
    'stsd',
    0,
    0,
    u32(1),
    box(
      'avc1',
      u8(0, 0, 0, 0, 0, 0),
      u16(1, 0, 0),
      u32(0, 0, 0),
      u16(o.width, o.height),
      u32(0x480000, 0x480000, 0),
      u16(1),
      new Uint8Array(32),
      u16(24, 0xffff),
      box('avcC', o.avcC),
    ),
  );
  const head = (stbl: Uint8Array, extra: Uint8Array[], dur: number, mediaDur: number): Uint8Array =>
    box(
      'moov',
      full('mvhd', 0, 0, u32(0, 0, movieScale, dur, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, new Uint8Array(24), u32(2)),
      box(
        'trak',
        full('tkhd', 0, 3, u32(0, 0, 1, 0, dur, 0, 0), u16(0, 0, 0, 0), MATRIX, u32(o.width << 16, o.height << 16)),
        box(
          'mdia',
          full('mdhd', 0, 0, u32(0, 0, o.timescale, mediaDur), u16(0x55c4, 0)),
          full('hdlr', 0, 0, u32(0), enc.encode('vide'), u32(0, 0, 0), enc.encode('Trak\0')),
          box(
            'minf',
            full('vmhd', 0, 1, u16(0, 0, 0, 0)),
            box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
            stbl,
          ),
        ),
      ),
      ...extra,
    );
  const data = join(o.samples.map((s) => s.data));

  if (o.fragmented) {
    const empty = box('stbl', stsd, full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0, 0)), full('stco', 0, 0, u32(0)));
    const moov = head(empty, [box('mvex', full('trex', 0, 0, u32(1, 1, 0, 0, 0)))], 0, 0);
    const out = [box('ftyp', enc.encode('iso5'), u32(512), enc.encode('iso5iso6mp41')), moov];
    let time = 0;
    let seq = 1;
    for (let i = 0; i < o.samples.length; ) {
      let j = i + 1;
      while (j < o.samples.length && !o.samples[j]!.key) j++;
      const part = o.samples.slice(i, j);
      const build = (offset: number): Uint8Array =>
        box(
          'moof',
          full('mfhd', 0, 0, u32(seq)),
          box(
            'traf',
            full('tfhd', 0, 0x20000, u32(1)),
            full('tfdt', 0, 0, u32(time)),
            full(
              'trun',
              0,
              0x701,
              u32(part.length, offset),
              ...part.map((s) => u32(s.duration, s.data.length, s.key ? 0x2000000 : 0x1010000)),
            ),
          ),
        );
      const size = build(0).length;
      out.push(build(size + 8), box('mdat', join(part.map((s) => s.data))));
      time += part.reduce((s, x) => s + x.duration, 0);
      seq++;
      i = j;
    }
    return join(out);
  }

  // Zeitliste zusammenfassen
  const stts: number[] = [];
  for (const s of o.samples) {
    if (stts.length && stts[stts.length - 1] === s.duration) stts[stts.length - 2]!++;
    else stts.push(1, s.duration);
  }
  const keys = o.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const table = (offset: number): Uint8Array =>
    box(
      'stbl',
      stsd,
      full('stts', 0, 0, u32(stts.length / 2, ...stts)),
      full('stss', 0, 0, u32(keys.length, ...keys)),
      full('stsc', 0, 0, u32(1, 1, o.samples.length, 1)),
      full('stsz', 0, 0, u32(0, o.samples.length, ...o.samples.map((s) => s.data.length))),
      full('stco', 0, 0, u32(1, offset)),
    );
  const ftyp = box('ftyp', enc.encode('isom'), u32(512), enc.encode('isomiso2avc1mp41'));
  const mdat = box('mdat', data);
  if (o.moovLast) return join([ftyp, mdat, head(table(ftyp.length + 8), [], movieDur, total)]);
  const size = head(table(0), [], movieDur, total).length;
  return join([ftyp, head(table(ftyp.length + size + 8), [], movieDur, total), mdat]);
}
