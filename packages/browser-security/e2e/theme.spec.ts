// Theme bootstrap under the enforced CSP (docs/SECURITY.md §4.3.5): the stored Light/Dark
// preference is applied by a blocking same-origin script before the first paint, without an inline
// script, nonce or hash; System needs no script at all; unavailable storage falls back safely.
import type { Page } from '@playwright/test';

import { computed, expect, openVariant, rgb, test } from './fixtures.ts';

const DARK_BG = rgb('#15151a');
const LIGHT_BG = rgb('#ffffff');

const PAINT_RECORDER = `
(() => {
  const record = (window.__theme = { sets: [], paints: [], firstFrame: null });
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      record.sets.push({ t: performance.now(), value: document.documentElement.getAttribute('data-theme') });
    }
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-theme'] });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record.paints.push({ name: entry.name, t: entry.startTime });
    }).observe({ type: 'paint', buffered: true });
  } catch (_) { /* paint timing unsupported */ }
  requestAnimationFrame(() => { record.firstFrame = performance.now(); });
})();
`;

interface Recording {
  sets: { t: number; value: string | null }[];
  paints: { name: string; t: number }[];
  firstFrame: number | null;
}

async function flashRecording(page: Page, variant: string) {
  await page.addInitScript(PAINT_RECORDER);
  await page.addInitScript(() => {
    window.localStorage.setItem('noetelia.theme', 'dark');
  });
  // The application module arrives late, as on a slow connection: anything that waits for it
  // would paint the wrong theme first.
  await page.route('**/assets/index-*.js', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  await openVariant(page, variant);
  await page.waitForTimeout(300);
  const recording = await page.evaluate(
    () => (window as unknown as { __theme: Recording }).__theme,
  );
  const firstPaint =
    recording.paints.length > 0
      ? Math.min(...recording.paints.map((p) => p.t))
      : recording.firstFrame;
  const firstSet = recording.sets[0]?.t ?? Number.POSITIVE_INFINITY;
  return { recording, firstPaint: firstPaint ?? Number.POSITIVE_INFINITY, firstSet };
}

test.describe('theme bootstrap', () => {
  test('stored Dark is on the document before the first paint (external blocking script)', async ({
    page,
    evidence,
  }, testInfo) => {
    const { recording, firstPaint, firstSet } = await flashRecording(page, 'shadow');
    await testInfo.attach('paint-timeline', {
      body: JSON.stringify({ ...recording, firstPaint, firstSet }, null, 2),
      contentType: 'application/json',
    });
    expect(recording.sets[0]?.value).toBe('dark');
    expect(Number.isFinite(firstPaint)).toBe(true);
    expect(firstSet, 'data-theme must be set before the first paint').toBeLessThan(firstPaint);
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(DARK_BG);
    expect(await evidence.violations()).toEqual([]);
  });

  test('control: a bootstrap that waits for the application module flashes the wrong theme', async ({
    page,
  }) => {
    const { firstPaint, firstSet } = await flashRecording(page, 'late-bootstrap');
    expect(Number.isFinite(firstPaint)).toBe(true);
    expect(firstSet, 'the detector must see the late attribute').toBeGreaterThan(firstPaint);
  });

  test('System needs no script: the media query alone follows the operating system', async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: 'dark' });
    const page = await context.newPage();
    await page.goto('/shadow');
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(DARK_BG);
    await page.emulateMedia({ colorScheme: 'light' });
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(LIGHT_BG);
    await context.close();
  });

  test('an explicit Light survives a dark operating system at load and later', async ({
    page,
    evidence,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => {
      window.localStorage.setItem('noetelia.theme', 'light');
    });
    await openVariant(page, 'shadow');
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(LIGHT_BG);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(LIGHT_BG);
    expect(await evidence.violations()).toEqual([]);
  });

  test('unavailable storage: no error, System by default, choice kept for the page view only', async ({
    page,
    evidence,
  }) => {
    await page.addInitScript(() => {
      const refuse = () => {
        throw new DOMException('denied', 'SecurityError');
      };
      Object.defineProperty(Storage.prototype, 'getItem', { value: refuse });
      Object.defineProperty(Storage.prototype, 'setItem', { value: refuse });
      Object.defineProperty(Storage.prototype, 'removeItem', { value: refuse });
    });
    await openVariant(page, 'shadow');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(LIGHT_BG);
    await page.selectOption('#theme', 'dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await computed(page, 'body', ['background-color']))['background-color']).toBe(DARK_BG);
    await page.reload();
    await page.locator('html[data-ready]').waitFor({ state: 'attached' });
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
    expect(evidence.pageErrors).toEqual([]);
    expect(await evidence.violations()).toEqual([]);
  });

  test('the choice persists across a reload and System clears it', async ({ page }) => {
    await openVariant(page, 'shadow');
    await page.selectOption('#theme', 'dark');
    await page.reload();
    await page.locator('html[data-ready]').waitFor({ state: 'attached' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.locator('#theme').inputValue()).toBe('dark');
    await page.selectOption('#theme', 'system');
    expect(await page.evaluate(() => localStorage.getItem('noetelia.theme'))).toBeNull();
  });
});
