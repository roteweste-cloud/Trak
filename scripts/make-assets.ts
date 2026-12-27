// Erzeugt Symbole und Beispielvideos in public/: node scripts/make-assets.ts [symbole] [beispiele]

import { mkdirSync, writeFileSync } from 'node:fs';
import type { ClipLab } from '../tests/bench/clips-page.ts';
import { startLab } from '../tests/tools/browser.ts';

const what = process.argv.slice(2);
const wants = (w: string): boolean => !what.length || what.includes(w);
const lab = await startLab();

if (wants('symbole')) {
  // Wurfbahn mit Messpunkten auf dem Blau des Lireo-Signets
  const dots = Array.from({ length: 7 }, (_, i) => {
    const u = i / 6;
    return `<circle cx="${112 + 288 * u}" cy="${372 - 4 * 232 * u * (1 - u)}" r="${i === 6 ? 40 : 21}" fill="#fff"/>`;
  }).join('');
  const svg = (r: number): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#3b82f6"/><stop offset="1" stop-color="#1d4ed8"/></linearGradient></defs><rect width="512" height="512" rx="${r}" fill="url(#g)"/>${dots}</svg>`;
  writeFileSync('public/icon.svg', svg(112));
  const page = await (await lab.browser.newContext()).newPage();
  for (const [name, size] of [['icon-180', 180], ['icon-192', 192], ['icon-512', 512]] as const) {
    await page.setViewportSize({ width: size, height: size });
    // iPadOS und Android runden selbst ab
    await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px}</style>${svg(0)}`);
    await page.screenshot({ path: `public/${name}.png` });
  }
}

if (wants('beispiele')) {
  mkdirSync('public/beispiele', { recursive: true });
  const page = await lab.open('tests/bench/clips.html');
  await page.waitForFunction(() => 'lab' in window);
  for (const [name, id, rate] of [
    ['wagen', 'rampe-normal-30-1', 4e6],
    ['fall', 'fall-normal-120-1', 2e6],
    ['wurf', 'wurf-normal-120-1', 2e6],
    ['pendel', 'pendel-normal-30-1', 4e6],
    ['stoss', 'stoss-normal-120-1', 2e6],
  ] as const) {
    const r = await page.evaluate(([i, b]) => (window as unknown as { lab: ClipLab }).lab.mp4(i, b), [id, rate] as const);
    writeFileSync(`public/beispiele/${name}.mp4`, Buffer.from(r.data, 'base64'));
    writeFileSync(`public/beispiele/${name}.jpg`, Buffer.from(r.poster, 'base64'));
    console.log(name, r.scene.duration.toFixed(1), 's', JSON.stringify(r.scene.truth), `${(r.data.length * 0.75e-6).toFixed(1)} MB`);
  }
}
await lab.close();
