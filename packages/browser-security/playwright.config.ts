import { defineConfig } from '@playwright/test';

const PORT = Number(process.env['EVIDENCE_PORT'] ?? 4173);

// The proposed supported browser matrix (docs/SECURITY.md §4.3.6): the three engines Playwright
// ships, Chromium (Chrome/Edge), Firefox and WebKit (Safari).
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  retries: 0,
  timeout: 30_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/report.json' }]],
  use: { baseURL: `http://localhost:${String(PORT)}`, colorScheme: 'light' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'pnpm exec vite build --config e2e/vite.config.ts && node e2e/server.ts',
    url: `http://localhost:${String(PORT)}/config.json`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
