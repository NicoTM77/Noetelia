import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// The shared parser runs from its source in tests (the build compiles it to dist first).
const content = fileURLToPath(new URL('../../packages/content/src/index.ts', import.meta.url));
const browserSecurity = fileURLToPath(
  new URL('../../packages/browser-security/src/headers.ts', import.meta.url),
);

// Integration tests against a real PostgreSQL 18 (TEST_DATABASE_URL, see src/test/database.ts).
// Files run one after another; each test works in its own freshly created database.
export default defineConfig({
  resolve: {
    alias: { '@noetelia/content': content, '@noetelia/browser-security': browserSecurity },
  },
  test: {
    include: ['src/**/*.integration.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
