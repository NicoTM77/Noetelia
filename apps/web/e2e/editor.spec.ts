// The editor under the enforced policy (the interaction test of the v0.2-1 handoff, SECURITY.md
// §4.3.4): CodeMirror in the light DOM with the response nonce, a static style sheet, theme
// switching by variable values only. Plus its contrast, keyboard behaviour, live preview, save,
// 412 handling and the media upload failure paths.
import { expect, test, type Page } from '@playwright/test';

import { IDS, mockApi } from './api.ts';
import {
  applyTheme,
  contrastOf,
  cursorInSection,
  expectNoAxeViolations,
  watchPage,
} from './helpers.ts';

const EDIT = `/articles/${IDS.article}/edit`;

async function openEditor(page: Page, theme: 'light' | 'dark' = 'light') {
  await applyTheme(page, theme);
  const watch = watchPage(page);
  const api = await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(EDIT);
  const editor = page.getByTestId('source-editor');
  await expect(editor).toBeVisible();
  return { watch, api, editor };
}

test.describe('CodeMirror under the enforced policy', () => {
  test('mounts in the light DOM with the response nonce, is styled, and causes no CSP violation', async ({
    page,
  }) => {
    const { watch, editor } = await openEditor(page);
    // The nonce reaches CodeMirror (`EditorView.cspNonce`) from the document's own meta element.
    // Browsers hide the `nonce` attribute value after parsing; the `nonce` property keeps it.
    const nonce = await page.evaluate(
      () => document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce,
    );
    expect(nonce).toBeTruthy();
    const styled = await page.evaluate((n) => {
      const sheets = [...document.querySelectorAll('style')];
      return { count: sheets.length, allNonced: sheets.every((s) => s.nonce === n) };
    }, nonce);
    expect(styled.count).toBeGreaterThan(0);
    expect(styled.allNonced).toBe(true);
    // the theme classes were applied: line numbers are present and the editor has its own font
    await expect(page.locator('.cm-lineNumbers')).toBeVisible();
    const font = await editor.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(font.toLowerCase()).toMatch(/mono|courier|menlo|consolas/);
    expect(await watch.violations()).toEqual([]);
    expect(watch.messages).toEqual([]);
  });

  test('typing, undo, find, autocomplete and the keyboard shortcuts work', async ({ page }) => {
    const { watch, editor } = await openEditor(page);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n# New section\n\nTyped text.');
    await expect(editor).toContainText('Typed text.');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    // find: Ctrl+F opens the CodeMirror panel, which is styled by the same variables
    await page.keyboard.press('Control+f');
    const panel = page.locator('.cm-search');
    await expect(panel).toBeVisible();
    await page.keyboard.type('retention');
    await expect(page.locator('.cm-searchMatch').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // autocomplete of directives: type "::", pick the first suggestion with Enter
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n::im');
    await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(editor).toContainText('::image');
    expect(await watch.violations()).toEqual([]);
  });

  test('the theme switches by variable values: no new style element, no violation', async ({
    page,
  }) => {
    const { watch, editor } = await openEditor(page, 'light');
    const before = await page.evaluate(() => document.querySelectorAll('style').length);
    const lightBg = await editor.evaluate(
      (el) => getComputedStyle(el.closest('.cm-editor') ?? el).backgroundColor,
    );
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
    });
    const darkBg = await editor.evaluate(
      (el) => getComputedStyle(el.closest('.cm-editor') ?? el).backgroundColor,
    );
    expect(darkBg).not.toBe(lightBg);
    expect(await page.evaluate(() => document.querySelectorAll('style').length)).toBe(before);
    expect(await watch.violations()).toEqual([]);
  });

  test('a hostile article is edited as text and never executes', async ({ page }) => {
    const { api, editor, watch } = await openEditor(page);
    api.state.source = '# x\n\n<img src=x onerror="window.__pwn=1"><script>window.__pwn=2</script>';
    await page.reload();
    await expect(editor).toContainText('<script>');
    await page
      .getByRole('tab', { name: 'Preview' })
      .or(page.getByTestId('source-editor'))
      .first()
      .waitFor();
    expect(
      await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn),
    ).toBeUndefined();
    expect(await watch.violations()).toEqual([]);
  });
});

test.describe('editor contrast (computed from what is rendered)', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme}: text, gutter, syntax colours, selection and search matches are legible`, async ({
      page,
    }) => {
      const { editor } = await openEditor(page, theme);
      await editor.click();
      // text (4.5:1)
      const text = await contrastOf(page, '.cm-line');
      expect(text.ratio, `editor text ${text.fg} on ${text.bg}`).toBeGreaterThanOrEqual(4.5);
      const gutter = await contrastOf(page, '.cm-gutterElement:not([style*="height: 0"])');
      expect(gutter.ratio, `gutter ${gutter.fg} on ${gutter.bg}`).toBeGreaterThanOrEqual(4.5);
      // a heading line and a directive are coloured: each of those spans must be legible too
      for (const selector of ['.cm-nt-heading', '.cm-nt-directive', '.cm-nt-marker']) {
        if ((await page.locator(selector).count()) === 0) continue;
        const result = await contrastOf(page, selector);
        expect(result.ratio, `${selector} ${result.fg} on ${result.bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
      // search matches: rule M-1, matched text is editor.fg on the match background (4.5:1)
      await page.keyboard.press('Control+f');
      await page.keyboard.type('retention');
      await expect(page.locator('.cm-searchMatch').first()).toBeVisible();
      const match = await contrastOf(page, '.cm-searchMatch');
      expect(match.ratio, `match ${match.fg} on ${match.bg}`).toBeGreaterThanOrEqual(4.5);
      const selected = page.locator('.cm-searchMatch-selected');
      if ((await selected.count()) > 0) {
        const active = await contrastOf(page, '.cm-searchMatch-selected');
        expect(active.ratio, `active match ${active.fg} on ${active.bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
      // the search panel controls (they are CodeMirror's, styled by the tokens)
      const panelText = await contrastOf(page, '.cm-search label');
      expect(
        panelText.ratio,
        `panel label ${panelText.fg} on ${panelText.bg}`,
      ).toBeGreaterThanOrEqual(4.5);
      await expectNoAxeViolations(page);
    });
  }
});

test.describe('live preview and problems', () => {
  test('the preview follows typing; an error is located and listed without blocking typing', async ({
    page,
  }) => {
    const { editor } = await openEditor(page);
    await expect(
      page.locator('.editor-preview').getByText('Testing yourself is a learning event'),
    ).toBeVisible();
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nA brand new paragraph.');
    await expect(page.locator('.editor-preview')).toContainText('A brand new paragraph.');

    // a malformed directive: listed with its line, underlined in the text, and the preview keeps the last good version
    await page.keyboard.type('\n\n::image{media=oops}');
    const problems = page.locator('.problems');
    await expect(problems.getByRole('status')).toContainText(/problem/);
    await expect(problems.getByRole('button').first()).toContainText(/line [0-9]+/i);
    await expect(page.locator('.cm-problem').first()).toBeVisible();
    await expect(page.locator('.editor-preview')).toContainText('A brand new paragraph.');
    // jumping to the problem moves the caret into the editor
    await problems.getByRole('button').first().click();
    await expect(editor).toBeFocused();
  });

  test('below 1024 px the panels are tabs with arrow-key navigation', async ({ page }) => {
    await openEditor(page);
    await page.setViewportSize({ width: 768, height: 900 });
    const write = page.getByRole('tab', { name: 'Write' });
    await expect(write).toHaveAttribute('aria-selected', 'true');
    await write.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Preview' })).toBeFocused();
    await expect(page.getByRole('tab', { name: 'Preview' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('End');
    await expect(page.getByRole('tab', { name: 'Outline' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('tab', { name: 'Write' })).toBeFocused();
    await expect(page.getByTestId('source-editor')).toBeVisible();
  });
});

test.describe('saving and 412', () => {
  test('save sends the whole document with If-Match, then reports it', async ({ page }) => {
    const { api, editor } = await openEditor(page);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nOne more line.');
    await expect(page.getByTestId('editor-status')).toContainText('Unsaved changes');
    await page.keyboard.press('Control+s');
    const dialog = page.getByRole('dialog', { name: 'Save changes' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toContainText(/Saved/);
    const patches = api.calls.filter((c) => c.method === 'PATCH' && !c.search.includes('dry_run'));
    expect(patches).toHaveLength(1);
    expect(patches[0]?.headers['if-match']).toBe('"rev-1"');
    expect(patches[0]?.headers['x-csrf-token']).toBe('csrf-e2e');
    expect(patches[0]?.body).toContain('One more line.');
  });

  test('a stale revision (412) keeps the text, offers the choices, and is never retried', async ({
    page,
  }) => {
    const { api, editor } = await openEditor(page);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nMy unsaved paragraph.');
    // somebody else saved in the meantime
    api.state.revision = 'rev-2';
    await page.keyboard.press('Control+s');
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: 'Save', exact: true })
      .click();

    const banner = page.getByRole('alert').filter({ hasText: /changed|newer/i });
    await expect(banner).toBeVisible();
    await expect(banner.getByRole('button')).toHaveCount(3);
    // the user's text is still in the editor
    await expect(editor).toContainText('My unsaved paragraph.');
    await page.waitForTimeout(400);
    const attempts = api.calls.filter((c) => c.method === 'PATCH');
    // one attempt (the dry run that carries If-Match) and no second one
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.search).toContain('dry_run=true');
    await expectNoAxeViolations(page);
  });
});

test.describe('upload failure', () => {
  for (const [failure, text] of [
    ['timeout', 'Upload failed: the connection timed out.'],
    ['expired', 'Upload failed: the upload expired before it was finished.'],
  ] as const) {
    test(`a ${failure} is announced as an alert and Retry upload works`, async ({ page }) => {
      const { api } = await openEditor(page);
      api.state.uploadFailures.push(failure);
      await cursorInSection(page);
      await page.getByRole('button', { name: 'Upload media' }).click();
      const dialog = page.getByRole('dialog', { name: 'Upload media' });
      await dialog.getByLabel('Media file').setInputFiles({
        name: 'chart.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
          'base64',
        ),
      });
      const alert = dialog.getByRole('alert');
      await expect(alert).toContainText(text);
      // not colour alone, and reachable by keyboard
      const retry = dialog.getByRole('button', { name: /Retry upload/ });
      await expect(retry).toBeVisible();
      expect(api.count('POST', '/media')).toBe(1);
      await page.waitForTimeout(300);
      expect(api.count('POST', '/media')).toBe(1);
      await expectNoAxeViolations(page);

      await retry.focus();
      await page.keyboard.press('Enter');
      await expect(dialog.getByLabel(/Alternative text/)).toBeVisible();
      expect(api.count('POST', '/media')).toBe(2);
      // the retry reused the idempotency key of the first attempt
      const posts = api.calls.filter((c) => c.method === 'POST' && c.path === '/media');
      expect(posts[1]?.headers['idempotency-key']).toBe(posts[0]?.headers['idempotency-key']);

      await dialog.getByLabel(/Alternative text/).fill('A chart');
      await dialog.getByRole('button', { name: /Insert media/ }).click();
      await expect(page.getByTestId('source-editor')).toContainText(
        `::image{media=${IDS.uploaded} alt="A chart"}`,
      );
    });
  }
});
