/** Baut kleine MP4-Dateien (nur Zeitleiste, keine echten Bilddaten) für Parser-Tests. */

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
  return box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts.flat().length ? parts : []);
}

export interface BuildOptions {
  timescale: number;
  /** Dauer jedes Bildes in Media-Einheiten, in Dekodierreihenfolge */
  durations: number[];
  /** Kompositionsversatz je Bild (B-Frames) */
  cto?: number[];
  edit?: { emptyMovieUnits?: number; mediaTime: number; segmentMovieUnits: number };
  movieTimescale?: number;
  fragmented?: boolean;
}

export function buildMp4(o: BuildOptions): Blob {
  const movieTs = o.movieTimescale ?? 1000;
  const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('mp41'));
  const hdlr = full('hdlr', 0, 0, u32(0), str('vide'), u32(0), u32(0), u32(0), [0]);
  const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(o.timescale), u32(0), [0x55, 0xc4, 0, 0]);
  const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(0), u32(0), u32(0), [0, 0, 0, 0],
    i32(0x10000), i32(0), i32(0), i32(0), i32(0x10000), i32(0), i32(0), i32(0), i32(0x40000000), u32(640 << 16), u32(360 << 16));
  const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(movieTs), u32(0), u32(0x10000), [1, 0], [0, 0], u32(0), u32(0), new Array(36).fill(0), new Array(24).fill(0), u32(2));

  let edts: number[] = [];
  if (o.edit) {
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

  let stbl: number[];
  let mvex: number[] = [];
  const out: number[] = [...ftyp];
  if (!o.fragmented) {
    // stts: ein Eintrag je Dauer-Lauf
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
    stbl = box('stbl', ...parts);
  } else {
    stbl = box('stbl', full('stts', 0, 0, u32(0)));
    mvex = box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0)));
  }
  const trak = box('trak', tkhd, edts, box('mdia', mdhd, hdlr, box('minf', stbl)));
  out.push(...box('moov', mvhd, trak, mvex));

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
