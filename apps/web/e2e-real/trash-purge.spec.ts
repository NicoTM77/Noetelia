// Card t_999331b7 against the REAL deployment (built server, PostgreSQL 18; see playwright.real
// config): the owner finds and uses "Delete permanently…" for a trashed article.
//
// The real `/auth/session` answer carries no principal (the interactive owner session holds every
// scope, API_SPECIFICATION.md §4.2 R3), so this is what proves the offer works outside the mocked
// API: sign in as the owner -> create an article -> Move to Trash -> Trash offers "Delete
// permanently…" -> the dialog needs the typed title (a wrong title deletes nothing) -> confirm ->
// the row is gone, the server no longer lists or serves the article.
//
// Named to run after first-run (which expects an empty deployment); the test builds its own data.
import { expect, test, type Page, type Request } from '@playwright/test';

const PASSWORD = process.env['REAL_E2E_PASSWORD'] ?? 'Noetelia-first-run-e2e-2026';
const TITLE = 'Purge check';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/library$/);
}

test('the owner trashes an article, finds Delete permanently…, confirms by typing the title, and it is gone', async ({
  page,
}) => {
  const apiDeletes: Request[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE' && new URL(request.url()).pathname.startsWith('/api/v1/')) {
      apiDeletes.push(request);
    }
  });
  const purges = (): Request[] =>
    apiDeletes.filter((r) => new URL(r.url()).pathname.startsWith('/api/v1/trash/'));
  let articleId = '';

  await test.step('the real session answer has no principal, yet it is an owner session', async () => {
    await signIn(page);
    const answer = await page.request.get('/api/v1/auth/session');
    expect(answer.status()).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(body['principal']).toBeUndefined();
    expect(typeof body['csrf_token']).toBe('string');
  });

  await test.step('create an article with visible controls and move it to Trash', async () => {
    await page.getByTestId('new-folder').click();
    const folder = page.getByTestId('dlg-new-folder');
    await folder.getByLabel('Folder name').fill('Purge');
    await folder.getByRole('button', { name: 'Create folder', exact: true }).click();
    await expect(folder).toBeHidden();
    await page.getByTestId('new-article').first().click();
    const dialog = page.getByRole('dialog', { name: 'New article' });
    await dialog.getByLabel('Folder').selectOption({ label: 'Purge' });
    await dialog.getByLabel('Title').fill(TITLE);
    await dialog.getByRole('button', { name: 'Create article' }).click();
    await expect(page).toHaveURL(/\/articles\/[^/]+\/edit$/);
    articleId = new URL(page.url()).pathname.split('/')[2] ?? '';
    expect(articleId).not.toBe('');

    await page.goto(`/articles/${articleId}`);
    await page.getByRole('button', { name: 'Move to Trash…' }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByLabel('Reason').fill('Checking permanent deletion');
    await confirm.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/library\?folder=/);
  });

  const opener = page.getByRole('button', { name: /Delete permanently…/ });
  const row = page.getByRole('listitem').filter({ hasText: TITLE });

  await test.step('Trash offers Delete permanently… for the trashed article', async () => {
    await page.getByRole('link', { name: 'Trash', exact: true }).first().click();
    await expect(row).toContainText('Checking permanent deletion');
    await expect(row.getByRole('button', { name: /Restore/ })).toBeVisible();
    await expect(row.getByRole('button', { name: /Delete permanently…/ })).toBeVisible();
  });

  await test.step('the dialog needs the typed title: nothing is deleted without it', async () => {
    await row.getByRole('button', { name: /Delete permanently…/ }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Delete permanently?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    // the dry run shows what will be removed (nothing is changed by it)
    await expect(dialog).toContainText('0 revisions');
    // pressing early, and with a wrong title, explains itself and sends no purge
    await dialog.getByRole('button', { name: 'Delete permanently' }).click({ force: true });
    await expect(dialog.getByText('The text does not match the title yet.')).toBeVisible();
    await dialog.getByLabel('Type the title to confirm').fill('Something else');
    await dialog.getByRole('button', { name: 'Delete permanently' }).click({ force: true });
    await expect(dialog.getByText('The text does not match the title yet.')).toBeVisible();
    expect(purges().filter((r) => !r.url().includes('dry_run'))).toHaveLength(0);
    // the article is still in Trash on the server
    const listed = await page.request.get('/api/v1/trash');
    expect(JSON.stringify(await listed.json())).toContain(articleId);

    await dialog.getByLabel('Type the title to confirm').fill(TITLE);
    await dialog.getByRole('button', { name: 'Delete permanently' }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step('the row is gone; the server neither lists nor serves the article', async () => {
    await expect(page.locator('#announcer')).toContainText(`Deleted “${TITLE}” permanently.`);
    await expect(row).toHaveCount(0);
    await expect(opener).toHaveCount(0);
    // one dry run, then exactly one real purge, conditional on the revision
    expect(purges().filter((r) => r.url().includes('dry_run=true'))).toHaveLength(1);
    const real = purges().filter((r) => !r.url().includes('dry_run'));
    expect(real).toHaveLength(1);
    expect(await real[0]?.headerValue('if-match')).toMatch(/^"?.+"?$/u);
    const listed = await page.request.get('/api/v1/trash');
    expect(JSON.stringify(await listed.json())).not.toContain(articleId);
    const served = await page.request.get(`/api/v1/articles/${articleId}`);
    expect(served.status()).toBe(404);
    // a reload agrees
    await page.reload();
    await expect(page.getByRole('listitem').filter({ hasText: TITLE })).toHaveCount(0);
  });
});
