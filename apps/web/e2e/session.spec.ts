// A lost session (design §5, review round 1 of card v0.2-11): with unsaved work the page stays, the
// text stays, the message and a sign-in link in a new tab are shown, and nothing navigates or
// prompts; without unsaved work the application leaves for the sign-in page. The timing of a slow
// but healthy upload is a unit test (src/lib/upload.test.ts) and, over a real connection in every
// engine, e2e/upload-network.spec.ts: a Playwright `route` never fires the XHR upload events.
import { expect, test, type Page } from '@playwright/test';

import { IDS, mockApi } from './api.ts';
import { applyTheme, cursorInSection, expectNoAxeViolations, watchPage } from './helpers.ts';

const EDIT = `/articles/${IDS.article}/edit`;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function openEditor(page: Page) {
  await applyTheme(page, 'light');
  const watch = watchPage(page);
  const api = await mockApi(page);
  // a navigation to the sign-in page, or a `beforeunload` prompt, must be visible to the test
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(EDIT);
  const editor = page.getByTestId('source-editor');
  await expect(editor).toBeVisible();
  return { watch, api, editor, dialogs };
}

test.describe('401 while the editor has unsaved text', () => {
  test('keeps the page and the text, shows the message and a sign-in link, and saves after signing in', async ({
    page,
  }) => {
    const { api, editor, dialogs } = await openEditor(page);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nText that must survive.');

    api.state.sessionLost = true;
    await page.keyboard.press('Control+s');
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    const saveDialog = page.getByRole('dialog', { name: 'Save changes' });
    // the dialog says what happened and offers the sign-in link, which opens in a new tab
    const alert = saveDialog.getByRole('alert');
    await expect(alert).toContainText('Your session ended. Sign in again.');
    const link = saveDialog.getByRole('link', { name: /^Sign in/ });
    // `reauth`: the sign-in tab opens beside unsaved work and must not open the application twice;
    // `next`: the page that was open (the editor), as a safe in-app address
    await expect(link).toHaveAttribute('href', /^\/login\?reauth=1&next=%2Farticles%2F/);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);

    // no navigation, no bare "leave this page" prompt, the text is still there
    await page.waitForTimeout(500);
    expect(page.url()).toContain(EDIT);
    expect(dialogs).toEqual([]);
    await expect(editor).toContainText('Text that must survive.');

    // back in the editor: the page-level message is shown too, and it is accessible
    await saveDialog.getByRole('button', { name: 'Keep editing' }).first().click();
    const notice = page.getByTestId('session-ended');
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('alert')).toContainText('Your session ended. Sign in again.');
    await expect(notice.getByRole('link', { name: /Sign in/ })).toHaveAttribute('target', '_blank');
    await expect(editor).toContainText('Text that must survive.');
    await expectNoAxeViolations(page);

    // still signed out: "I signed in" says so and keeps everything
    await notice.getByRole('button', { name: 'I signed in' }).click();
    await expect(notice).toContainText('Couldn’t confirm that you are signed in');
    await expect(editor).toContainText('Text that must survive.');

    // signed in again in the other tab: confirmed here, with a fresh CSRF token, and saving works
    api.signIn();
    await notice.getByRole('button', { name: 'I signed in' }).click();
    await expect(notice).toBeHidden();
    await page.keyboard.press('Control+s');
    await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toContainText(/Saved/);
    const writes = api.calls.filter((c) => c.method === 'PATCH' && !c.search.includes('dry_run'));
    expect(writes.at(-1)?.headers['x-csrf-token']).toBe('csrf-e2e-2');
    expect(writes.at(-1)?.body).toContain('Text that must survive.');
    expect(dialogs).toEqual([]);
  });

  test('coming back to the tab after signing in elsewhere confirms by itself', async ({ page }) => {
    const { api, editor } = await openEditor(page);
    await editor.click();
    await page.keyboard.type('Typed before the session ended. ');
    api.state.sessionLost = true;
    await page.keyboard.press('Control+s');
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: 'Keep editing' })
      .first()
      .click();
    const notice = page.getByTestId('session-ended');
    await expect(notice).toBeVisible();
    api.signIn();
    // returning to the tab: the window gets focus again
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await expect(notice).toBeHidden();
    await expect(editor).toContainText('Typed before the session ended.');
  });
});

test.describe('401 during an upload', () => {
  test('keeps the dialog, offers the sign-in link, and Retry works after signing in', async ({
    page,
  }) => {
    const { api, dialogs } = await openEditor(page);
    await cursorInSection(page);
    await page.getByRole('button', { name: 'Upload media' }).click();
    const dialog = page.getByRole('dialog', { name: 'Upload media' });
    api.state.sessionLost = true;
    await dialog
      .getByLabel('Media file')
      .setInputFiles({ name: 'chart.png', mimeType: 'image/png', buffer: PNG });

    const alert = dialog.getByRole('alert');
    await expect(alert).toContainText('Your session ended. Sign in again, then retry.');
    const link = dialog.getByRole('link', { name: /^Sign in/ });
    await expect(link).toHaveAttribute('href', /^\/login\?reauth=1&next=%2Farticles%2F/);
    await expect(link).toHaveAttribute('target', '_blank');
    await page.waitForTimeout(400);
    expect(page.url()).toContain(EDIT);
    expect(dialogs).toEqual([]);
    await expectNoAxeViolations(page);

    api.signIn();
    await dialog.getByRole('button', { name: /Retry upload/ }).click();
    await expect(dialog.getByLabel(/Alternative text/)).toBeVisible();
    const posts = api.calls.filter((c) => c.method === 'POST' && c.path === '/media');
    expect(posts).toHaveLength(2);
    // the retry uses the new CSRF token and the same idempotency key
    expect(posts[1]?.headers['x-csrf-token']).toBe('csrf-e2e-2');
    expect(posts[1]?.headers['idempotency-key']).toBe(posts[0]?.headers['idempotency-key']);
  });
});

test.describe('401 with nothing to lose', () => {
  // The sign-in address names the page that was open (`next`), so signing in again returns to it.
  const signIn = /\/login(\?|$)/;

  test('leaves for the sign-in page', async ({ page }) => {
    await page.route(signIn, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Sign in</title>' }),
    );
    const api = await mockApi(page);
    api.state.sessionLost = true;
    await page.goto('/library');
    await expect(page).toHaveURL(/\/login\?next=%2Flibrary$/);
  });

  test('an unmodified editor leaves for the sign-in page too', async ({ page }) => {
    await page.route(signIn, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Sign in</title>' }),
    );
    const { api } = await openEditor(page);
    api.state.sessionLost = true;
    await cursorInSection(page);
    await page.getByRole('button', { name: 'Upload media' }).click();
    // nothing typed, nothing uploaded: opening a dialog loses nothing, so a read ends the session
    await page.reload();
    await expect(page).toHaveURL(/\/login\?next=%2Farticles%2F[^&]+%2Fedit$/);
  });
});
