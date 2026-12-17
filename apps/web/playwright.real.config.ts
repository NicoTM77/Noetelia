import { defineConfig } from '@playwright/test';

const PORT = Number(process.env['REAL_E2E_PORT'] ?? 4281);
const ORIGIN = `http://localhost:${String(PORT)}`;

// The first-run flow against a REAL deployment (card t_6c4e5e57): the built server with its
// database (PostgreSQL 18, a throw-away database from TEST_DATABASE_URL), the media volume and the
// production header profile, with no mocked API and no seeded content. Run it with
// `pnpm --filter @noetelia/web run test:real`, which builds the server and the web UI first.
//
// One engine for now: the flow is stateful (one fresh deployment per run), and only Chromium has
// been run against it. Firefox and WebKit need their own deployment each (one port per project)
// and, for Safari, the owner's decision on the Secure-cookie behaviour on plain http://localhost.
export default defineConfig({
  testDir: 'e2e-real',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/report-real.json' }]],
  use: {
    baseURL: ORIGIN,
    colorScheme: 'light',
    locale: 'en-US',
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 860 },
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'node ../server/scripts/real-e2e-server.ts',
    url: `${ORIGIN}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { REAL_E2E_PORT: String(PORT) },
  },
});
