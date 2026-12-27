// Vite-Baustein: schreibt dist/sw.js, damit Trak ohne Netz startet. Die Dateiliste stammt aus dem Build selbst.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Plugin } from 'vite';

/** Läuft im Browser. `trak-` am Anfang: Auf lireo.de teilen sich alle Labs denselben Speicher. */
const worker = (name: string, files: string[]): string => `// Beim Bauen erzeugt (scripts/offline.ts)
const CACHE = ${JSON.stringify(name)};
const FILES = ${JSON.stringify(files)};

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('trak-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Seite: erst das Netz, nach 3 s oder ohne Netz die gespeicherte Fassung
const page = (request) =>
  new Promise((resolve) => {
    const stored = () => caches.open(CACHE).then((c) => c.match('./index.html', { ignoreVary: true }));
    const timer = setTimeout(() => stored().then((r) => r && resolve(r)), 3000);
    fetch(request).then(
      (r) => {
        clearTimeout(timer);
        if (r.ok) resolve(r);
        else stored().then((s) => resolve(s || r));
      },
      () => {
        clearTimeout(timer);
        stored().then((s) => resolve(s || Response.error()));
      },
    );
  });

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  if (request.mode === 'navigate') return e.respondWith(page(request));
  e.respondWith(
    caches.open(CACHE).then((c) =>
      // Server melden oft „Vary: Origin“; ohne ignoreVary würden Skripte dann nicht wiedererkannt
      c.match(request, { ignoreSearch: true, ignoreVary: true }).then(
        (hit) =>
          hit ||
          fetch(request).then((r) => {
            // Beispiele erst speichern, wenn sie jemand geöffnet hat
            if (r.status === 200) c.put(request, r.clone()).catch(() => undefined);
            return r;
          }),
      ),
    ),
  );
});
`;

export function offline(): Plugin {
  let out = '';
  return {
    name: 'trak-offline',
    apply: 'build',
    configResolved: (c) => void (out = join(c.root, c.build.outDir)),
    closeBundle() {
      const files = readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !/\.(map|mp4)$|^\.|^sw\.js$/.test(f.name))
        .map((f) => './' + relative(out, join(f.parentPath, f.name)).replace(/\\/g, '/'))
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(out, f)));
      writeFileSync(join(out, 'sw.js'), worker(`trak-3-${hash.digest('hex').slice(0, 10)}`, files));
    },
  };
}
