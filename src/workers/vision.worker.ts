// Rechenprozess: hält die Bilder einer Messung und sucht darin die Bahnen.

import { CameraMotion } from '../vision/camera-motion.ts';
import type { Track } from '../vision/follow.ts';
import { frameFromRgba, type Frame } from '../vision/frame.ts';
import { VisionSession } from '../vision/session.ts';
import type { Answers, Ask, Decision, PlainTrack, Reply, Request } from './protocol.ts';

let session = new VisionSession();
/** Bilder, vor denen noch eines fehlt (Platz in der Messung → Bild) */
let early = new Map<number, Frame>();
let next = 0;

/** Die Bilder kommen fast immer der Reihe nach; Nachzügler werden hier einsortiert. */
function take(place: number, f: Frame): void {
  early.set(place, f);
  for (let g = early.get(next); g; g = early.get(next)) {
    session.add(g);
    early.delete(next++);
  }
}

/** Mehr Bilder kommen nicht: Lücken übergehen */
function closeUp(): void {
  for (const [place, f] of [...early].sort((a, b) => a[0] - b[0])) {
    session.add(f);
    next = place + 1;
  }
  early.clear();
}

function plain(t: Track): PlainTrack {
  const n = t.points.length;
  const out: PlainTrack = { x: new Float32Array(n).fill(NaN), y: new Float32Array(n).fill(NaN), q: new Float32Array(n), rx: t.rx, ry: t.ry };
  t.points.forEach((p, i) => {
    if (!p) return;
    out.x[i] = p.x;
    out.y[i] = p.y;
    out.q[i] = p.q;
  });
  return out;
}

/** Nur Ort und Größe zählen, wenn eine Bahn als „gehört schon jemandem“ mitgegeben wird. */
const busy = (t: PlainTrack): Track =>
  ({
    points: Array.from(t.x, (x, i) => (Number.isNaN(x) ? null : { i, x, y: t.y[i]!, q: t.q[i]! })),
    rx: t.rx,
    ry: t.ry,
  }) as unknown as Track;

function decide(): Decision {
  if (session.frames.length < 4) return { tracks: [], sure: false, shifts: session.frames.map(() => null) };
  const list = session.decide();
  const sure = session.sure();
  const tracks: PlainTrack[] = [];
  // Weitere Vorschläge erst, wenn sie gebraucht werden: Die beste Bahn soll schnell da sein
  const best = list[0] && session.refine(list[0]);
  if (best) tracks.push(plain(best));
  return { tracks, sure: sure && !!best, shifts: session.looks.map((l) => l.shift) };
}

function answer(ask: Ask): Answers[Ask['kind']] {
  switch (ask.kind) {
    case 'start':
      session = new VisionSession();
      early = new Map();
      next = 0;
      return null;
    case 'frame':
      take(ask.place, frameFromRgba(new Uint8ClampedArray(ask.rgba), ask.w, ask.h, ask.index, ask.time));
      return null;
    case 'decide':
      closeUp();
      return decide();
    case 'pick': {
      closeUp();
      if (session.frames.length < 4) return null;
      const t = session.pick(ask.taps, ask.others.map(busy));
      return t ? plain(t) : null;
    }
    case 'match': {
      const of = (b: ArrayBuffer): ReturnType<typeof frameFromRgba> => frameFromRgba(new Uint8ClampedArray(b), ask.w, ask.h, 0, 0);
      return new CameraMotion(of(ask.before)).locate(of(ask.now));
    }
  }
}

self.onmessage = (e: MessageEvent<Request>): void => {
  const { id, ask } = e.data;
  let reply: Reply;
  try {
    reply = { id, ok: true, value: answer(ask) };
  } catch (error) {
    reply = { id, ok: false, error: String((error as Error)?.message ?? error) };
  }
  (self as unknown as Worker).postMessage(reply);
};
