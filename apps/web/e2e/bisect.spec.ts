// TEMPORARY: runs every axe rule alone on the article screen in Firefox to find the ones that crash it.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { IDS, mockApi } from './api.ts';

test.describe.configure({ timeout: 280000 });

const RULES =
  `area-alt aria-allowed-attr aria-allowed-role aria-braille-equivalent aria-command-name aria-conditional-attr aria-deprecated-role aria-dialog-name aria-hidden-body aria-hidden-focus aria-input-field-name aria-meter-name aria-progressbar-name aria-prohibited-attr aria-required-attr aria-required-children aria-required-parent aria-roledescription aria-roles aria-text aria-toggle-field-name aria-tooltip-name aria-treeitem-name aria-valid-attr-value aria-valid-attr autocomplete-valid avoid-inline-spacing blink button-name bypass color-contrast definition-list dlitem document-title duplicate-id-active duplicate-id-aria duplicate-id empty-heading focus-order-semantics form-field-multiple-labels frame-focusable-content frame-title-unique frame-title html-has-lang html-lang-valid html-xml-lang-mismatch image-alt input-button-name input-image-alt label-title-only label landmark-one-main link-in-text-block link-name list listitem marquee meta-refresh meta-viewport nested-interactive no-autoplay-audio object-alt p-as-heading page-has-heading-one presentation-role-conflict region role-img-alt scope-attr scrollable-region-focusable select-name server-side-image-map skip-link summary-name svg-img-alt tabindex table-duplicate-name table-fake-caption target-size td-has-header td-headers-attr th-has-data-cells valid-lang video-caption`.split(
    ' ',
  );

test('every axe rule alone on firefox', async ({ browser, browserName }) => {
  test.skip(browserName !== 'firefox', 'firefox only');
  const crashed: string[] = [];
  const ok: string[] = [];
  for (const rule of RULES) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await mockApi(page);
    await page.goto(`/articles/${IDS.article}`);
    await expect(page.getByText('Image unavailable.')).toBeVisible();
    await page.waitForLoadState('networkidle');
    try {
      await new AxeBuilder({ page }).options({ runOnly: [rule] }).analyze();
      ok.push(rule);
    } catch (error) {
      const text = String(error);
      crashed.push(`${rule}${text.includes('crashed') ? '' : ` (${text.slice(0, 40)})`}`);
    }
    await context.close();
  }
  expect(`CRASHED: ${crashed.join(', ')}\nOK: ${String(ok.length)}`).toBe('PRINT');
});
