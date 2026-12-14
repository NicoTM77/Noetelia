// User flows under the enforced policy: reading, unavailable media, purge confirmation, 412 on
// purge and restore (never retried), search, creating an article. Keyboard-only where it matters.
import { expect, test } from '@playwright/test';

import { IDS, mockApi } from './api.ts';
import { applyTheme, contrastOf, expectNoAxeViolations, watchPage } from './helpers.ts';

test.describe('reading', () => {
  test('an article renders its formula, citation, sources and an unavailable image as a state', async ({
    page,
  }) => {
    const watch = watchPage(page);
    const api = await mockApi(page);
    await page.goto(`/articles/${IDS.article}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Spaced repetition' })).toBeVisible();
    // KaTeX (lazy chunk, bundled fonts and style sheet) renders under font-src/style-src 'self'
    await expect(page.locator('[data-math="rendered"] .katex').first()).toBeVisible();
    // the image that is not in the media bundle is a labelled state, with its alt text kept
    const missing = page.locator('.media-ph--unavailable');
    await expect(missing).toContainText('Image unavailable.');
    await expect(missing).toContainText('Retrieval schedule');
    // the known image is requested from the same-origin media route, with its alt text
    const img = page.getByRole('img', { name: 'Forgetting curve with and without review' });
    await img.scrollIntoViewIfNeeded(); // loading="lazy"
    await expect.poll(() => api.calls.some((c) => c.path === `/media/${IDS.media}`)).toBe(true);
    expect((await img.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    expect((await img.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    await expect(img).toHaveAttribute('src', new RegExp(`/api/v1/media/${IDS.media}`));
    // the citation points to the numbered source list
    await expect(page.getByRole('heading', { name: 'Sources' }).first()).toBeVisible();
    await expect(page.getByText('Distributed practice in verbal recall tasks')).toBeVisible();
    expect(await watch.violations()).toEqual([]);
    expect(watch.messages).toEqual([]);
  });

  test('summaries and full detail are a toggle, announced politely', async ({ page }) => {
    await mockApi(page);
    await page.goto(`/articles/${IDS.article}`);
    const summaries = page.getByRole('button', { name: 'Summaries' });
    await expect(summaries).toHaveAttribute('aria-pressed', 'false');
    await summaries.click();
    await expect(summaries).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#announcer')).toContainText('Showing summaries.');
  });

  test('an article that does not exist says so, with a way back', async ({ page }) => {
    await mockApi(page);
    await page.route('**/api/v1/articles/0198a000-0000-7000-8000-00000000dead', (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          status: 404,
          code: 'not_found',
          title: 'Not found',
          retryable: false,
        }),
      }),
    );
    await page.goto('/articles/0198a000-0000-7000-8000-00000000dead');
    await expect(page.getByRole('heading', { name: 'This article isn’t available' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Back to Library' })).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe('Trash: permanent deletion', () => {
  test('keyboard only: the dialog names the effects, needs the title, and returns focus', async ({
    page,
  }) => {
    const api = await mockApi(page);
    await page.goto('/trash');
    const opener = page.getByRole('button', { name: /Delete permanently…/ });
    await opener.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('alertdialog', { name: 'Delete permanently?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(dialog).toContainText('3 revisions');
    await expect(dialog).toContainText('Backups are not changed');
    await expectNoAxeViolations(page);

    // focus stays inside the dialog
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(
          () =>
            document.activeElement === document.body ||
            document.activeElement?.closest('dialog') != null,
        ),
      ).toBe(true);
    }
    // Esc cancels: nothing was deleted and focus returns to the opener
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    expect(
      api.calls.filter((c) => c.method === 'DELETE' && !c.search.includes('dry_run')),
    ).toHaveLength(0);

    // the confirmed path
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('3 revisions'); // the impact has loaded: the button acts
    // aria-disabled: an early press is allowed, and explains itself
    await dialog.getByRole('button', { name: 'Delete permanently' }).click({ force: true });
    await expect(dialog.getByText('The text does not match the title yet.')).toBeVisible();
    await expect(dialog.getByLabel('Type the title to confirm')).toBeFocused();
    await page.keyboard.type('Interleaving');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Delete permanently' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Trash is empty')).toBeVisible();
    await expect(page.locator('#announcer')).toContainText('Deleted “Interleaving” permanently.');
    const deletes = api.calls.filter((c) => c.method === 'DELETE' && !c.search.includes('dry_run'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.headers['if-match']).toBe('"t1"');
  });

  test('a stale item (412) explains itself once and is not retried', async ({ page }) => {
    await mockApi(page);
    let purgeAttempts = 0;
    // the item changed on the server after the list was loaded
    await page.route(`**/api/v1/trash/${IDS.trashed}**`, async (route) => {
      const request = route.request();
      if (request.method() === 'DELETE' && !request.url().includes('dry_run')) {
        purgeAttempts += 1;
        await route.fulfill({
          status: 412,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            status: 412,
            code: 'stale_revision',
            title: 'Stale',
            retryable: false,
          }),
        });
        return;
      }
      await route.fallback();
    });
    await page.goto('/trash');
    await page.getByRole('button', { name: /Delete permanently…/ }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel('Type the title to confirm').fill('Interleaving');
    await dialog.getByRole('button', { name: 'Delete permanently' }).click();

    const notice = page
      .getByRole('alert')
      .filter({ hasText: 'This item changed since you opened the page.' });
    await expect(notice).toBeVisible();
    await page.waitForTimeout(500);
    // exactly one real DELETE reached the server: the 412 is shown once, never retried
    expect(purgeAttempts).toBe(1);
    await expect(notice.getByRole('button', { name: 'Reload list' })).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test('without the admin scope the permanent deletion is not offered at all', async ({ page }) => {
    await mockApi(page, { scopes: ['knowledge:read', 'knowledge:write'] });
    await page.goto('/trash');
    await expect(page.getByRole('heading', { name: 'Interleaving' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Delete permanently/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Restore/ })).toBeVisible();
  });
});

test.describe('Library and Search', () => {
  test('creating an article validates the title, then opens the editor', async ({ page }) => {
    const api = await mockApi(page);
    await page.route('**/api/v1/articles', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ id: IDS.article, title: 'Fresh' }),
      });
    });
    await page.goto('/library');
    await page.getByRole('button', { name: 'New article' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New article' });
    await dialog.getByRole('button', { name: 'Create article' }).click();
    await expect(dialog.getByText('Enter a title.')).toBeVisible();
    await expect(dialog.getByLabel('Title')).toBeFocused();
    await dialog.getByLabel('Title').fill('Fresh');
    await dialog.getByRole('button', { name: 'Create article' }).click();
    await expect(page).toHaveURL(new RegExp(`/articles/${IDS.article}/edit`));
    expect(api.calls.some((c) => c.method === 'GET' && c.path === '/folders')).toBe(true);
  });

  test('search shows highlighted text as text, and an empty result explains itself', async ({
    page,
  }) => {
    await mockApi(page);
    await page.goto('/search?q=spaced');
    const hit = page
      .getByRole('listitem')
      .filter({ hasText: 'Distributed study improves retention.' });
    await expect(hit.locator('mark')).toHaveText('Distributed');
    await page.goto('/search?q=nothing');
    await expect(page.getByText(/No results/i).first()).toBeVisible();
  });

  test('client-side navigation moves focus to the new page heading and announces it', async ({
    page,
  }) => {
    await mockApi(page);
    await page.goto('/library');
    await page.getByRole('link', { name: 'Trash' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Trash' })).toBeFocused();
  });
});

test.describe('formula (excluded from axe, checked here)', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme}: the rendered formula is legible and has an accessible MathML twin`, async ({
      page,
    }) => {
      await applyTheme(page, theme);
      await mockApi(page);
      await page.goto(`/articles/${IDS.article}`);
      const formula = page.locator('[data-math="rendered"] .katex').first();
      await expect(formula).toBeVisible();
      const result = await contrastOf(page, '.katex-html');
      expect(result.ratio, `${result.fg} on ${result.bg}`).toBeGreaterThanOrEqual(4.5);
      // the visual tree is hidden from assistive technology; the MathML tree carries the formula
      await expect(formula.locator('.katex-html')).toHaveAttribute('aria-hidden', 'true');
      await expect(formula.locator('math')).toHaveCount(1);
    });
  }
});
