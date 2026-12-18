// Card t_86cdd6f7 against the REAL deployment (built server, PostgreSQL 18; see playwright.real
// config): polished article editing and Move to Trash, through visible controls only.
//
//   New article -> the editor is clean (Save disabled, also by keyboard) -> type and insert -> the
//   outline nests -> save -> Reading and History show Revision 1 with the initial text -> reopen:
//   the source is exactly what was submitted and Save is disabled -> Move to Trash: cancel changes
//   and sends nothing -> confirm -> Library -> Trash lists it -> Restore -> it is live again.
//
// This file is named to run after the first-run flow, which expects an empty deployment.
import { expect, test, type Page, type Request } from '@playwright/test';

const PASSWORD = process.env['REAL_E2E_PASSWORD'] ?? 'Noetelia-first-run-e2e-2026';
const TITLE = 'Polish check';

test.describe.configure({ mode: 'serial' });

/** Every API answer that is not a success. */
function watchApiFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/') || response.status() < 400) return;
    // the sign-in page's own probe
    if (response.status() === 401 && url.pathname === '/api/v1/auth/session') return;
    failures.push(
      `${String(response.status())} ${response.request().method()} ${url.pathname}${url.search}`,
    );
  });
  return failures;
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/library$/);
}

/** The text of the editor, line by line, exactly as CodeMirror holds it. */
const editorText = (page: Page): Promise<string> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cm-content .cm-line')].map((l) => l.textContent).join('\n'),
  );

const save = (page: Page) => page.getByRole('button', { name: 'Save…' });

let articleUrl = '';
let submitted = '';

test('a new article: clean editor, type and insert, nested outline, save as Revision 1', async ({
  page,
}) => {
  const failures = watchApiFailures(page);
  const writes: Request[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && !request.url().includes('dry_run')) writes.push(request);
  });
  await page.setViewportSize({ width: 1440, height: 900 });

  await test.step('create a folder and an article with visible controls', async () => {
    await signIn(page);
    await page.getByTestId('new-folder').click();
    const folder = page.getByTestId('dlg-new-folder');
    await folder.getByLabel('Folder name').fill('Polish');
    await folder.getByRole('button', { name: 'Create folder', exact: true }).click();
    await expect(folder).toBeHidden();
    await page.getByTestId('new-article').first().click();
    const dialog = page.getByRole('dialog', { name: 'New article' });
    await dialog.getByLabel('Folder').selectOption({ label: 'Polish' });
    await dialog.getByLabel('Title').fill(TITLE);
    await dialog.getByRole('button', { name: 'Create article' }).click();
    await expect(page).toHaveURL(/\/articles\/[^/]+\/edit$/);
    articleUrl = page.url().replace(/\/edit$/u, '');
  });

  await test.step('a clean editor has nothing to save: button and keyboard agree', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE);
    await expect(save(page)).toBeDisabled();
    await expect(page.getByTestId('editor-status')).toContainText('No changes');
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+s');
    await expect(page.getByRole('dialog', { name: 'Save changes' })).toBeHidden();
    await expect(page.locator('#announcer')).toContainText('There is nothing to save.');
    expect(writes).toHaveLength(0);
  });

  await test.step('the Tab help and the toolbar are as designed', async () => {
    await expect(page.locator('#source-help')).toHaveText(
      'Tab moves to the next control. Press Control+Shift+M or use the button to turn on Tab for indenting.',
    );
    await expect(page.getByRole('button', { name: /Edit insert/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Upload media' })).toBeVisible();
    await expect(page.locator('#citations-panel summary')).toContainText(
      'Citations in this article',
    );
  });

  await test.step('type, undo to clean, type again: Save follows the text', async () => {
    await page.keyboard.press('Control+End');
    await page.keyboard.type('x');
    await expect(save(page)).toBeEnabled();
    await page.keyboard.press('Control+z');
    await expect(save(page)).toBeDisabled();
    await page.keyboard.type(
      'Opening text of the article.\n\n## Second part\n\nMore text here.\n\n### Third level\n\nDeepest text.',
    );
    await expect(save(page)).toBeEnabled();
    await expect(page.locator('.problems h3')).toContainText('No problems found');
  });

  await test.step('the outline nests #, ##, ### as the reader does and follows edits', async () => {
    const tree = page.getByTestId('editor-outline-tree');
    const x = async (name: string): Promise<number> =>
      (await tree.getByRole('button', { name, exact: true }).boundingBox())?.x ?? -1;
    const [top, second, third] = [await x(TITLE), await x('Second part'), await x('Third level')];
    expect(top).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(top + 8);
    expect(third).toBeGreaterThan(second + 8);
    await page.keyboard.type('\n\n## Another second');
    await expect(tree.getByRole('button', { name: 'Another second' })).toBeVisible();
    expect(await x('Another second')).toBe(second);
  });

  await test.step('an insert tool (callout) writes into the text and the preview shows it', async () => {
    await page.getByRole('button', { name: /^Insert/u }).click();
    await page.getByRole('button', { name: /^Callout/u }).click();
    const callout = page.getByRole('dialog', { name: 'Insert callout' });
    await callout.getByLabel('Text', { exact: true }).fill('Remember to water.');
    await callout.getByTestId('callout-insert').click();
    await expect(page.locator('.editor-preview')).toContainText('Remember to water.');
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nA closing line with a trailing space ');
  });

  await test.step('save: the first text save is Revision 1', async () => {
    await save(page).click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: /^Save$/u })
      .click();
    await expect(page.getByTestId('editor-status')).toContainText('Saved as revision 1.');
    await expect(save(page)).toBeDisabled();
    expect(writes).toHaveLength(1);
    const body = JSON.parse(writes[0]?.postData() ?? '{}') as { document?: { source?: string } };
    submitted = body.document?.source ?? '';
    expect(submitted).toContain('Opening text of the article.');
    expect(submitted.endsWith('trailing space ')).toBe(true);
    expect(await editorText(page)).toBe(submitted);
    // saved is clean: the keyboard does nothing either
    await page.keyboard.press('Control+s');
    await expect(page.getByRole('dialog', { name: 'Save changes' })).toBeHidden();
    expect(writes).toHaveLength(1);
  });

  expect(failures).toEqual([]);
});

test('Reading and History show Revision 1 with the initial text; reopening gives the exact source', async ({
  page,
}) => {
  const failures = watchApiFailures(page);
  await signIn(page);

  await test.step('Reading shows Revision 1', async () => {
    await page.goto(articleUrl);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page.locator('.article-meta')).toContainText('Revision 1');
    await expect(page.locator('.reader')).toContainText('Opening text of the article.');
  });

  await test.step('History lists exactly one revision, with the initial text, and nothing phantom', async () => {
    await page.getByRole('link', { name: 'History' }).click();
    await expect(page.getByRole('heading', { name: `History: ${TITLE}` })).toBeVisible();
    const list = page.getByRole('list', { name: 'Revisions, newest first' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText('Revision 1');
    await expect(page.locator('.diff').first()).toContainText('Opening text of the article.');
    await expect(page.locator('body')).toContainText('This is the first revision');
  });

  await test.step('reopened in the editor: the source is exactly what was submitted and Save is disabled', async () => {
    await page.goto(`${articleUrl}/edit`);
    await expect(page.locator('.cm-content')).toContainText('Opening text of the article.');
    expect(await editorText(page)).toBe(submitted);
    await expect(save(page)).toBeDisabled();
    await expect(page.getByTestId('editor-status')).toContainText('No changes');
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+s');
    await expect(page.getByRole('dialog', { name: 'Save changes' })).toBeHidden();
    // the page can be left without a guard: nothing is unsaved
    await page.getByTestId('view-article').click();
    await expect(page).toHaveURL(new RegExp(`${articleUrl}$`));
  });

  await test.step('still one revision after the visit (no phantom entry)', async () => {
    await page.goto(`${articleUrl}/history`);
    await expect(
      page.getByRole('list', { name: 'Revisions, newest first' }).getByRole('listitem'),
    ).toHaveCount(1);
  });

  expect(failures).toEqual([]);
});

test('Move to Trash: cancel changes nothing, confirm lands in the Library, Trash lists it and Restore brings it back', async ({
  page,
}) => {
  const failures = watchApiFailures(page);
  const deletes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') deletes.push(request.url());
  });
  await signIn(page);
  await page.goto(articleUrl);
  const open = page.getByRole('button', { name: 'Move to Trash…' });

  await test.step('the action is discoverable beside Edit and History', async () => {
    const actions = page.getByRole('group', { name: 'Article actions' });
    await expect(actions.getByRole('link', { name: 'Edit' })).toBeVisible();
    await expect(actions.getByRole('link', { name: 'History' })).toBeVisible();
    await expect(open).toBeVisible();
  });

  await test.step('the confirmation names the article; cancelling sends nothing and changes nothing', async () => {
    await open.click();
    const dialog = page.getByRole('alertdialog', { name: `Move “${TITLE}” to Trash?` });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    expect(deletes).toEqual([]);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  });

  await test.step('confirming moves it to Trash and shows the Library', async () => {
    await open.click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel('Reason').fill('Checking Move to Trash');
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/library\?folder=/);
    await expect(page.getByTestId('toast')).toContainText(`Moved “${TITLE}” to Trash.`);
    await expect(page.getByRole('link', { name: TITLE, exact: true })).toHaveCount(0);
    // a dry run, then the write: both conditional on the article's revision
    expect(deletes.filter((url) => url.includes('dry_run=true'))).toHaveLength(1);
    expect(deletes.filter((url) => !url.includes('dry_run'))).toHaveLength(1);
    await page.goto(articleUrl);
    await expect(page.getByText('This article isn’t available')).toBeVisible();
  });

  await test.step('Trash lists it, with the reason, and it is restorable', async () => {
    await page.getByRole('link', { name: 'Trash', exact: true }).first().click();
    const row = page.getByRole('listitem').filter({ hasText: TITLE });
    await expect(row).toContainText('Checking Move to Trash');
    await row.getByRole('button', { name: /Restore/ }).click();
    await expect(page.locator('#announcer')).toContainText(`Restored “${TITLE}”`);
    await page.goto(articleUrl);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    // restoring did not add a revision
    await expect(page.locator('.article-meta')).toContainText('Revision 1');
  });

  // the one answer that is not a success is the page of the trashed article, which was opened on purpose
  expect(failures).toEqual([`404 GET /api/v1/articles/${articleUrl.split('/').pop() ?? ''}`]);
});
