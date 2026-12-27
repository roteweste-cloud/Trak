// Schreibt Szenen des Prüfstands als echte MP4-Dateien: node tests/tools/make-video.ts <Ordner> <Szene> …

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClipLab } from '../bench/clips-page.ts';
import { startLab, type Lab } from './browser.ts';

type W = { lab: ClipLab };

export async function makeVideos(lab: Lab, folder: string, ids: string[]): Promise<Record<string, Awaited<ReturnType<ClipLab['mp4']>>['scene']>> {
  mkdirSync(folder, { recursive: true });
  const page = await lab.open('tests/bench/clips.html');
  await page.waitForFunction(() => 'lab' in window);
  const out: Awaited<ReturnType<typeof makeVideos>> = {};
  for (const id of ids) {
    const r = await page.evaluate((x) => (window as unknown as W).lab.mp4(x), id);
    writeFileSync(join(folder, `${id}.mp4`), Buffer.from(r.data, 'base64'));
    out[id] = r.scene;
  }
  await page.context().close();
  return out;
}

if (import.meta.main) {
  const [folder, ...ids] = process.argv.slice(2);
  const lab = await startLab();
  const scenes = await makeVideos(lab, folder!, ids);
  writeFileSync(join(folder!, 'szenen.json'), JSON.stringify(scenes, null, 1));
  await lab.close();
}
