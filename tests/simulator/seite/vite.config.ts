import { defineConfig } from 'vite';
export default defineConfig({ root: import.meta.dirname, base: './', build: { target: 'safari15', outDir: 'dist', emptyOutDir: true } });
