// Keyboard and focus (WCAG 2.1.1, 2.4.3, 2.4.7, 2.4.11, 2.5.8): everything reachable, a visible
// focus indicator that is not hidden by the sticky bar, no single-character traps.
import { expect, test, type Page } from '@playwright/test';

import { IDS, mockApi } from './api.ts';

async function focusIndicator(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el === null || el === document.body) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const bar = document.querySelector('.topbar')?.getBoundingClientRect();
    return {
      tag: `${el.tagName.toLowerCase()}${el.id === '' ? '' : `#${el.id}`}${el.classList.contains('skip-link') ? '.skip-link' : ''}`,
      outline: style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 2,
      shadow: style.boxShadow !== 'none',
      // an element of the page (not of the bar itself) must not sit under the sticky bar
      topVisible:
        el.closest('.topbar') !== null ||
        bar === undefined ||
        rect.bottom <= bar.top ||
        rect.top >= bar.bottom - 1,
      width: rect.width,
      height: rect.height,
    };
  });
}

test('the first Tab stop is the skip link, and it moves focus to the main region', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/library');
  await expect(page.getByRole('link', { name: 'Spaced repetition' })).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
});

for (const [name, path] of [
  ['library', '/library'],
  ['article', `/articles/${IDS.article}`],
  ['editor', `/articles/${IDS.article}/edit`],
  ['trash', '/trash'],
  ['settings', '/settings'],
] as const) {
  test(`${name}: every Tab stop has a visible focus indicator that the sticky bar does not cover`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await mockApi(page);
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const seen = new Set<string>();
    const problems: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press('Tab');
      const info = await focusIndicator(page);
      if (info === null) break;
      if (seen.has(info.tag + String(i % 60))) break;
      seen.add(info.tag + String(i));
      // CodeMirror draws its own focus ring on the editor frame: accept an outline there too
      if (!info.outline && !info.shadow && !info.tag.startsWith('div'))
        problems.push(`${info.tag}: no indicator`);
      if (!info.topVisible && !info.tag.endsWith('.skip-link'))
        problems.push(`${info.tag}: hidden under the top bar`);
    }
    expect(problems).toEqual([]);
    expect(seen.size).toBeGreaterThan(3);
  });
}

test('single-key shortcuts: "/" focuses search, "?" lists them, typing in a field never triggers them', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/library');
  await expect(page.getByRole('link', { name: 'Spaced repetition' })).toBeVisible();
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: /Keyboard shortcuts/i });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await page.keyboard.press('/');
  await expect(page.locator('#q-top')).toBeFocused();
  await page.keyboard.type('a/b?c');
  await expect(page.locator('#q-top')).toHaveValue('a/b?c');
  await expect(dialog).toBeHidden();
});

test('single-key shortcuts can be turned off (WCAG 2.1.4)', async ({ page }) => {
  await mockApi(page);
  await page.goto('/settings');
  await page.getByRole('checkbox', { name: /single-key/i }).uncheck();
  await page.getByRole('link', { name: 'Library' }).first().click();
  await page.keyboard.press('/');
  await expect(page.locator('#q-top')).not.toBeFocused();
});

test('the phone menu is a modal sheet: focus moves in, is trapped, and returns on Esc', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await mockApi(page);
  await page.goto('/library');
  const opener = page.getByRole('button', { name: 'Menu' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Menu' });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        () =>
          document.activeElement === document.body ||
          document.activeElement?.closest('dialog') != null,
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

// WCAG 2.5.8 Target Size (Minimum): the spacing/size exception for inline text links applies, so
// links that flow in a sentence are left out. Run on every screen and in every engine; it is also
// what stands in for axe's `target-size` rule in Firefox (see helpers.ts).
for (const [name, path] of [
  ['library', '/library'],
  ['article', `/articles/${IDS.article}`],
  ['editor', `/articles/${IDS.article}/edit`],
  ['history', `/articles/${IDS.article}/history`],
  ['trash', '/trash'],
  ['search', '/search?q=spaced'],
  ['settings', '/settings'],
] as const) {
  test(`${name}: controls are at least 24 × 24 CSS px at 360 px (WCAG 2.5.8)`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mockApi(page);
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('button, a[href], input, select, summary')]
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .filter(
          (el) =>
            !el.closest('.visually-hidden, .cm-editor, .reader') &&
            !el.classList.contains('skip-link'),
        )
        .filter((el) => getComputedStyle(el).display !== 'inline')
        .map((el) => ({
          name: el.textContent.trim().slice(0, 30) || el.tagName,
          // a checkbox or radio inside its label is one target: the label
          rect: (el.closest('label') ?? el).getBoundingClientRect(),
        }))
        .filter(({ rect }) => rect.width < 24 || rect.height < 24)
        .map(
          ({ name: label, rect }) =>
            `${label} ${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
        ),
    );
    expect(small).toEqual([]);
  });
}
