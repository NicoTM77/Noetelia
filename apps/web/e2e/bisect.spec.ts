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
  const ts = (b: AxeBuilder): AxeBuilder => b.options({ runOnly: ['target-size'] });
  await run('ts-plain', none, ts);
  await run('ts-no-header', removeAll('header'), ts);
  await run('ts-no-nav', removeAll('nav'), ts);
  await run('ts-no-aside', removeAll('aside'), ts);
  await run('ts-no-main-links', removeAll('main a'), ts);
  await run('ts-no-sup', removeAll('sup'), ts);
  await run('ts-no-buttons', removeAll('button'), ts);
  await run('ts-no-details', removeAll('details'), ts);
  await run('ts-no-links-at-all', removeAll('a'), ts);
  await run('ts-no-inputs', removeAll('input, select, textarea, summary, [tabindex]'), ts);
  await run('ts-no-main', removeAll('main'), ts);
  await run('ts-body-only-header', removeAll('main, footer'), ts);
  expect(outcome.join('\n')).toBe('PRINT');
});
