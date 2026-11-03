import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: ['tests/native/**/*.test.ts'], environment: 'node', testTimeout: 300000 },
});
