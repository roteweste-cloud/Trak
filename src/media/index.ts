import type { FrameSource } from '../core/types';
import { ElementSource, type OpenOptions } from './element-source';

export * from './camera';
export * from './mp4';
export { ElementSource } from './element-source';
export { SyntheticSource } from './synthetic-source';

export type OpenError = 'open' | 'timeline';

/** Öffnet eine Videodatei. Fehlermeldungen in Schülersprache liefert die Oberfläche anhand von `kind`. */
export async function openVideo(file: Blob, opt: OpenOptions): Promise<FrameSource> {
  return ElementSource.open(file, opt);
}
