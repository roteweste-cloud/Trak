// Direkt filmen mit einer simulierten Kamera, die einen freien Fall mit bekanntem g zeigt.
// Prüft auch die Zahl der Berührungen: 6 bis zum Diagramm, 3 beim nächsten Versuch.
//   node tests/e2e/camera.ts [--edge] [--bilder=Ordner]

import { createWriteStream, existsSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClipLab } from '../bench/clips-page.ts';
import { startLab } from '../tools/browser.ts';
import { Hand } from './hand.ts';

type W = { lab: ClipLab };
const args = process.argv.slice(2);
const pictures = args.find((a) => a.startsWith('--bilder='))?.slice(9);
const DIR = join(tmpdir(), 'trak-app');
const ID = 'fall-ruhe-30-1';
const FILM = join(DIR, `${ID}.mjpeg`);
/** So lange ruht der Ball vor der Szene, damit Zeit zum Öffnen der Kamera bleibt (s). */
const WAIT = 4;

mkdirSync(DIR, { recursive: true });
let scene = { ppm: 0, duration: 0 };
{
  const lab = await startLab({ headless: true });
  const page = await lab.open('tests/bench/clips.html');
  await page.waitForFunction(() => 'lab' in window);
  scene = await page.evaluate((i) => (window as unknown as W).lab.about(i), ID);
  if (!existsSync(FILM)) {
    // Kamerabild als Folge einzelner JPEGs; Chrome spielt sie mit 30 Bildern/s ab
    const out = createWriteStream(`${FILM}.teil`);
    const all = [
      ...Array.from({ length: WAIT * 30 }, (_, i) => (i % 25) / 30),
      ...Array.from({ length: Math.floor(scene.duration * 30) }, (_, i) => i / 30),
    ];
    for (let k = 0; k < all.length; k += 30) {
      const part = await page.evaluate(([i, t]) => (window as unknown as W).lab.jpegs(i, t), [ID, all.slice(k, k + 30)] as const);
      for (const j of part) out.write(Buffer.from(j, 'base64'));
    }
    await new Promise<void>((r) => out.end(r));
    renameSync(`${FILM}.teil`, FILM);
  }
  await lab.close();
}

const lab = await startLab({
  headless: true,
  ...(args.includes('--edge') ? { channel: 'msedge' } : {}),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${FILM}`],
});
let bad = 0;
const check = (name: string, ok: boolean, info: string): void => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok    ' : 'FEHLER'} ${name}: ${info}`);
};
const page = await lab.open('', { viewport: { width: 1024, height: 768 }, hasTouch: true, permissions: ['camera'] });
const hand = new Hand(page);
const shot = (name: string): Promise<unknown> => (pictures ? page.screenshot({ path: join(pictures, `${name}.png`) }) : Promise.resolve());

async function film(open: string | RegExp): Promise<void> {
  await hand.button(open);
  await page.getByRole('button', { name: 'Start', exact: true }).and(page.locator(':enabled')).waitFor();
  // Ab hier läuft das Kamerabild; unter Last kann das Öffnen Sekunden dauern
  const t0 = Date.now();
  await page.waitForTimeout(1500);
  await shot('kamera');
  await hand.button('Start');
  await page.waitForTimeout(t0 + (WAIT + scene.duration - 0.2) * 1000 - Date.now());
  await hand.button('Stopp');
}
async function read(name: string): Promise<number> {
  await page.getByRole('button', { name: 'Ausgleich', exact: true }).tap();
  await shot(name);
  return hand.fit('s-t');
}
try {
  await film(/Direkt filmen/);
  await hand.ready();
  await hand.scale(scene.ppm);
  const asked = await hand.charts();
  check('Berührungen bis zum Diagramm', hand.taps - (asked ? 1 : 0) === 6, `${hand.taps}${asked ? ', davon eine Rückfrage' : ''}`);
  const g = await read('kamera-1');
  check('g direkt gefilmt', Math.abs(g / 9.81 - 1) < 0.02, `${g} m/s²`);
  hand.taps = 0;
  await film('Nächster Versuch');
  const again = await hand.charts();
  check('Berührungen beim nächsten Versuch', hand.taps - (again ? 1 : 0) === 3, `${hand.taps}${again ? ', davon eine Rückfrage' : ''}`);
  const g2 = await read('kamera-2');
  check('g mit übernommenem Maßstab', Math.abs(g2 / 9.81 - 1) < 0.02, `${g2} m/s²`);
} catch (e) {
  await shot('kamera-fehler');
  const seen = await page.evaluate(() => document.querySelector('.tk-app')?.textContent?.slice(0, 300) ?? '').catch(() => 'Seite antwortet nicht');
  check('Direkt filmen', false, `${String((e as Error).message).split('\n')[0]} · Bildschirm: ${seen}`);
}
await lab.close();
process.exit(bad ? 1 : 0);
