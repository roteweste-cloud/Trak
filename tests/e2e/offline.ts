// Gebaute Fassung (npm run build): startet ohne Netz, räumt den Speicher von Trak 2 auf, misst ein Beispiel, Geräte-Check.
//   node tests/e2e/offline.ts [--edge] [--bilder=Ordner]

import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { Hand } from './hand.ts';

const args = process.argv.slice(2);
const pictures = args.find((a) => a.startsWith('--bilder='))?.slice(9);
let bad = 0;
const check = (name: string, ok: boolean, info = ''): void => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok    ' : 'FEHLER'} ${name}${info && `: ${info}`}`);
};
const server = await preview({ preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
const url = `http://127.0.0.1:${(server.httpServer.address() as { port: number }).port}/`;
const browser = await chromium.launch({
  channel: args.includes('--edge') ? 'msedge' : 'chrome',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'],
});
const errors: string[] = [];
try {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => console.log('       fehlgeschlagen:', r.url(), r.failure()?.errorText));
  const outside: string[] = [];
  page.on('request', (r) => !r.url().startsWith(url) && !/^(blob|data):/.test(r.url()) && outside.push(r.url()));
  // Reste von Trak 2 und der Speicher eines anderen Labs
  await page.goto(url + 'manifest.webmanifest');
  await page.evaluate(async () => {
    await (await caches.open('trak-v2')).put('./index.html', new Response('alt'));
    await (await caches.open('motionlab-1')).put('./x', new Response('fremd'));
  });
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(async () => !(await caches.keys()).includes('trak-v2'), null, { timeout: 8000 });
  const keys = await page.evaluate(() => caches.keys());
  check('Speicher', keys.length === 2 && keys.includes('motionlab-1'), keys.join(', '));

  const hand = new Hand(page);
  await hand.button('Beispiel');
  await page.waitForTimeout(300);
  if (pictures) await page.screenshot({ path: join(pictures, 'beispiele.png') });
  await hand.button('Freier Fall');
  await hand.ready();
  await page.waitForTimeout(300);
  if (pictures) await page.screenshot({ path: join(pictures, 'beispiel-massstab.png') });
  await hand.stick(344.16);
  await hand.charts();
  await hand.button('Ausgleich');
  await page.waitForTimeout(300);
  if (pictures) await page.screenshot({ path: join(pictures, 'beispiel-fall.png') });
  const note = (await page.locator('.is-fit').first().textContent()) ?? '';
  const g = Number(/=\s*([\d,]+)/.exec(note)?.[1]?.replace(',', '.'));
  check('Beispiel „Freier Fall“', Math.abs(g / 9.81 - 1) < 0.02, note);

  await context.setOffline(true);
  await page.goto(url);
  // Eine frische Messung öffnet Trak nach dem Neuladen von selbst wieder
  await page.locator('.tk-charts').waitFor();
  check('Neustart ohne Netz, Messung ist noch da', true);
  await page.getByRole('radio', { name: /Video/ }).tap();
  await hand.button('Beispiel');
  await hand.button('Freier Fall');
  await hand.ready();
  check('Geöffnetes Beispiel auch ohne Netz', true);
  await context.setOffline(false);

  await page.goto(url + '?check');
  await page.getByRole('button', { name: /Kamera testen/ }).tap();
  await page.waitForFunction(() => /Suchen: |Fehler: /.test(document.querySelector('pre')?.textContent ?? ''), null, { timeout: 40000 });
  if (pictures) await page.screenshot({ path: join(pictures, 'check.png') });
  const report = (await page.locator('pre').textContent()) ?? '';
  check('Geräte-Check', /Lesen: (\d+) von \1 Bildern/.test(report) && !/Fehler/.test(report), /Kamera: .*/.exec(report)?.[0]);
  check('Nichts nach außen gesendet', outside.length === 0, outside.join(' '));
  check('Keine Skriptfehler', errors.length === 0, errors.join(' | '));
} catch (e) {
  if (pictures) for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(pictures, 'fehler.png') });
  check('Durchlauf', false, String((e as Error).message).split('\n').slice(0, 3).join(' ') + errors.join(' | '));
}
await browser.close();
await server.close();
process.exit(bad ? 1 : 0);
