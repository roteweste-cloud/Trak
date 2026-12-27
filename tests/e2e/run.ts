// Alle Durchläufe im Browser: npm run test:app (vorher npm run build). Je zwei gleichzeitig, damit Zeitmessungen stimmen.

import { spawn } from 'node:child_process';
import { join } from 'node:path';

const JOBS: string[][] = [['app.ts'], ['deep.ts'], ['media.ts'], ['camera.ts'], ['offline.ts'], ['long.ts'], ['app.ts', '--edge'], ['offline.ts', '--edge']];
let bad = 0;
const run = (job: string[]): Promise<void> =>
  new Promise((ok) => {
    const t0 = performance.now();
    let text = '';
    const p = spawn(process.execPath, [join(import.meta.dirname, job[0]!), ...job.slice(1)]);
    p.stdout.on('data', (d: Buffer) => (text += d));
    p.stderr.on('data', (d: Buffer) => (text += d));
    p.on('close', (code) => {
      if (code) bad++;
      console.log(`\n── ${job.join(' ')}: ${code ? 'FEHLER' : 'in Ordnung'} (${((performance.now() - t0) / 1000).toFixed(0)} s)\n${text.trim()}`);
      ok();
    });
  });
const lane = async (): Promise<void> => {
  for (let j = JOBS.shift(); j; j = JOBS.shift()) await run(j);
};
await Promise.all([lane(), lane()]);
console.log(bad ? `\n${bad} mit Fehlern` : '\nAlles in Ordnung');
process.exit(bad ? 1 : 0);
