import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev:ipad`: Kamera und WebCodecs brauchen einen Secure Context. Im LAN geht das
// nur mit HTTPS, deshalb im Modus "ipad" ein selbstsigniertes Zertifikat.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [preact(), ...(mode === 'ipad' ? [basicSsl()] : [])],
  worker: { format: 'es' },
  build: { target: 'safari15', sourcemap: true },
}));
