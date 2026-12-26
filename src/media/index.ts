import type { FrameSource } from '../core/types';
import { ElementSource, type OpenOptions } from './element-source';
import { WebCodecsSource } from './webcodecs-source';

export * from './camera';
export * from './mp4';
export * from './mp4-retime';
export * from './mp4-samples';
export { ElementSource } from './element-source';
export { SyntheticSource } from './synthetic-source';
export { WebCodecsSource } from './webcodecs-source';

export type OpenError = 'open' | 'timeline';

/** Öffnet eine Videodatei. Nutzt WebCodecs (ab iPadOS 16.4), sonst ElementSource (inkl. Safari-15-Retimer). */
export async function openVideo(file: Blob, opt: OpenOptions): Promise<FrameSource> {
  if (WebCodecsSource.isSupported()) {
    try {
      const wc = await WebCodecsSource.tryOpen(file, opt);
      if (wc) return wc;
    } catch {
      /* sauberer Fallback auf ElementSource */
    }
  }
  return ElementSource.open(file, opt);
}
