import { readFileSync } from 'node:fs';
import preact from '@preact/preset-vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';
import { offline } from './scripts/offline.ts';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// `npm run dev:ipad`: Die Kamera braucht im WLAN HTTPS.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [preact(), offline(), ...(mode === 'ipad' ? [basicSsl()] : [])],
  define: { __TRAK_VERSION__: JSON.stringify(version) },
  // Klassischer Worker: Modul-Worker kennt Safari 15 zwar, klassische sind dort aber am besten erprobt.
  optimizeDeps: { include: ['preact', 'preact/hooks', 'preact/jsx-runtime', 'preact/jsx-dev-runtime', '@preact/signals'] },
  resolve: { dedupe: ['preact'] },
  worker: { format: 'iife' },
  build: { target: ['safari15', 'chrome100', 'firefox110'], sourcemap: true },
}));
