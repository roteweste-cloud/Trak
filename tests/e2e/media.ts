// Prüft den Videoweg im echten Browser: Jedes Bild kommt genau einmal, mit richtiger Nummer und Zeit.

import { startLab } from '../tools/browser.ts';
import type { MediaLab } from './pages/media.ts';

type W = { lab: MediaLab };
const lab = await startLab({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
let bad = 0;
const check = (name: string, ok: boolean, detail: unknown): void => {
  if (!ok) bad++;
  console.log(`${ok ? '✓' : '✗'} ${name}`, JSON.stringify(detail));
};
try {
  const open = async () => {
    const page = await lab.open('tests/e2e/pages/media.html');
    await page.waitForFunction(() => 'lab' in window);
    return page;
  };
  const jobs = [
    async () => {
      const p = await open();
      for (const [name, args] of Object.entries({
        '30 B/s, wie iPad-Kamera': [30, 90, { moovLast: true }],
        '30 B/s, Browser-Aufnahme': [30, 90, { fragmented: true }],
      })) {
        const r = await p.evaluate((a) => (window as unknown as W).lab.video(...(a as [number, number, object])), args);
        check(name, r.wrong === 0 && r.missing === 0 && r.frames === 90 && r.error < 1e-4, r);
      }
    },
    async () => {
      const p = await open();
      const r = await p.evaluate(() => (window as unknown as W).lab.video(120, 240, { moovLast: true }));
      check('120 B/s, Original', r.wrong === 0 && r.missing === 0 && r.frames === 240 && r.error < 1e-4, r);
      const wanted = Array.from({ length: 60 }, (_, i) => 100 + i);
      const s = await p.evaluate((w) => (window as unknown as W).lab.video(240, 300, { fragmented: true }, w), wanted);
      check('240 B/s, nur ein Ausschnitt', s.wrong === 0 && s.missing === 0 && s.frames === 60, s);
    },
    async () => {
      const p = await open();
      const r = await p.evaluate(() => (window as unknown as W).lab.slomo(4));
      // Halbe Bilddauer bei 120 B/s = 4,2 ms Rundung in der eingezeichneten Nummer
      check('Umgerechnete Slo-Mo-Datei', r.missing === 0 && r.worst < 0.0045, r);
    },
    async () => {
      const p = await open();
      const r = await p.evaluate(() => (window as unknown as W).lab.live(3));
      check('Direkt gefilmt', r.images > 40 && r.missing === 0 && r.read === r.images, r);
    },
  ];
  await Promise.all(jobs.map((j) => j()));
} finally {
  await lab.close();
}
if (bad) process.exitCode = 1;
