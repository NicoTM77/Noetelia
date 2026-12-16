import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const content = fileURLToPath(new URL('../../packages/content/src/index.ts', import.meta.url));

export default defineConfig({
  resolve: { alias: { '@noetelia/content': content } },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    css: false,
  },
});
