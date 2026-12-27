// Erzeugt die Videos des Prüfstands: npm run bench:clips [-- Startzahl … --breite=480]

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startLab } from '../tools/browser.ts';
import { CLIP_DIR } from './clips.ts';
import type { ClipLab } from './clips-page.ts';

type W = { lab: ClipLab };
const args = process.argv.slice(2);
const width = Number(args.find((a) => a.startsWith('--breite='))?.slice(9) ?? 480);
const seeds = args.filter((a) => /^\d+$/.test(a)).map(Number);
const only = args.find((a) => /^[a-z]/.test(a));
if (seeds.length === 0) seeds.push(1);

mkdirSync(CLIP_DIR, { recursive: true });
const lab = await startLab();
lab.server.middlewares.stack.unshift({
  route: '',
  handle: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => {
    const id = /^\/__clip\/([\w-]+)$/.exec(req.url ?? '')?.[1];
    if (!id || req.method !== 'POST') return next();
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => {
      writeFileSync(join(CLIP_DIR, `${id}.bin`), Buffer.concat(parts));
      res.end('ok');
    });
  },
});

const t0 = performance.now();
let bytes = 0;
const first = await lab.open('tests/bench/clips.html');
await first.waitForFunction(() => 'lab' in window);
const todo: string[] = [];
for (const s of seeds) todo.push(...(await first.evaluate((x) => (window as unknown as W).lab.ids(x), s)));
const list = todo.filter((id) => !only || id.includes(only));
const total = list.length;
const work = async (page: typeof first): Promise<void> => {
  for (let id = list.shift(); id; id = list.shift()) {
    const r = await page.evaluate(([i, w]) => (window as unknown as W).lab.clip(i, w), [id, width] as const);
    writeFileSync(join(CLIP_DIR, `${id}-${width}.json`), r.meta);
    bytes += r.bytes;
  }
};
const pages = [first];
for (let k = 1; k < 4; k++) {
  const p = await lab.open('tests/bench/clips.html');
  await p.waitForFunction(() => 'lab' in window);
  pages.push(p);
}
await Promise.all(pages.map(work));
await lab.close();
console.log(`${total} Videos in ${((performance.now() - t0) / 1000).toFixed(0)} s, ${(bytes / 1e9).toFixed(2)} GB in ${CLIP_DIR}`);
