import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev:ipad`: Kamera benötigt im Schul-WLAN einen Secure Context (HTTPS).
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [preact(), ...(mode === 'ipad' ? [basicSsl()] : [])],
  // IIFE-Worker für maximale Kompatibilität mit allen Safari-15-Builds auf dem iPad Air 2
  worker: { format: 'iife' },
  build: { target: 'safari15', sourcemap: true },
}));
