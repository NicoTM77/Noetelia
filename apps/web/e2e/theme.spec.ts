// Light / Dark / System under the enforced policy (README §7, SECURITY.md §4.3.5): saved locally,
// applied before the application runs (no flash), live OS changes only in System, and a safe
// fallback when storage is unavailable.
import { expect, test, type Page } from '@playwright/test';

import { mockApi } from './api.ts';

const background = (page: Page): Promise<string> =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

const luminance = (rgb: string): number => {
  const [r = 0, g = 0, b = 0] = (rgb.match(/[0-9]+/g) ?? []).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};

test.describe('no flash', () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`a saved ${theme} choice is on the document before any application script has run`, async ({
      page,
    }) => {
      await page.addInitScript((value) => {
        window.localStorage.setItem('noetelia.theme', value);
      }, theme);
      await mockApi(page);
      // hold back the application bundle: whatever is painted now is painted without it
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/assets/index-*.js', async (route) => {
        await gate;
        await route.continue();
      });
      // an OS preference that disagrees with the saved choice must not show through
      await page.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
      await page.goto('/library', { waitUntil: 'commit' });
      await page.waitForFunction(() => document.querySelector('body') !== null);

      expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe(theme);
      expect(await page.evaluate(() => document.getElementById('root')?.childElementCount)).toBe(0);
      const lum = luminance(await background(page));
      if (theme === 'dark') expect(lum).toBeLessThan(0.2);
      else expect(lum).toBeGreaterThan(0.8);
      release();
      await expect(page.getByRole('link', { name: 'Spaced repetition' })).toBeVisible();
    });
  }

  test('without a saved choice the document follows the OS from the first paint, without script', async ({
    page,
  }) => {
    await mockApi(page);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/assets/index-*.js', async (route) => {
      await gate;
      await route.continue();
    });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/library', { waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelector('body') !== null);
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-theme'))).toBe(
      false,
    );
    expect(luminance(await background(page))).toBeLessThan(0.2);
    release();
  });
});

test.describe('Light, Dark and System', () => {
  test('System follows the OS live; an explicit choice does not', async ({ page }) => {
    await mockApi(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/settings');
    await expect(page.getByRole('radio', { name: /^System/ })).toBeChecked();
    const light = luminance(await background(page));
    expect(light).toBeGreaterThan(0.8);

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(async () => luminance(await background(page))).toBeLessThan(0.2);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(async () => luminance(await background(page))).toBeGreaterThan(0.8);

    // Dark chosen: the OS going light changes nothing
    await page.getByRole('radio', { name: /^Dark/ }).check();
    await expect.poll(async () => luminance(await background(page))).toBeLessThan(0.2);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForTimeout(150);
    expect(luminance(await background(page))).toBeLessThan(0.2);

    // Light chosen while the OS is dark
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.getByRole('radio', { name: /^Light/ }).check();
    await expect.poll(async () => luminance(await background(page))).toBeGreaterThan(0.8);
  });

  test('the choice is saved locally, survives a reload, and System removes it', async ({
    page,
  }) => {
    await mockApi(page);
    await page.goto('/settings');
    await page.getByRole('radio', { name: /^Dark/ }).check();
    expect(await page.evaluate(() => window.localStorage.getItem('noetelia.theme'))).toBe('dark');
    await page.reload();
    await expect(page.getByRole('radio', { name: /^Dark/ })).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark');

    await page.getByRole('radio', { name: /^System/ }).check();
    expect(await page.evaluate(() => window.localStorage.getItem('noetelia.theme'))).toBeNull();
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-theme'))).toBe(
      false,
    );
  });

  test('the phone menu offers the same choice', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mockApi(page);
    await page.goto('/library');
    await page.getByRole('button', { name: 'Menu' }).click();
    const dialog = page.getByRole('dialog', { name: 'Menu' });
    await dialog.getByRole('radio', { name: /^Dark/ }).check();
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark');
  });
});

test.describe('storage is unavailable', () => {
  test('the application loads, the choice applies for this page view, and the user is told it is not saved', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const refuse = (): never => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      };
      Object.defineProperty(window, 'localStorage', { get: refuse, configurable: true });
    });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await mockApi(page);
    await page.goto('/settings');
    await expect(page.getByRole('radio', { name: /^System/ })).toBeChecked();

    await page.getByRole('radio', { name: /^Dark/ }).check();
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe('dark');
    await expect(page.getByTestId('theme-status')).toContainText(
      'Your browser blocks saving, so this applies until you close the tab.',
    );
    expect(errors).toEqual([]);
  });
});
