// Prüft dist/: Läuft das in Safari 15.6, ist alles da, bleibt es klein?

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const DIST = 'dist';
const files = readdirSync(DIST, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
const problems: string[] = [];

/** Gibt es in Safari 15.6 nicht und würde dort abstürzen oder das Layout zerstören */
const TOO_NEW: [string, RegExp][] = [
  ['Regex mit Rückblick', /\(\?<[=!]/],
  ['toSorted/toReversed/toSpliced', /\.to(?:Sorted|Reversed|Spliced)\(/],
  ['Object.groupBy', /(?:Object|Map)\.groupBy\(/],
  ['Promise.withResolvers', /Promise\.withResolvers/],
  ['AbortSignal.timeout/any', /AbortSignal\.(?:timeout|any)\(/],
  ['Array.fromAsync', /Array\.fromAsync/],
  ['checkVisibility', /\.checkVisibility\(/],
  ['statischer Klassenblock', /[{};]static\s*\{/],
];
const CSS_TOO_NEW: [string, RegExp][] = [
  ['@container', /@container/],
  ['verschachtelte Regeln', /\{[^{}]*&[^{}]*\{/],
];

let script = 0;
for (const f of files) {
  const js = /\.js$/.test(f);
  const css = /\.css$/.test(f);
  if (!js && !css) continue;
  const text = readFileSync(f, 'utf8');
  if (js) script += gzipSync(text).length;
  for (const [name, re] of js ? TOO_NEW : CSS_TOO_NEW) {
    const m = re.exec(text);
    if (m) problems.push(`${f}: ${name} (…${text.slice(Math.max(0, m.index - 40), m.index + 40).replace(/\s+/g, ' ')}…)`);
  }
}
for (const name of ['index.html', 'sw.js', '.htaccess', 'manifest.webmanifest', 'icon-180.png', ...['wagen', 'fall', 'wurf', 'pendel', 'stoss'].flatMap((n) => [`beispiele/${n}.mp4`, `beispiele/${n}.jpg`])])
  if (!files.includes(join(DIST, name))) problems.push(`${name} fehlt`);
const list = JSON.parse(/const FILES = (\[.*\]);/.exec(readFileSync(join(DIST, 'sw.js'), 'utf8'))?.[1] ?? '[]') as string[];
if (list.length < 6) problems.push('Liste für den Offline-Betrieb ist leer');
for (const f of list) if (!files.includes(join(DIST, f))) problems.push(`Offline-Liste nennt ${f}, das es nicht gibt`);
if (/https?:\/\//.test(readFileSync(join(DIST, 'index.html'), 'utf8'))) problems.push('index.html lädt etwas von außen');

const total = files.filter((f) => !f.endsWith('.map')).reduce((s, f) => s + statSync(f).size, 0);
console.log(`Skripte ${(script / 1024).toFixed(0)} KB (gepackt), alles ${(total / 1e6).toFixed(1)} MB, ${list.length} Dateien offline`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('Build in Ordnung');
