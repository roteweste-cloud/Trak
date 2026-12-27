// Liest die Testdateien aus mp4-write.ts wieder in einzelne komprimierte Bilder (nur für den Prüfstand).

const ascii = (b: Uint8Array, o: number): string => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);

export function readMp4Samples(file: Uint8Array): {
  avcC: Uint8Array;
  codec: string;
  samples: { data: Uint8Array; key: boolean }[];
} {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const found = new Map<string, [number, number]>();
  const inside = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
  const walk = (from: number, to: number): void => {
    for (let o = from; o + 8 <= to; ) {
      const size = v.getUint32(o);
      const type = ascii(file, o + 4);
      found.set(type, [o + 8, o + size]);
      if (inside.has(type)) walk(o + 8, o + size);
      if (size < 8) break;
      o += size;
    }
  };
  walk(0, file.length);
  const at = (type: string): [number, number] => {
    const b = found.get(type);
    if (!b) throw new Error(`Kasten ${type} fehlt`);
    return b;
  };
  const [stsd, stsdEnd] = at('stsd');
  let p = stsd;
  while (p < stsdEnd && ascii(file, p) !== 'avcC') p++;
  const avcC = file.slice(p + 4, p - 4 + v.getUint32(p - 4));
  const codec = `avc1.${[avcC[1]!, avcC[2]!, avcC[3]!].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  const [stsz] = at('stsz');
  const n = v.getUint32(stsz + 8);
  const [stss, stssEnd] = at('stss');
  const keys = new Set<number>();
  for (let q = stss + 8; q < stssEnd; q += 4) keys.add(v.getUint32(q) - 1);
  let o = v.getUint32(at('stco')[0] + 8);
  const samples = Array.from({ length: n }, (_, i) => {
    const size = v.getUint32(stsz + 12 + 4 * i);
    const data = file.subarray(o, o + size);
    o += size;
    return { data, key: keys.has(i) };
  });
  return { avcC, codec, samples };
}
