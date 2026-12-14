// TEMPORARY: finds which axe rule crashes the Firefox content process on the article screen.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { IDS, mockApi } from './api.ts';

test.describe.configure({ timeout: 240000 });
test('bisect axe on firefox', async ({ browser, browserName }) => {
  test.skip(browserName !== 'firefox', 'firefox only');
  test.slow();
  const rules = [
    'color-contrast',
    'aria-allowed-attr',
    'aria-hidden-focus',
    'aria-required-children',
    'aria-roles',
    'image-alt',
    'link-name',
    'list',
    'listitem',
    'heading-order',
    'landmark-one-main',
    'region',
    'scrollable-region-focusable',
    'target-size',
    'nested-interactive',
    'label',
    'duplicate-id',
    'page-has-heading-one',
    'bypass',
    'html-has-lang',
    'document-title',
    'role-img-alt',
    'presentation-role-conflict',
    'p-as-heading',
    'definition-list',
    'dlitem',
    'empty-heading',
    'focus-order-semantics',
    'frame-title',
    'landmark-unique',
    'meta-viewport',
    'tabindex',
  ];
  const outcome: string[] = [];
  const run = async (name: string, configure: (b: AxeBuilder) => AxeBuilder) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await mockApi(page);
    await page.goto(`/articles/${IDS.article}`);
    await page.waitForLoadState('networkidle');
    try {
      const result = await configure(new AxeBuilder({ page }).exclude('.katex')).analyze();
      outcome.push(`${name}: ok (${String(result.violations.length)} violations)`);
    } catch (error) {
      outcome.push(`${name}: CRASH ${String(error).slice(0, 60)}`);
    }
    await context.close();
  };
  await run('all', (b) => b);
  for (const rule of rules) await run(rule, (b) => b.options({ runOnly: [rule] }));
  await run('no-img', (b) => b.exclude('img'));
  await run('no-pre', (b) => b.exclude('pre'));
  await run('no-main', (b) => b.exclude('main'));
  await run('no-aside', (b) => b.exclude('aside'));
  await run('header-only', (b) => b.include('header'));
  expect(outcome.join('\n')).toBe('PRINT');
});
