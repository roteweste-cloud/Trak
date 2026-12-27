// Beispielvideos, damit man Trak ohne Aufnahme ausprobieren kann (gezeichnet von scripts/make-assets.ts).

import { say } from '../state/app.ts';
import { begin, rememberView } from '../state/measure.ts';

export const EXAMPLES: { name: string; title: string }[] = [
  { name: 'wagen', title: 'Schiefe Ebene' },
  { name: 'fall', title: 'Freier Fall' },
  { name: 'wurf', title: 'Wurf' },
  { name: 'pendel', title: 'Pendel' },
  { name: 'stoss', title: 'Stoß' },
];

export async function openExample(name: string): Promise<void> {
  try {
    const r = await fetch(`./beispiele/${name}.mp4`);
    if (!r.ok) throw new Error(String(r.status));
    const film = await r.blob();
    rememberView();
    await begin(film, 'beispiel');
  } catch {
    say('Das Beispiel ließ sich nicht laden. Prüfe die Internetverbindung.');
  }
}
