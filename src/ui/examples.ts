// Beispielvideo, damit man Trak ohne Aufnahme ausprobieren kann.

import { say } from '../state/app.ts';
import { begin } from '../state/measure.ts';

export async function openExample(name = 'wagen'): Promise<void> {
  try {
    const r = await fetch(`./beispiele/${name}.mp4`);
    if (!r.ok) throw new Error(String(r.status));
    await begin(await r.blob(), 'beispiel');
  } catch {
    say('Das Beispiel ließ sich nicht laden. Prüfe die Internetverbindung.');
  }
}
