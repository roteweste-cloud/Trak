// „Genauer auswerten“ mit Touch: Energie, zweites Objekt, eigene Funktion, Tabelle.
//   node tests/e2e/deep.ts [energie|objekte|funktion] [--bilder=Ordner]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { startLab, type Lab } from '../tools/browser.ts';
import { makeVideos } from '../tools/make-video.ts';
import { Hand } from './hand.ts';

const args = process.argv.slice(2);
const only = args.find((a) => !a.startsWith('--'));
const pictures = args.find((a) => a.startsWith('--bilder='))?.slice(9);
const DIR = join(tmpdir(), 'trak-app');
const IDS = ['fall-ruhe-120-1', 'pendel-ruhe-30-1', 'stoss-normal-120-1'];
type Info = { ppm: number; truth: { g?: number; period?: number }; places: [number, number][] };

let bad = 0;
const check = (name: string, ok: boolean, info: string): void => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok    ' : 'FEHLER'} ${name}: ${info}`);
};
const lab = await startLab({ headless: true });
const list = join(DIR, 'genauer.json');
let scenes: Record<string, Info>;
if (existsSync(list) && IDS.every((i) => existsSync(join(DIR, `${i}.mp4`)))) scenes = JSON.parse(readFileSync(list, 'utf8')) as typeof scenes;
else {
  mkdirSync(DIR, { recursive: true });
  scenes = (await makeVideos(lab, DIR, IDS)) as unknown as typeof scenes;
  writeFileSync(list, JSON.stringify(scenes));
}

async function measure(l: Lab, id: string): Promise<{ page: Page; hand: Hand }> {
  const page = await l.open('', { viewport: { width: 1024, height: 768 }, hasTouch: true, acceptDownloads: true });
  const hand = new Hand(page);
  await page.locator('input[type=file]').first().setInputFiles(join(DIR, `${id}.mp4`));
  await hand.ready();
  if (/-30-/.test(id)) await hand.button('Nein, normal');
  await hand.scale(scenes[id]!.ppm);
  await hand.charts();
  await page.waitForTimeout(300);
  await hand.button('Genauer auswerten');
  return { page, hand };
}
const tab = (page: Page, name: string): Promise<void> => page.getByRole('tab', { name }).tap();
const shot = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(200);
  if (pictures) await page.screenshot({ path: join(pictures, `${name}.png`) });
};
/** abgelesene Werte im unteren Diagramm */
const read = (page: Page, chart: number): Promise<number[]> =>
  page.locator('.tk-chart').nth(chart).locator('.tk-read b').evaluateAll((all) =>
    all.map((b) => Number(/=\s*([−\d,]+)/.exec(b.textContent ?? '')?.[1]?.replace('−', '-').replace(',', '.'))));
async function scrub(page: Page, chart: number, share: number): Promise<void> {
  const b = (await page.locator('.tk-plot').nth(chart).boundingBox())!;
  await page.touchscreen.tap(b.x + 58 + share * (b.width - 74), b.y + b.height / 2);
  await page.waitForTimeout(120);
}

const jobs: Record<string, () => Promise<void>> = {
  async energie() {
    const { page, hand } = await measure(lab, 'fall-ruhe-120-1');
    await shot(page, 'genauer-kurven');
    await tab(page, 'Energie');
    await hand.button('m eingeben');
    for (const k of ['2', '0', '0']) await hand.button(k);
    await shot(page, 'genauer-masse');
    await hand.button('Fertig');
    const sums: number[] = [];
    for (const share of [0.1, 0.3, 0.5, 0.62]) {
      await scrub(page, 1, share);
      const [kin, pot, sum] = await read(page, 1);
      sums.push(sum!);
      if (Math.abs(kin! + pot! - sum!) > 0.02 * sum!) check('E_kin + E_pot = E_ges', false, `${kin} + ${pot} ≠ ${sum}`);
    }
    await shot(page, 'genauer-energie');
    const mid = sums.reduce((a, b) => a + b, 0) / sums.length;
    check('E_ges im Fall konstant', sums.every((v) => Math.abs(v / mid - 1) < 0.05), sums.join(' · ') + ' J');
    await tab(page, 'Daten');
    await shot(page, 'genauer-daten');
    const wait = page.waitForEvent('download');
    // Ohne Teilen-Menü wird die Tabelle heruntergeladen
    await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: () => false }));
    await hand.button('Tabelle');
    const text = readFileSync(await (await wait).path(), 'utf8');
    check('Tabelle', /^\ufefft in s;s in m;E_kin in J/.test(text) && text.split('\n').length > 60, `${text.split('\r\n')[0]!.slice(1)} (${text.split('\n').length - 1} Zeilen)`);
    const wait2 = page.waitForEvent('download');
    await hand.button('Bild');
    const png = await (await wait2).path();
    if (pictures) writeFileSync(join(pictures, 'genauer-export.png'), readFileSync(png));
    check('Bild', readFileSync(png).length > 20000, `${Math.round(readFileSync(png).length / 1000)} KB`);
    await page.context().close();
  },
  async objekte() {
    const { page, hand } = await measure(lab, 'stoss-normal-120-1');
    await tab(page, 'Objekte');
    await scrub(page, 0, 0.02);
    await hand.button('Objekt');
    await shot(page, 'genauer-objekt');
    const at = await page.evaluate(() => JSON.parse(document.querySelector<HTMLCanvasElement>('.tk-over')!.dataset.here!) as [number, number]);
    const b = (await page.locator('.tk-video').boundingBox())!;
    // Der gestoßene Wagen steht in der Szene weiter rechts oder links auf gleicher Höhe
    const other = scenes['stoss-normal-120-1']!.places;
    const k = Math.min(b.width / 1280, b.height / 720);
    const off = [b.x + (b.width - 1280 * k) / 2, b.y + (b.height - 720 * k) / 2] as const;
    const far = other.map(([x, y]) => [off[0] + x * k, off[1] + y * k] as const).sort((p, q) => Math.abs(q[0] - b.x - at[0]) - Math.abs(p[0] - b.x - at[0]))[0]!;
    await page.touchscreen.tap(far[0], far[1]);
    await page.waitForTimeout(1500);
    await shot(page, 'genauer-nach-tipp');
    await page.waitForFunction(() => !document.querySelector('.tk-busy') && document.querySelectorAll('.tk-chart .tk-read[data-many]').length === 2, null, { timeout: 5000 });
    await scrub(page, 1, 0.2);
    const u = await read(page, 1);
    check('Vor dem Stoß', Math.abs(u[0]! - 1) < 0.1 && u[1] === 0, `v vor dem Stoß: ${u.join(' und ')} m/s`);
    await scrub(page, 1, 0.9);
    await shot(page, 'genauer-stoss');
    const v = await read(page, 1);
    check('Zwei Wagen', v.length === 2 && Math.abs(v[0]! - v[1]!) > 0.02, `v nach dem Stoß: ${v.join(' und ')} m/s`);
    await page.context().close();
  },
  async funktion() {
    const { page, hand } = await measure(lab, 'pendel-ruhe-30-1');
    await tab(page, 'Funktion');
    await hand.button('Sinus');
    await page.waitForTimeout(400);
    await shot(page, 'genauer-sinus');
    const values = async (): Promise<number[]> =>
      (await page.locator('.is-own > span').allTextContents()).map((s) => Number(s.split('=')[1]!.trim().replace('−', '-').replace(',', '.')));
    const [, B] = await values();
    const T = (2 * Math.PI) / B!;
    const want = scenes['pendel-ruhe-30-1']!.truth.period!;
    check('Schwingungsdauer aus dem Sinus', Math.abs(T / want - 1) < 0.01, `${T.toFixed(3)} s statt ${want.toFixed(3)} s`);
    await hand.button('Eigene …');
    for (let i = 0; i < 12; i++) await hand.button('Letztes Zeichen löschen');
    for (const key of ['A', 'cos', 'B', 't', ')', '+', 'C']) await hand.button(key);
    await shot(page, 'genauer-formel');
    await hand.button('Fertig');
    await page.waitForTimeout(300);
    const own = await values();
    check('Eigene Funktion', own.length === 3, `A cos(B t) + C mit ${own.join(', ')}`);
    await shot(page, 'genauer-eigene');
    await page.context().close();
  },
};
await Promise.all(
  Object.entries(jobs)
    .filter(([n]) => !only || n === only)
    .map(async ([name, job]) => {
      try {
        await job();
      } catch (e) {
        check(name, false, String((e as Error).message).split('\n').slice(0, 2).join(' '));
      }
    }),
);
await lab.close();
process.exit(bad ? 1 : 0);
