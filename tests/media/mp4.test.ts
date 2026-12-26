import { describe, expect, it } from 'vitest';
import { describeTimes, readMp4Timeline } from '../../src/media/mp4-inspect';
import { retimeHighFpsVideo } from '../../src/media/mp4-retime';

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0);
  return b;
}

function i32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, v | 0);
  return b;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function box(type: string, ...payloads: Uint8Array[]): Uint8Array {
  const body = concat(...payloads);
  const hdr = new Uint8Array(8);
  new DataView(hdr.buffer).setUint32(0, body.length + 8);
  for (let i = 0; i < 4; i++) hdr[4 + i] = type.charCodeAt(i);
  return concat(hdr, body);
}

function fullBox(type: string, version: number, flags: number, ...payloads: Uint8Array[]): Uint8Array {
  const vf = u32(((version & 0xff) << 24) | (flags & 0xffffff));
  return box(type, vf, ...payloads);
}

function buildStandardMp4(opts: {
  timescale: number;
  deltas: number[];
  ctos?: number[];
  edits?: { duration: number; mediaTime: number; rateFixed: number }[];
  withAudio?: boolean;
}): Blob {
  const totalDur = opts.deltas.reduce((a, b) => a + b, 0);
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(opts.timescale), u32(totalDur), new Uint8Array(80));
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(totalDur), new Uint8Array(60));
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(opts.timescale), u32(totalDur), u32(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), new TextEncoder().encode('vide'), new Uint8Array(12));

  const sttsParts: Uint8Array[] = [u32(opts.deltas.length)];
  for (const d of opts.deltas) sttsParts.push(u32(1), u32(d));
  const stts = fullBox('stts', 0, 0, ...sttsParts);

  const stblChildren: Uint8Array[] = [stts];
  if (opts.ctos) {
    const cttsParts: Uint8Array[] = [u32(opts.ctos.length)];
    for (const c of opts.ctos) cttsParts.push(u32(1), i32(c));
    stblChildren.push(fullBox('ctts', 1, 0, ...cttsParts));
  }

  const minf = box('minf', box('stbl', ...stblChildren));
  const mdia = box('mdia', mdhd, hdlr, minf);

  const trakChildren: Uint8Array[] = [tkhd, mdia];
  if (opts.edits) {
    const elstParts: Uint8Array[] = [u32(opts.edits.length)];
    for (const e of opts.edits) {
      elstParts.push(u32(e.duration), i32(e.mediaTime), u32(e.rateFixed));
    }
    trakChildren.push(box('edts', fullBox('elst', 0, 0, ...elstParts)));
  }

  const moovChildren: Uint8Array[] = [mvhd, box('trak', ...trakChildren)];
  if (opts.withAudio) {
    const aTkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(2), u32(0), u32(totalDur), new Uint8Array(60));
    const aMdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(48000), u32(48000), u32(0));
    const aHdlr = fullBox('hdlr', 0, 0, u32(0), new TextEncoder().encode('soun'), new Uint8Array(12));
    moovChildren.push(box('trak', aTkhd, box('mdia', aMdhd, aHdlr)));
  }

  const ftyp = box('ftyp', new TextEncoder().encode('isom'), u32(0));
  const moov = box('moov', ...moovChildren);
  const mdat = box('mdat', new Uint8Array(64));
  return new Blob([concat(ftyp, moov, mdat) as BlobPart], { type: 'video/mp4' });
}

function buildFragmentedMp4(opts: { timescale: number; fps: number; fragments: number; framesPerFrag: number }): Blob {
  const delta = Math.round(opts.timescale / opts.fps);
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(opts.timescale), u32(0), new Uint8Array(80));
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(0), new Uint8Array(60));
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(opts.timescale), u32(0), u32(0));
  const hdlr = fullBox('hdlr', 0, 0, u32(0), new TextEncoder().encode('vide'), new Uint8Array(12));
  const trex = fullBox('trex', 0, 0, u32(1), u32(1), u32(delta), u32(0), u32(0));
  const mehd = fullBox('mehd', 0, 0, u32(opts.fragments * opts.framesPerFrag * delta));
  const moov = box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr)), box('mvex', mehd, trex));

  const parts: Uint8Array[] = [box('ftyp', new TextEncoder().encode('isom'), u32(0)), moov];
  let base = 0;
  for (let f = 0; f < opts.fragments; f++) {
    const tfhd = fullBox('tfhd', 0, 0x000008, u32(1), u32(delta));
    const tfdt = fullBox('tfdt', 0, 0, u32(base));
    const trunParts: Uint8Array[] = [u32(opts.framesPerFrag)];
    for (let i = 0; i < opts.framesPerFrag; i++) trunParts.push(u32(delta));
    const trun = fullBox('trun', 0, 0x000100, ...trunParts);
    parts.push(box('moof', box('traf', tfhd, tfdt, trun)), box('mdat', new Uint8Array(32)));
    base += opts.framesPerFrag * delta;
  }
  return new Blob([concat(...parts) as BlobPart], { type: 'video/mp4' });
}

describe('MP4/fMP4-Parser & Universeller Zero-Copy-Retimer', () => {
  it('liest klassisches 120-B/s-MP4 mit B-Frames und QuickTime-Zeitlupenrampe korrekt', async () => {
    const deltas = Array.from({ length: 60 }, () => 5); // timescale 600 -> 120 fps
    const ctos = deltas.map((_, i) => (i % 3 === 1 ? 10 : -5));
    const blob = buildStandardMp4({
      timescale: 600,
      deltas,
      ctos,
      edits: [
        { duration: 60, mediaTime: 0, rateFixed: 0x00010000 },
        { duration: 720, mediaTime: 60, rateFixed: 0x00004000 }, // 0.25x Zeitlupe
      ],
      withAudio: true,
    });

    const tl = await readMp4Timeline(blob);
    expect(tl).not.toBeNull();
    expect(tl!.fragmented).toBe(false);
    expect(tl!.hadElstRamp).toBe(true);
    expect(tl!.times.length).toBe(60);
    expect(describeTimes(tl!.times).fps).toBeCloseTo(120, 0);

    // Zero-Copy-Retimer streckt 120 B/s auf ~30 B/s ohne Größenänderung der Datei!
    const retimed = await retimeHighFpsVideo(blob, tl!, 30);
    expect(retimed).not.toBeNull();
    expect(retimed!.blob.size).toBe(blob.size);
    expect(retimed!.factor).toBeCloseTo(4, 2);

    const tl2 = await readMp4Timeline(retimed!.blob);
    expect(tl2).not.toBeNull();
    expect(describeTimes(tl2!.times).fps).toBeCloseTo(30, 0);
  });

  it('liest fragmentiertes 60-B/s-MP4 (Safari MediaRecorder) und streckt es zero-copy auf 30 B/s', async () => {
    const blob = buildFragmentedMp4({ timescale: 60000, fps: 60, fragments: 4, framesPerFrag: 15 });
    const tl = await readMp4Timeline(blob);
    expect(tl).not.toBeNull();
    expect(tl!.fragmented).toBe(true);
    expect(tl!.times.length).toBe(60);
    expect(describeTimes(tl!.times).fps).toBeCloseTo(60, 0);

    const retimed = await retimeHighFpsVideo(blob, tl!, 28);
    expect(retimed).not.toBeNull();
    expect(retimed!.blob.size).toBe(blob.size);
    expect(retimed!.factor).toBeCloseTo(2, 2);

    const tl2 = await readMp4Timeline(retimed!.blob);
    expect(tl2).not.toBeNull();
    expect(tl2!.times.length).toBe(60);
    expect(describeTimes(tl2!.times).fps).toBeCloseTo(30, 0);
  });

  it('erkennt variable Bildraten (VFR) sauber', async () => {
    const deltas = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 18 : 26));
    const blob = buildStandardMp4({ timescale: 600, deltas });
    const tl = await readMp4Timeline(blob);
    expect(tl).not.toBeNull();
    expect(describeTimes(tl!.times).variable).toBe(true);
  });
});
