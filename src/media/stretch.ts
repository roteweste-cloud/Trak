// Streckt ein Video in der Zeit, ohne es umzurechnen: Nur die Zeitangaben im Dateikopf ändern sich.
// Damit zeigt auch ein 60-Hz-Bildschirm jedes Bild einer 120er- oder 240er-Aufnahme.

import { boxesIn, u64, type Box } from './mp4-read.ts';
import type { VideoTimeline } from './timeline.ts';

export interface Stretched {
  file: Blob;
  /** Um diesen Faktor läuft die neue Datei langsamer. */
  factor: number;
}

function setU64(v: DataView, o: number, value: number): void {
  v.setUint32(o, Math.floor(value / 4294967296));
  v.setUint32(o + 4, value >>> 0);
}

/** Dauer an Stelle o mit Faktor malnehmen (32 oder 64 Bit); „unbekannt“ (alle Bits 1) bleibt. */
function scaleField(v: DataView, o: number, wide: boolean, k: number): void {
  if (wide) {
    if (v.getUint32(o) !== 0xffffffff) setU64(v, o, Math.round(u64(v, o) * k));
  } else if (v.getUint32(o) !== 0xffffffff) v.setUint32(o, Math.min(0xfffffffe, Math.round(v.getUint32(o) * k)));
}

function patchMoov(v: DataView, moov: Box, wanted: number): number {
  const kids = boxesIn(v, moov.body, moov.end);
  const isVideo = (trak: Box): boolean => {
    const mdia = boxesIn(v, trak.body, trak.end).find((b) => b.type === 'mdia');
    const hdlr = mdia && boxesIn(v, mdia.body, mdia.end).find((b) => b.type === 'hdlr');
    return !!hdlr && v.getUint32(hdlr.body + 8) === 0x76696465; // 'vide'
  };
  const trak = kids.find((b) => b.type === 'trak' && isVideo(b));
  if (!trak) return 0;

  // Zeiteinheit der Spur teilen; der wirkliche Faktor folgt aus der gerundeten ganzen Zahl.
  const mdia = boxesIn(v, trak.body, trak.end).find((b) => b.type === 'mdia')!;
  const mdhd = boxesIn(v, mdia.body, mdia.end).find((b) => b.type === 'mdhd')!;
  const at = mdhd.body + (v.getUint8(mdhd.body) === 1 ? 20 : 12);
  const old = v.getUint32(at);
  const now = Math.max(1, Math.round(old / wanted));
  const k = old / now;
  v.setUint32(at, now);

  for (const b of kids) {
    if (b.type === 'mvhd') {
      const wide = v.getUint8(b.body) === 1;
      scaleField(v, b.body + (wide ? 24 : 16), wide, k);
    } else if (b.type === 'mvex') {
      for (const c of boxesIn(v, b.body, b.end)) {
        if (c.type === 'mehd') scaleField(v, c.body + 4, v.getUint8(c.body) === 1, k);
      }
    } else if (b.type === 'trak' && b.start !== trak.start) {
      v.setUint32(b.start + 4, 0x66726565); // Ton und Zusatzspuren ausblenden: 'free'
    }
  }
  for (const b of boxesIn(v, trak.body, trak.end)) {
    if (b.type === 'tkhd') {
      const wide = v.getUint8(b.body) === 1;
      scaleField(v, b.body + (wide ? 28 : 20), wide, k);
    } else if (b.type === 'edts') {
      for (const e of boxesIn(v, b.body, b.end)) {
        if (e.type !== 'elst') continue;
        const wide = v.getUint8(e.body) === 1;
        const n = v.getUint32(e.body + 4);
        for (let i = 0, o = e.body + 8; i < n && o + (wide ? 20 : 12) <= e.end; i++, o += wide ? 20 : 12) {
          scaleField(v, o, wide, k);
        }
      }
    }
  }
  return k;
}

/** Neue Datei, die etwa `wanted`-mal langsamer läuft; null, wenn das Format es nicht zulässt. */
export async function stretchVideo(file: Blob, tl: VideoTimeline, wanted: number): Promise<Stretched | null> {
  const { offset, size } = tl.head;
  if (size === 0 || wanted <= 1.01) return null;
  const buf = await file.slice(offset, offset + size).arrayBuffer();
  const v = new DataView(buf);
  let factor = 0;
  if (tl.container === 'mp4') {
    const moov = boxesIn(v, 0, v.byteLength)[0];
    if (moov) factor = patchMoov(v, moov, wanted);
  } else {
    // WebM: TimestampScale in derselben Bytelänge neu schreiben
    let old = 0;
    for (let i = 0; i < size; i++) old = old * 256 + v.getUint8(i);
    const now = Math.min(Math.round(old * wanted), 256 ** size - 1);
    factor = now / old;
    for (let i = size - 1, r = now; i >= 0; i--) {
      v.setUint8(i, r % 256);
      r = Math.floor(r / 256);
    }
  }
  if (factor <= 1.01) return null;
  return {
    file: new Blob([file.slice(0, offset), buf, file.slice(offset + size)], { type: file.type || 'video/mp4' }),
    factor,
  };
}
