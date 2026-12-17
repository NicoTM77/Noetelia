// The upload idle bound over a real connection, in every engine of the matrix. A Playwright `route`
// never fires the XHR upload events, so this test continues the request to the test server
// (apps/server/scripts/web-e2e-server.ts), which reads the body at once and answers 201 only after
// a delay. The browsers differ in when `xhr.upload.load` fires (measured with a 10 s delay: Chromium
// 0.10 s and WebKit 0.00 s after the body; Firefox only together with the response), so a healthy
// answer later than the 60 s idle bound must still be a success in each of them (review round 2).
import { expect, test } from '@playwright/test';

import { IDS, mockApi } from './api.ts';
import { cursorInSection } from './helpers.ts';

const EDIT = `/articles/${IDS.article}/edit`;
const IDLE_BOUND_S = 60;
const ANSWER_AFTER_S = 65;

// The test waits for a 65 s answer, so it needs more than the 45 s default of the suite.
test.describe.configure({ timeout: 150_000 });

test('an answer that comes after the idle bound is a success, not a timeout', async ({ page }) => {
  const api = await mockApi(page);
  api.state.uploadOverNetwork = true;
  expect((await page.request.get(`/__e2e/upload-delay/${String(ANSWER_AFTER_S)}`)).ok()).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(EDIT);
  await expect(page.getByTestId('source-editor')).toBeVisible();

  await cursorInSection(page);
  await page.getByRole('button', { name: 'Upload media' }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload media' });
  const started = Date.now();
  await dialog.getByLabel('Media file').setInputFiles({
    name: 'chart.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  });

  // Past the idle bound: still uploading, no alert and no second request.
  await page.waitForTimeout((IDLE_BOUND_S + 3) * 1000);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel(/Alternative text/)).toHaveCount(0);

  // The answer arrives after 65 s: the media is accepted.
  await expect(dialog.getByLabel(/Alternative text/)).toBeVisible({ timeout: 30_000 });
  expect((Date.now() - started) / 1000).toBeGreaterThanOrEqual(ANSWER_AFTER_S - 1);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});
