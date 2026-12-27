// Kompletter Durchlauf mit Touch: Video → Maßstab → Diagramm. Zählt Berührungen und vergleicht mit der Wahrheit.
//   node tests/e2e/app.ts [Suchmuster] [--edge] [--bilder=Ordner]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLab, type Lab } from '../tools/browser.ts';
import { makeVideos } from '../tools/make-video.ts';
import { Hand } from './hand.ts';

const args = process.argv.slice(2);
const only = args.find((a) => !a.startsWith('--'));
const pictures = args.find((a) => a.startsWith('--bilder='))?.slice(9);
const DIR = join(tmpdir(), 'trak-app');
const IDS = ['rampe-ruhe-30-1', 'rampe-hand-120-2', 'fall-ruhe-120-1', 'fall-person-30-3', 'wurf-hand-30-3', 'wurf-hand-120-3', 'pendel-ruhe-30-1', 'pendel-hand-120-1'];
const SIZE = { width: 1024, height: 768 };

type Scene = { ppm: number; truth: { g?: number; a?: number; period?: number }; duration: number };

async function prepare(lab: Lab): Promise<Record<string, Scene>> {
  const list = join(DIR, 'szenen.json');
  if (existsSync(list)) {
    const known = JSON.parse(readFileSync(list, 'utf8')) as Record<string, Scene>;
    if (IDS.every((i) => known[i] && existsSync(join(DIR, `${i}.mp4`)))) return known;
  }
  mkdirSync(DIR, { recursive: true });
  const scenes = await makeVideos(lab, DIR, IDS);
  writeFileSync(list, JSON.stringify(scenes));
  return scenes as Record<string, Scene>;
}

let bad = 0;
const check = (name: string, ok: boolean, info: string): void => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok    ' : 'FEHLER'} ${name}: ${info}`);
};

async function fromFile(lab: Lab, id: string, scene: Scene): Promise<void> {
  const page = await lab.open('', { viewport: SIZE, hasTouch: true });
  const hand = new Hand(page);
  try {
    const t0 = Date.now();
    await page.locator('input[type=file]').first().setInputFiles(join(DIR, `${id}.mp4`));
    await hand.ready();
    if (/-30-/.test(id)) await hand.button('Nein, normal');
    await hand.scale(scene.ppm);
    const asked = await hand.charts();
    const seconds = (Date.now() - t0) / 1000;
    const { g, a, period } = scene.truth;
    let info = '';
    let ok = true;
    if (g || a) {
      await hand.button('Ausgleich');
      const throwing = (await page.locator('section[aria-label="y-t-Diagramm"]').count()) > 0;
      const got = Math.abs(await hand.fit(throwing ? 'y-t' : 's-t'));
      const want = (g ?? a)!;
      ok = Math.abs(got / want - 1) < 0.03;
      info = `${g ? 'g' : 'a'} = ${got} statt ${want.toFixed(2)} m/s²`;
    } else {
      ok = (await page.locator('section[aria-label="s-t-Diagramm"]').count()) > 0;
      info = `Schwingung ${period!.toFixed(2)} s`;
    }
    if (pictures) await page.screenshot({ path: join(pictures, `${id}.png`) });
    check(id, ok, `${info}, ${asked ? 'mit' : 'ohne'} Rückfrage, ${seconds.toFixed(1)} s`);
  } catch (e) {
    if (pictures) await page.screenshot({ path: join(pictures, `${id}.png`) }).catch(() => undefined);
    check(id, false, String((e as Error).message).split('\n')[0]!);
  }
  await page.context().close();
}

/** Neuladen mitten in der Messung: Es geht an derselben Stelle weiter, auch das Antippen eines Objekts. */
async function reload(lab: Lab, id: string, scene: Scene): Promise<void> {
  const page = await lab.open('', { viewport: SIZE, hasTouch: true });
  const hand = new Hand(page);
  try {
    await page.locator('input[type=file]').first().setInputFiles(join(DIR, `${id}.mp4`));
    await hand.ready();
    await hand.scale(scene.ppm);
    await hand.charts();
    await hand.button('Ausgleich');
    const before = await hand.fit('s-t');
    await page.waitForTimeout(500);
    await page.reload();
    await page.locator('.tk-charts').waitFor({ timeout: 10000 });
    await hand.button('Ausgleich');
    const after = await hand.fit('s-t');
    check('Neuladen', before === after, `a = ${before} vorher, ${after} nachher`);
    // Die Bilder liegen nach dem Neuladen nicht mehr im Speicher; ein Tipp muss sie wieder holen
    await page.getByRole('radio', { name: /Verfolgen/ }).tap();
    await page.waitForTimeout(700);
    const at = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('.tk-over')!;
      return JSON.parse(c.dataset.here ?? 'null') as [number, number] | null;
    });
    const b = (await page.locator('.tk-video').boundingBox())!;
    await page.touchscreen.tap(b.x + at![0], b.y + at![1]);
    await page.waitForTimeout(300);
    await hand.charts();
    await hand.button('Ausgleich');
    await hand.button('Ausgleich');
    const again = await hand.fit('s-t');
    check('Antippen nach Neuladen', Math.abs(again / before - 1) < 0.02, `a = ${again}`);
  } catch (e) {
    check('Neuladen', false, String((e as Error).message).split('\n')[0]!);
  }
  await page.context().close();
}

const lab = await startLab({ headless: true, ...(args.includes('--edge') ? { channel: 'msedge' } : {}) });
const scenes = await prepare(lab);
if (pictures) mkdirSync(pictures, { recursive: true });
const list = IDS.filter((i) => !only || i.includes(only));
const jobs: (() => Promise<void>)[] = list.map((i) => () => fromFile(lab, i, scenes[i]!));
if (!only || only === 'neuladen') jobs.push(() => reload(lab, 'rampe-hand-120-2', scenes['rampe-hand-120-2']!));
// Videos laufen in Echtzeit; mehr als drei zugleich würden sich gegenseitig ausbremsen
await Promise.all([0, 1, 2].map(async () => {
  for (let j = jobs.shift(); j; j = jobs.shift()) await j();
}));
await lab.close();
console.log(bad ? `${bad} Fehler` : 'Alles in Ordnung');
process.exit(bad ? 1 : 0);
