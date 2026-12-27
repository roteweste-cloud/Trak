// Erzeugt public/pruef.mp4: node tests/simulator/seite/video.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startLab } from '../../tools/browser.ts';

const lab = await startLab({ headless: true });
const page = await lab.open('tests/simulator/seite/index.html?nur=nichts');
await page.waitForFunction(() => 'drawNumber' in window);
const data = await page.evaluate(async () => {
  const { encodeMp4 } = await import('/tests/scenes/encode.ts' as string);
  const w = window as unknown as { drawNumber: (c: unknown, w: number, h: number, i: number) => void; FRAMES: number };
  const file: Uint8Array = await encodeMp4({
    width: 1280,
    height: 720,
    times: Array.from({ length: w.FRAMES }, (_, i) => i / 120),
    bitrate: 6e6,
    draw: (i: number, c: unknown) => w.drawNumber(c, 1280, 720, i),
  });
  let s = '';
  for (let k = 0; k < file.length; k += 32768) s += String.fromCharCode(...file.subarray(k, k + 32768));
  return btoa(s);
});
mkdirSync(join(import.meta.dirname, 'public'), { recursive: true });
writeFileSync(join(import.meta.dirname, 'public/pruef.mp4'), Buffer.from(data, 'base64'));
console.log(((data.length * 0.75) / 1e6).toFixed(2), 'MB');
await lab.close();
