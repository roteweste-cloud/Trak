// Startet Vite und einen Browser für Prüfläufe außerhalb von Vitest.

import { chromium, type Browser, type BrowserContextOptions, type LaunchOptions, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';

export interface Lab {
  browser: Browser;
  server: ViteDevServer;
  url: string;
  open(path: string, context?: BrowserContextOptions): Promise<Page>;
  close(): Promise<void>;
}

export async function startLab(o: LaunchOptions = {}): Promise<Lab> {
  const server = await createServer({
    root: new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    server: { port: 0, host: '127.0.0.1', hmr: false, watch: null },
    logLevel: 'error',
    clearScreen: false,
  });
  await server.listen();
  const { port } = server.httpServer!.address() as { port: number };
  const url = `http://127.0.0.1:${port}/`;
  const browser = await chromium.launch({
    channel: 'chrome',
    ...o,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', ...(o.args ?? [])],
  });
  return {
    browser,
    server,
    url,
    async open(path, context) {
      const page = await (await browser.newContext(context)).newPage();
      page.on('pageerror', (e) => console.error('Fehler in der Seite:', e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') console.error('Konsole:', m.text());
      });
      await page.goto(url + path);
      return page;
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}
