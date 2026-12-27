// Langes Video: 9 s mit 120 Bildern/s, bewegt wird nur kurz. Trak muss die Bewegung selbst finden.

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClipLab } from '../bench/clips-page.ts';
import { startLab } from '../tools/browser.ts';
import { Hand } from './hand.ts';

const DIR = join(tmpdir(), 'trak-app');
mkdirSync(DIR, { recursive: true });
const lab = await startLab({ headless: true });
let bad = 0;
const maker = await lab.open('tests/bench/clips.html');
await maker.waitForFunction(() => 'lab' in window);
const jobs: [string, string, number, number, number][] = [
  // Szene, Diagramm, Ruhe davor, danach (s), erwartet
  ['fall-normal-120-1', 'v-t', 5, 3, 9.81],
  ['rampe-normal-30-1', 'v-t', 9, 6, 0.949],
];
const films: { path: string; ppm: number }[] = [];
for (const [id, , before, after] of jobs) {
  const r = await maker.evaluate(([i, a, b]) => (window as unknown as { lab: ClipLab }).lab.mp4(i, 4e6, [a, b]), [id, before, after] as const);
  const path = join(DIR, `lang-${id}.mp4`);
  writeFileSync(path, Buffer.from(r.data, 'base64'));
  films.push({ path, ppm: r.scene.ppm });
}
await maker.context().close();
await Promise.all(
  jobs.map(async ([id, chart, before, after, want], k) => {
    try {
      const page = await lab.open('', { viewport: { width: 1024, height: 768 }, hasTouch: true });
      const hand = new Hand(page);
      const t0 = performance.now();
      await page.locator('input[type=file]').first().setInputFiles(films[k]!.path);
      await page.waitForFunction(() => document.querySelector('.tk-still canvas') || document.querySelector('.is-ask'), null, { timeout: 40000 });
      if (id.includes('-30-')) await hand.button('Nein, normal');
      await hand.ready();
      if (id.startsWith('fall')) await hand.stick(films[k]!.ppm);
      else await hand.scale(films[k]!.ppm, 120, 617);
      await hand.charts();
      await hand.button('Ausgleich');
      const got = Math.abs(await hand.fit(chart));
      const ok = Math.abs(got / want - 1) < 0.03;
      if (!ok) bad++;
      console.log(`${ok ? 'ok    ' : 'FEHLER'} ${id} mit ${before} s Ruhe davor und ${after} s danach: ${got} statt ${want}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      bad++;
      console.log(`FEHLER ${id}: ${(e as Error).message.split('\n').slice(0, 2).join(' ')}`);
    }
  }),
);
await lab.close();
process.exit(bad ? 1 : 0);
