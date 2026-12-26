import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/vision/*.bench.test.ts'],
    testTimeout: 30000,
  },
});
