// Seite des Prüfstands: zeichnet eine Szene, komprimiert sie echt als H.264, liest sie wieder ein und liefert
// die Bilder so, wie Trak sie im Betrieb bekommt.

import { frameFromRgba } from '../../src/vision/frame.ts';
import { SceneCamera } from '../scenes/draw.ts';
import { encodeMp4 } from '../scenes/encode.ts';
import { buildScene, type Experiment, type Trouble, benchScenes, pairScenes, H, W, type Scene } from '../scenes/scenes.ts';

const all = (seed: number): Scene[] => [...benchScenes(seed), ...pairScenes(seed)];
const find = (id: string): Scene => {
  const [experiment, trouble, fps, seed] = id.split('-');
  // Auch Szenen, die nicht zum Prüfstand gehören, z. B. „rampe-normal-30-1“
  return all(Number(seed)).find((x) => x.id === id) ?? buildScene(experiment as Experiment, trouble as Trouble, Number(fps), Number(seed));
};
const timesOf = (s: Scene): Float64Array =>
  Float64Array.from({ length: Math.floor(s.duration * s.fps) }, (_, i) => i / s.fps);

/** `rest`: so viele Sekunden Ruhe davor und danach */
async function film(s: Scene, rate?: number, rest: readonly [number, number] = [0, 0]): Promise<{ file: Uint8Array; times: Float64Array; cam: SceneCamera }> {
  const cam = new SceneCamera(s);
  const total = s.duration + rest[0] + rest[1];
  const times = rest[0] + rest[1] ? Float64Array.from({ length: Math.floor(total * s.fps) }, (_, i) => i / s.fps) : timesOf(s);
  const at = (t: number): number => Math.min(s.duration - 1e-6, Math.max(0, t - rest[0]));
  // Datenrate wie auf dem iPad: rund 14 Mbit/s bei 30, rund 24 Mbit/s bei 120 Bildern/s
  const bitrate = rate ?? (s.fps > 100 ? 6e6 : 14e6);
  const file = await encodeMp4({ width: W, height: H, times, bitrate, draw: (i, c) => cam.draw(c, at(times[i]!)) });
  return { file, times, cam };
}

function base64(b: Uint8Array): string {
  let text = '';
  for (let i = 0; i < b.length; i += 32768) text += String.fromCharCode(...b.subarray(i, i + 32768));
  return btoa(text);
}

const api = {
  ids: (seed: number): string[] => all(seed).map((s) => s.id),

  /** Fertiges MP4 einer Szene als Base64, dazu was eine perfekte Messung ergäbe */
  async mp4(id: string, rate?: number, rest: readonly [number, number] = [0, 0]): Promise<{ data: string; poster: string; scene: Omit<Scene, 'actors'> & { places: [number, number][] } }> {
    const s = find(id);
    const { file } = await film(s, rate, rest);
    const { actors, ...scene } = s;
    const cam = new SceneCamera(s);
    // Orte aller Objekte zu Beginn
    const places = actors.map((_, a): [number, number] => {
      const p = cam.truth(a, 0);
      return [p.x, p.y];
    });
    // Vorschaubild: mitten in der Bewegung
    const one = new OffscreenCanvas(W, H);
    cam.draw(one.getContext('2d', { alpha: false })!, s.start + 0.45 * (s.stop - s.start));
    const small = new OffscreenCanvas(480, 270);
    const c = small.getContext('2d')!;
    c.imageSmoothingQuality = 'high';
    c.drawImage(one, 0, 0, 480, 270);
    const poster = new Uint8Array(await (await small.convertToBlob({ type: 'image/jpeg', quality: 0.82 })).arrayBuffer());
    return { data: base64(file), poster: base64(poster), scene: { ...scene, places } };
  },

  about: (id: string): { ppm: number; duration: number } => ({ ppm: find(id).ppm, duration: find(id).duration }),

  /** Einzelbilder als JPEG (Base64) für die simulierte Kamera */
  async jpegs(id: string, times: number[]): Promise<string[]> {
    const cam = new SceneCamera(find(id));
    const one = new OffscreenCanvas(W, H);
    const c = one.getContext('2d', { alpha: false })!;
    const out: string[] = [];
    for (const t of times) {
      cam.draw(c, t);
      const b = new Uint8Array(await (await one.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
      let text = '';
      for (let k = 0; k < b.length; k += 32768) text += String.fromCharCode(...b.subarray(k, k + 32768));
      out.push(btoa(text));
    }
    return out;
  },

  /** Übersicht: fünf Zeitpunkte einer Szene nebeneinander */
  sheet(ids: string[], w: number): string {
    const h = Math.round((w * H) / W);
    const out = document.createElement('canvas');
    out.width = 5 * w;
    out.height = ids.length * h;
    const c = out.getContext('2d')!;
    const one = new OffscreenCanvas(W, H);
    const q = one.getContext('2d', { alpha: false })!;
    ids.forEach((id, row) => {
      const s = find(id);
      const cam = new SceneCamera(s);
      for (let k = 0; k < 5; k++) {
        cam.draw(q, ((k + 0.4) / 5) * s.duration);
        c.drawImage(one, k * w, row * h, w, h);
      }
      c.fillStyle = '#000';
      c.fillRect(0, row * h, 210, 16);
      c.fillStyle = '#fff';
      c.font = '12px sans-serif';
      c.fillText(id, 4, row * h + 12);
    });
    return out.toDataURL('image/jpeg', 0.85);
  },

  /**
   * Liefert alle Bilder einer Szene als Helligkeit (w×h) und Farbe (w/2×h/2), dazu die Wahrheit.
   * Die Bilder kommen aus dem komprimierten Video, nicht aus der Zeichnung.
   */
  async clip(id: string, w: number): Promise<{ meta: string; bytes: number }> {
    const s = find(id);
    const h = Math.round((w * H) / W / 2) * 2;
    const { file, times, cam } = await film(s);
    const v = document.createElement('video');
    v.muted = true;
    const chunks: Uint8Array[] = [];
    const shrink = new OffscreenCanvas(w, h);
    const c = shrink.getContext('2d', { alpha: false, willReadFrequently: true })!;
    c.imageSmoothingQuality = 'medium';
    let k = 0;
    await decode(file, (frame) => {
      c.drawImage(frame, 0, 0, w, h);
      const f = frameFromRgba(c.getImageData(0, 0, w, h).data, w, h, k, times[k]!);
      chunks.push(f.y, f.cb, f.cr);
      k++;
    });
    if (k !== times.length) throw new Error(`${id}: ${k} von ${times.length} Bildern`);
    const body = new Blob(chunks as BlobPart[]);
    const res = await fetch(`/__clip/${id}-${w}`, { method: 'POST', body });
    if (!res.ok) throw new Error('Speichern fehlgeschlagen');
    const shakes = Array.from(times, (t) => cam.shake(t));
    const truth = s.actors.map((_, a) => Array.from(times, (t) => {
      const p = cam.truth(a, t);
      return [p.x, p.y];
    }));
    const { actors, ...rest } = s;
    const meta = {
      ...rest,
      w,
      h,
      frames: k,
      times: Array.from(times),
      truth,
      shakes,
      actors: actors.map(({ shape, r, h: ah, color }) => ({ shape, r, h: ah, color })),
      video: file.length,
    };
    return { meta: JSON.stringify({ ...meta, measures: s.truth }), bytes: body.size };
  },
};

/** MP4 aus encodeMp4 wieder in Bilder zerlegen (eigene Dateien: ein mdat, feste Reihenfolge) */
async function decode(file: Uint8Array, onFrame: (f: VideoFrame) => void): Promise<void> {
  const { readMp4Samples } = await import('../scenes/mp4-samples.ts');
  const { avcC, samples, codec } = readMp4Samples(file);
  let failed: unknown = null;
  const queue: VideoFrame[] = [];
  const d = new VideoDecoder({
    output: (f) => queue.push(f),
    error: (e) => (failed = e),
  });
  d.configure({ codec, description: avcC, codedWidth: W, codedHeight: H, optimizeForLatency: true });
  const drain = (): void => {
    for (const f of queue.splice(0)) {
      onFrame(f);
      f.close();
    }
  };
  for (const [i, s] of samples.entries()) {
    if (failed) throw failed;
    d.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: i * 33333, data: s.data }));
    while (d.decodeQueueSize > 4) {
      await new Promise((r) => setTimeout(r, 0));
      drain();
    }
    drain();
  }
  await d.flush();
  drain();
  d.close();
  if (failed) throw failed;
}

export type ClipLab = typeof api;
(window as unknown as { lab: ClipLab }).lab = api;
