// Video auswählen: ein echtes Dateifeld in einem Knopf, damit Safari den Tipp als Auslöser anerkennt.

import { markWaiting } from '../camera/slomo-link.ts';
import { rememberView, begin } from '../state/measure.ts';
import type { Source } from '../media/real-time.ts';

export function takeFile(e: Event, source: Source): void {
  const input = e.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  markWaiting(false);
  rememberView();
  void begin(file, source);
}
