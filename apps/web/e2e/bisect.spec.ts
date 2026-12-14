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

const removeAttr = (selector: string) => (page: Page) =>
  page.evaluate((s) => {
    document.querySelectorAll(s).forEach((element) => {
      element.removeAttribute('tabindex');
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
  const ts = (b: AxeBuilder): AxeBuilder => b.options({ runOnly: ['target-size'] });
  const info = (selector: string) => async (page: Page) => {
    outcome.push(
      `   [${selector}] ${await page.evaluate(
        (s) =>
          [...document.querySelectorAll(s)]
            .slice(0, 12)
            .map(
              (e) =>
                `${e.tagName.toLowerCase()}${e.className === '' ? '' : `.${String(e.className).split(' ')[0] ?? ''}`}`,
            )
            .join(','),
        selector,
      )}`,
    );
  };
  await run('ts-list', info('[tabindex]'), ts);
  await run('ts-no-main-tabindex', removeAttr('main[tabindex]'), ts);
  await run('ts-no-h1-tabindex', removeAttr('h1[tabindex]'), ts);
  await run('ts-no-tabindex-0', removeAttr('[tabindex="0"]'), ts);
  await run('ts-no-tabindex-any', removeAttr('[tabindex]'), ts);
  await run('ts-no-select-input', removeAll('input, select, textarea'), ts);
  await run('ts-no-summary', removeAll('summary'), ts);
  await run('ts-no-pre', removeAll('pre'), ts);
  expect(outcome.join('\n')).toBe('PRINT');
});
