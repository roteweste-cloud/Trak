// Komprimiert gezeichnete Bilder im Browser echt als H.264 und verpackt sie als MP4.

import { writeMp4, type Mp4Options, type Sample } from './mp4-write.ts';

export interface EncodeOptions {
  width: number;
  height: number;
  /** Anzeigezeiten der Bilder in Dateizeit (s), aufsteigend; die letzte Dauer gleicht der vorletzten. */
  times: ArrayLike<number>;
  bitrate: number;
  timescale?: number;
  keyEvery?: number;
  container?: Pick<Mp4Options, 'fragmented' | 'moovLast'>;
  draw: (i: number, ctx: OffscreenCanvasRenderingContext2D) => void;
}

export async function encodeMp4(o: EncodeOptions): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(o.width, o.height);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const samples: Sample[] = [];
  const scale = o.timescale ?? 60000;
  const n = o.times.length;
  const tick = (i: number): number => Math.round(o.times[i]! * scale);
  let avcC: Uint8Array | null = null;
  let failed: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const i = samples.length;
      samples.push({
        data,
        key: chunk.type === 'key',
        duration: i + 1 < n ? tick(i + 1) - tick(i) : tick(n - 1) - tick(Math.max(0, n - 2)) || 1,
      });
      const d = meta?.decoderConfig?.description;
      if (d) avcC = new Uint8Array(d instanceof ArrayBuffer ? d.slice(0) : (d as ArrayBufferView).buffer.slice(0));
    },
    error: (e) => (failed = e),
  });
  encoder.configure({
    codec: o.width * o.height > 1300 * 740 ? 'avc1.4d0028' : 'avc1.4d001f',
    width: o.width,
    height: o.height,
    bitrate: o.bitrate,
    framerate: 30,
    latencyMode: 'realtime', // ohne B-Bilder, wie die Kamera
    avc: { format: 'avc' },
  });
  for (let i = 0; i < n; i++) {
    if (failed) throw failed;
    o.draw(i, ctx);
    const frame = new VideoFrame(canvas, { timestamp: i * 33333 });
    encoder.encode(frame, { keyFrame: i % (o.keyEvery ?? 30) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 1));
  }
  await encoder.flush();
  encoder.close();
  if (!avcC || samples.length !== n) throw new Error(`Encoder lieferte ${samples.length} von ${n} Bildern`);
  return writeMp4({ width: o.width, height: o.height, timescale: scale, avcC, samples, ...o.container });
}
