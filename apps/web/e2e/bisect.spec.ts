// TEMPORARY: finds what crashes the Firefox content process on the article screen under axe.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { IDS, mockApi } from './api.ts';

test.describe.configure({ timeout: 240000 });

const removeAll = (selector: string) => (page: Page) =>
  page.evaluate((s) => {
    document.querySelectorAll(s).forEach((element) => {
      element.remove();
    });
  }, selector);

test('bisect axe on firefox', async ({ browser, browserName }) => {
  test.skip(browserName !== 'firefox', 'firefox only');
  const outcome: string[] = [];
  const run = async (
    name: string,
    prepare: (page: Page) => Promise<void>,
    configure: (b: AxeBuilder) => AxeBuilder = (b) => b,
  ) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await mockApi(page);
    await page.goto(`/articles/${IDS.article}`);
    await expect(page.locator('[data-math="rendered"] .katex').first()).toBeVisible();
    await expect(page.getByText('Image unavailable.')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await prepare(page);
    try {
      const result = await configure(new AxeBuilder({ page })).analyze();
      outcome.push(`${name}: ok (${String(result.violations.length)})`);
    } catch (error) {
      outcome.push(`${name}: CRASH ${String(error).slice(0, 50)}`);
    }
    await context.close();
  };
  const none = (): Promise<void> => Promise.resolve();
  await run('plain', none);
  await run('exclude-katex', none, (b) => b.exclude('.katex'));
  await run('remove-katex', removeAll('.katex'));
  await run('remove-math', removeAll('math'));
  await run('remove-katex-html', removeAll('.katex-html'));
  await run('remove-img', removeAll('img'));
  await run('remove-pre', removeAll('pre'));
  await run('remove-media-ph', removeAll('.media-ph'));
  await run('only-color-contrast', none, (b) => b.options({ runOnly: ['color-contrast'] }));
  await run('only-target-size', none, (b) => b.options({ runOnly: ['target-size'] }));
  await run('without-color-contrast', none, (b) => b.disableRules(['color-contrast']));
  await run('without-region', none, (b) => b.disableRules(['region']));
  expect(outcome.join('\n')).toBe('PRINT');
});
