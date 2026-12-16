import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// The shared parser runs from its source in tests (the build compiles it to dist first).
const content = fileURLToPath(new URL('../../packages/content/src/index.ts', import.meta.url));
const browserSecurity = fileURLToPath(
  new URL('../../packages/browser-security/src/headers.ts', import.meta.url),
);

// Unit tests: no external services. Database tests are `*.integration.test.ts`
// (see vitest.integration.config.ts) and need a PostgreSQL 18 server.
export default defineConfig({
  resolve: {
    alias: { '@noetelia/content': content, '@noetelia/browser-security': browserSecurity },
  },
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/**/*.integration.test.ts'],
  },
});
