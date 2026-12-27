// Liest Bildzeiten aus WebM-Dateien (Aufnahmen aus Browsern ohne MP4).

import { fpsOf, type VideoTimeline } from './timeline.ts';

interface El {
  id: number;
  start: number;
  body: number;
  end: number;
}

const ID = {
  ebml: 0x1a45dfa3,
  segment: 0x18538067,
  info: 0x1549a966,
  scale: 0x2ad7b1,
  tracks: 0x1654ae6b,
  entry: 0xae,
  number: 0xd7,
  kind: 0x83,
  codec: 0x86,
  video: 0xe0,
  width: 0xb0,
  height: 0xba,
  cluster: 0x1f43b675,
  time: 0xe7,
  simple: 0xa3,
  group: 0xa0,
  block: 0xa1,
} as const;

/** Element an Stelle o; offene Längen (Live-Aufnahme) reichen bis `limit`. */
function element(b: Uint8Array, o: number, limit: number): El | null {
  const first = b[o];
  if (first === undefined || first === 0) return null;
  const idLen = Math.clz32(first) - 23;
  if (idLen > 4 || o + idLen >= limit) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + b[o + i]!;
  let p = o + idLen;
  const lead = b[p]!;
  if (lead === 0) return null;
  const len = Math.clz32(lead) - 23;
  if (p + len > limit) return null;
  let size = lead & (0xff >> len);
  let open = size === 0xff >> len;
  for (let i = 1; i < len; i++) {
    size = size * 256 + b[p + i]!;
    open = open && b[p + i] === 0xff;
  }
  p += len;
  return { id, start: o, body: p, end: open ? limit : Math.min(p + size, limit) };
}

function children(b: Uint8Array, parent: El): El[] {
  const out: El[] = [];
  let o = parent.body;
  while (o < parent.end) {
    const e = element(b, o, parent.end);
    if (!e) break;
    out.push(e);
    o = e.end;
  }
  return out;
}

function uint(b: Uint8Array, e: El): number {
  let v = 0;
  for (let i = e.body; i < e.end; i++) v = v * 256 + b[i]!;
  return v;
}

export async function readWebm(file: Blob): Promise<VideoTimeline | null> {
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (magic[0] !== 0x1a || magic[1] !== 0x45 || magic[2] !== 0xdf || magic[3] !== 0xa3) return null;
  if (file.size > 400e6) return null;
  const b = new Uint8Array(await file.arrayBuffer());
  const head = element(b, 0, b.length);
  const segment = head && element(b, head.end, b.length);
  if (!segment || segment.id !== ID.segment) return null;

  let scale = 1e6;
  let scaleAt = { offset: 0, size: 0 };
  let track = 0;
  let width = 0;
  let height = 0;
  let codec = '';
  const times: number[] = [];

  const readBlock = (o: number, end: number, clusterTime: number): void => {
    const first = b[o]!;
    const len = first ? Math.clz32(first) - 23 : 9;
    if (o + len + 3 > end) return;
    let num = first & (0xff >> len);
    for (let i = 1; i < len; i++) num = num * 256 + b[o + i]!;
    if (track && num !== track) return;
    const rel = ((b[o + len]! << 8) | b[o + len + 1]!) << 16 >> 16;
    times.push(((clusterTime + rel) * scale) / 1e9);
  };

  let o = segment.body;
  while (o < segment.end) {
    const e = element(b, o, segment.end);
    if (!e) break;
    if (e.id === ID.info) {
      const s = children(b, e).find((c) => c.id === ID.scale);
      if (s) {
        scale = uint(b, s);
        scaleAt = { offset: s.body, size: s.end - s.body };
      }
    } else if (e.id === ID.tracks) {
      for (const entry of children(b, e)) {
        if (entry.id !== ID.entry || track) continue;
        const parts = children(b, entry);
        const kind = parts.find((c) => c.id === ID.kind);
        if (!kind || uint(b, kind) !== 1) continue;
        track = uint(b, parts.find((c) => c.id === ID.number)!);
        const cod = parts.find((c) => c.id === ID.codec);
        if (cod) codec = String.fromCharCode(...b.subarray(cod.body, cod.end));
        const video = parts.find((c) => c.id === ID.video);
        for (const c of video ? children(b, video) : []) {
          if (c.id === ID.width) width = uint(b, c);
          if (c.id === ID.height) height = uint(b, c);
        }
      }
    } else if (e.id === ID.cluster) {
      // Cluster offener Länge enden am nächsten Cluster, deshalb Kind für Kind lesen.
      let time = 0;
      let p = e.body;
      let next = e.end;
      while (p < e.end) {
        const c = element(b, p, e.end);
        if (!c) break;
        if (c.id === ID.cluster || c.id === ID.info || c.id === ID.tracks || c.id === 0x1c53bb6b) {
          next = p;
          break;
        }
        if (c.id === ID.time) time = uint(b, c);
        else if (c.id === ID.simple) readBlock(c.body, c.end, time);
        else if (c.id === ID.group) {
          const block = children(b, c).find((k) => k.id === ID.block);
          if (block) readBlock(block.body, block.end, time);
        }
        p = c.end;
      }
      o = next;
      continue;
    }
    o = e.end;
  }
  if (times.length === 0) return null;
  times.sort((x, y) => x - y);
  const fps = fpsOf(times);
  return {
    container: 'webm',
    times: Float64Array.from(times),
    end: times[times.length - 1]! + (fps ? 1 / fps : 1 / 30),
    width,
    height,
    codec,
    fps,
    fragmented: true,
    head: scaleAt,
  };
}
