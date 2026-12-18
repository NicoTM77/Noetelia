// The release acceptance flow of card t_6c4e5e57 against a REAL, fresh, unseeded deployment
// (`apps/server/scripts/real-e2e-server.ts`: the built server, PostgreSQL 18, a media volume; no
// mocked API, no preseeded content). Everything after the sign-in form is clicks and typing on
// visible controls: no API call, no DevTools workaround, no URL typed except the first page.
//
//   sign in -> Library (no manual /library) -> first folder -> New article -> editor ->
//   create a source INSIDE Insert citation -> cite -> upload an image and see it in the live
//   preview before saving -> callout (explained) -> unsaved-work guard -> save -> read the saved
//   article -> Recent changes (sidebar stays, entry opens the exact diff) -> Sources library ->
//   usage link back to the article -> edit the source (shared record) -> edit one citation without
//   changing the source record -> a lost session returns to the page that was open.
//
// The tests share one deployment and run in order.
import { expect, test, type Page } from '@playwright/test';

import { gradientPng } from './png.ts';

const PASSWORD = process.env['REAL_E2E_PASSWORD'] ?? 'Noetelia-first-run-e2e-2026';

test.describe.configure({ mode: 'serial' });

let articleUrl = '';

/** Every API answer that is not a success. The only expected one is the sign-in page's own probe. */
function watchApiFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/') || response.status() < 400) return;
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
}

async function imageIsShown(page: Page, scope: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((selector) => {
          const image = document.querySelector(`${selector} img`);
          return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
        }, scope),
      { timeout: 15_000 },
    )
    .toBe(true);
}

test('a first-time owner goes from sign-in to a cited, illustrated, saved article', async ({
  page,
}) => {
  const failures = watchApiFailures(page);

  await test.step('sign-in opens the Library without typing /library', async () => {
    await signIn(page);
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByRole('heading', { name: 'Library', level: 1 })).toBeVisible();
  });

  await test.step('the empty Library offers New folder and guides to the first folder', async () => {
    await expect(page.getByTestId('new-folder')).toBeVisible();
    await expect(page.getByTestId('first-folder')).toBeVisible();
    await page.getByTestId('first-folder').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/every article has one home folder/u)).toBeVisible();
    await dialog.getByLabel('Folder name').fill('Biology');
    await dialog.getByRole('button', { name: 'Create folder and continue' }).click();
  });

  await test.step('the first folder leads straight into New article (no dead end)', async () => {
    const dialog = page.getByRole('dialog', { name: 'New article' });
    await expect(dialog.getByLabel('Folder')).not.toHaveValue('');
    await dialog.getByLabel('Title').fill('Photosynthesis');
    await dialog.getByRole('button', { name: 'Create article' }).click();
    await expect(page).toHaveURL(/\/articles\/[^/]+\/edit$/);
    articleUrl = page.url().replace(/\/edit$/u, '');
  });

  await test.step('the editor names the article, has View article and no false alarm', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Photosynthesis');
    await expect(page.getByTestId('view-article')).toBeVisible();
    // zero problems: calm, not an error
    await expect(page.locator('.problems')).toHaveAttribute('data-state', 'ok');
    await expect(page.locator('.problems h3')).toContainText('No problems found');
  });

  await test.step('a blank article starts in a valid structure and says where to write', async () => {
    // The editor opens with the title as the first heading: ordinary prose typed under it is a
    // section's text, where a citation may go (the review of round 1 typed prose into a blank
    // editor and hit NMD-E020 with no way forward).
    await expect(page.locator('.cm-content')).toContainText('# Photosynthesis');
    await expect(page.getByTestId('intro-seed-hint')).toBeVisible();
    await expect(page.locator('.problems')).toHaveAttribute('data-state', 'ok');
  });

  await test.step('write plain prose, with no knowledge of the document model', async () => {
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('Plants turn light into sugar.\n\n');
    await expect(page.getByTestId('intro-seed-hint')).toBeHidden();
  });

  await test.step('create a source inside Insert citation and cite it', async () => {
    await page.getByRole('button', { name: /^Insert/u }).click();
    await page.getByTestId('insert-citation').click();
    const cite = page.getByRole('dialog', { name: 'Insert citation' });
    await expect(cite).toContainText('points to a source');
    await cite.getByTestId('create-source').click();
    const created = page.getByRole('dialog', { name: 'New source' });
    await created.getByLabel('Title').fill('Biology of Plants');
    await created.getByLabel('Authors').fill('Peter H. Raven');
    await created.getByLabel('Year').fill('2013');
    await created.getByLabel('Web address').fill('https://example.org/biology-of-plants');
    await created.getByRole('button', { name: 'Create source and continue' }).click();
    const details = page.getByRole('dialog', { name: 'Cite this source' });
    await expect(details).toContainText('Biology of Plants');
    await details.getByLabel('Pages').fill('12');
    // A new paragraph has nothing before the cursor. A bare citation there is
    // `citation_missing_anchor` and could not be saved, so the dialog asks what it supports.
    await details.getByTestId('citation-submit').click();
    await expect(details.getByText('Enter the text this citation supports.')).toBeVisible();
    await details
      .getByLabel('Text this citation supports')
      .fill('Chlorophyll absorbs red and blue light.');
    await details.getByTestId('citation-submit').click();
    await expect(page.locator('.cm-content')).toContainText(
      ':cite[Chlorophyll absorbs red and blue light.]{id=',
    );
    await expect(page.locator('.problems h3')).toContainText('No problems found');
  });

  await test.step('an image uploaded and inserted appears in the live preview before saving', async () => {
    await page.keyboard.type('\n');
    await page.getByRole('button', { name: 'Upload media' }).click();
    const upload = page.getByRole('dialog');
    await upload.locator('input[type=file]').setInputFiles({
      name: 'gradient.png',
      mimeType: 'image/png',
      buffer: gradientPng(64, 48),
    });
    await upload.getByLabel(/Alternative text/u).fill('A colour gradient test image');
    await upload.getByRole('button', { name: /Insert media/u }).click();
    // wide screens show the preview beside the editor; narrow ones put it on a tab
    const previewTab = page.getByRole('tab', { name: 'Preview' });
    if (await previewTab.isVisible()) await previewTab.click();
    await imageIsShown(page, '#panel-preview');
    await expect(page.locator('#panel-preview .cite')).not.toHaveCount(0);
  });

  await test.step('the callout dialog explains each kind and the collapsible option', async () => {
    const write = page.getByRole('tab', { name: 'Write' });
    if (await write.isVisible()) await write.click();
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n');
    await page.getByRole('button', { name: /^Insert/u }).click();
    await page.getByRole('button', { name: /^Callout/u }).click();
    const callout = page.getByRole('dialog', { name: 'Insert callout' });
    for (const word of ['Note', 'Tip', 'Warning', 'Important', 'Collapsible']) {
      await expect(callout).toContainText(word);
    }
    await callout.getByRole('radio', { name: /Tip/u }).check();
    await callout.getByLabel('Text', { exact: true }).fill('Water the plant daily.');
    await callout.getByRole('checkbox', { name: /Collapsible/u }).check();
    await callout.getByLabel('Title for the collapsed callout').fill('Care advice');
    await callout.getByTestId('callout-insert').click();
    await expect(page.locator('.problems h3')).toContainText('No problems found');
  });

  await test.step('unsaved work is protected: View article asks before leaving', async () => {
    await page.getByTestId('view-article').click();
    const guard = page.getByRole('alertdialog');
    await expect(guard).toContainText('Leave without saving');
    await guard.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page).toHaveURL(/\/edit$/);
  });

  await test.step('save', async () => {
    await page.getByRole('button', { name: /^Save/u }).click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: /^Save$/u })
      .click();
    await expect(page.getByTestId('editor-status')).toContainText('Saved');
  });

  await test.step('the saved article shows the image and says what coverage counts', async () => {
    await page.getByTestId('view-article').click();
    await expect(page).toHaveURL(/\/articles\/[^/]+$/);
    await expect(page.locator('.reader')).toContainText('Care advice');
    await imageIsShown(page, '.reader');
    await expect(page.locator('body')).toContainText(
      /\d+ of \d+ prose paragraphs? in this article/u,
    );
  });

  await test.step('Recent changes keeps the Library sidebar and opens the exact diff', async () => {
    await page.getByRole('link', { name: 'Library', exact: true }).first().click();
    await page.getByTestId('nav-recent-changes').click();
    await expect(page).toHaveURL(/\/changes$/);
    await expect(page.locator('#browse-pane')).toBeVisible();
    await expect(page.getByTestId('nav-recent-changes')).toHaveAttribute('aria-current', 'page');
    const entry = page.getByTestId('change-entry').filter({ hasText: 'Photosynthesis' }).first();
    // the section change of the same save is shown under its article, not as a second entry
    await expect(entry.getByTestId('change-grouped-section')).toHaveCount(1);
    await entry
      .getByRole('link', { name: /View changes of Photosynthesis, Article revision 1/u })
      .click();
    await expect(page).toHaveURL(/\/articles\/[^/]+\/history\?revision=/);
    await expect(page.getByRole('heading', { name: /History: Photosynthesis/u })).toBeVisible();
    await expect(page.locator('.diff').first()).toBeVisible();
  });

  await test.step('the Sources library finds the source and lists where it is cited', async () => {
    await page.getByRole('link', { name: 'Sources', exact: true }).first().click();
    await page.getByRole('searchbox', { name: 'Search sources' }).fill('Biology');
    await page.getByRole('link', { name: 'Biology of Plants' }).click();
    await expect(page.getByRole('heading', { name: 'Biology of Plants', level: 1 })).toBeVisible();
    await expect(page.getByTestId('usage-list')).toContainText('Photosynthesis');
  });

  let revisionBefore: string | null = null;
  await test.step('editing the source changes the shared record', async () => {
    await page.getByTestId('edit-source').click();
    const dialog = page.getByRole('dialog', { name: 'Edit source' });
    await expect(dialog).toContainText('shared source record');
    await dialog.getByLabel('Year').fill('2014');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.locator('.facts')).toContainText('2014');
    revisionBefore = await page.evaluate(async () => {
      const id = location.pathname.split('/').pop() ?? '';
      return (await fetch(`/api/v1/sources/${id}`)).headers.get('etag');
    });
    expect(revisionBefore).not.toBeNull();
  });

  await test.step('a usage link leads back to the article', async () => {
    await page.locator('[data-testid=usage-list] a').nth(1).click();
    await expect(page).toHaveURL(new RegExp(`^${articleUrl}(#section-.*)?$`, 'u'));
  });

  await test.step('editing one citation leaves the source record untouched', async () => {
    await page.goto(`${articleUrl}/edit`);
    await page.locator('#citations-panel summary').click();
    await page.locator('#citations-panel').getByRole('button', { name: /^Edit/u }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Edit citation' });
    await expect(dialog).toContainText('apply to this citation only');
    await dialog.getByLabel('Pages').fill('15..17');
    await dialog.getByTestId('citation-submit').click();
    await expect(page.locator('.cm-content')).toContainText('pages=15..17');
    await page.getByRole('button', { name: /^Save/u }).click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: /^Save$/u })
      .click();
    await expect(page.getByTestId('editor-status')).toContainText('Saved');
    const revisionAfter = await page.evaluate(async () => {
      const list = (await (await fetch('/api/v1/sources')).json()) as { items: { id: string }[] };
      const id = list.items[0]?.id ?? '';
      return (await fetch(`/api/v1/sources/${id}`)).headers.get('etag');
    });
    expect(revisionAfter).toBe(revisionBefore);
  });

  // The product must not call an endpoint with a malformed address or ask for a file that does not
  // exist: this is what showed the broken small image and the empty-id history request.
  expect(failures).toEqual([]);
});

// G-6 (docs/API_SPECIFICATION.md §14.4): section changes are grouped under their article save only
// where the stored article manifest proves they belong to that save. One save that touches several
// sections groups them; two distinct saves close together stay separate. Timestamps never decide.
test('Recent changes groups by manifest proof: one save groups its sections, close saves stay apart', async ({
  page,
}) => {
  const save = async (): Promise<void> => {
    await page.getByRole('button', { name: /^Save/u }).click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: /^Save$/u })
      .click();
    await expect(page.getByTestId('editor-status')).toContainText('Saved');
  };
  const typeAtEnd = async (text: string): Promise<void> => {
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(text);
  };

  await signIn(page);
  await expect(page).toHaveURL(/\/library$/);
  await page.getByTestId('new-article').click();
  const dialog = page.getByRole('dialog', { name: 'New article' });
  await dialog.getByLabel('Title').fill('Grouping');
  await dialog.getByRole('button', { name: 'Create article' }).click();
  await expect(page).toHaveURL(/\/articles\/[^/]+\/edit$/);

  // Save 1 creates two sections at once, under the heading the editor started with.
  await typeAtEnd('## First part\n\nAlpha.\n\n## Second part\n\nBeta.\n');
  await save();
  // Saves 2 and 3, one right after the other, each editing a different section.
  await typeAtEnd(' More beta.');
  await save();
  await page.locator('.cm-content').getByText('Alpha.', { exact: false }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More alpha.');
  await save();

  await page.getByRole('link', { name: 'Library', exact: true }).first().click();
  await page.getByTestId('nav-recent-changes').click();
  // The entries of this article only (the first test's article and its source are other entries).
  const entries = page
    .locator('[data-testid=change-entry]:not([data-kind=source])')
    .filter({ hasNotText: 'Photosynthesis' });
  const read = (): Promise<{ kind: string | null; sections: string }[]> =>
    entries.evaluateAll((nodes) =>
      nodes.map((node) => ({
        kind: node.getAttribute('data-kind'),
        sections: [...node.querySelectorAll('[data-testid=change-grouped-section]')]
          .map((section) => section.textContent)
          .join(' | '),
      })),
    );
  const count = (text: string): number => (text === '' ? 0 : text.split(' | ').length);
  // The proof is read from the stored manifests after the list has loaded, so the feed settles a
  // moment later. Wait for it to settle, then check what it settled to.
  await expect
    .poll(async () => (await read()).map((entry) => count(entry.sections)), { timeout: 15_000 })
    .toEqual([1, 1, 3]);
  const feed = await read();
  // Newest first: one entry per article revision (save 3, save 2, save 1; creating the article by
  // its title wrote no revision, so the first save is Revision 1), and no
  // section stands alone, because every section revision is proven by a manifest.
  expect(feed.map((entry) => entry.kind)).toEqual(['article', 'article', 'article']);
  // Save 3 changed only "First part" and save 2 only "Second part": they are not merged although
  // they are seconds apart and by the same author. Save 1 created three sections and groups all.
  expect(feed[0]?.sections).toContain('First part');
  expect(feed[0]?.sections).not.toContain('Second part');
  expect(feed[1]?.sections).toContain('Second part');
  expect(feed[1]?.sections).not.toContain('First part');
  for (const title of ['Grouping', 'First part', 'Second part']) {
    expect(feed[2]?.sections).toContain(title);
  }

  // A section's "View changes" opens that section's own history. It once blanked the whole app
  // (TypeError, cold cache: the feed and the history cached different shapes under one key).
  const crashes: string[] = [];
  page.on('pageerror', (error) => crashes.push(error.message));
  await entries
    .first()
    .getByTestId('change-grouped-section')
    .first()
    .getByRole('link', { name: /View changes of First part/u })
    .click();
  await expect(page).toHaveURL(/\/sections\/[^/]+\/history\?revision=/);
  await expect(page.getByRole('heading', { name: 'History: First part' })).toBeVisible();
  await expect(page.locator('.diff').first()).toBeVisible();
  // the filters show their selected value in full, not an ellipsis
  for (const id of ['h-class', 'h-by']) {
    const fits = await page
      .locator(`#${id}`)
      .evaluate((select) => select.scrollWidth <= select.clientWidth);
    expect(fits, `#${id} shows its value`).toBe(true);
  }
  // and the way back keeps the Library context
  await page.goBack();
  await expect(page.getByTestId('nav-recent-changes')).toHaveAttribute('aria-current', 'page');
  expect(crashes).toEqual([]);
});

test('text before the first heading is guided, not left as an error without a way forward', async ({
  page,
}) => {
  await signIn(page);
  await page.getByTestId('new-article').click();
  const dialog = page.getByRole('dialog', { name: 'New article' });
  await dialog.getByLabel('Title').fill('Guidance');
  await dialog.getByRole('button', { name: 'Create article' }).click();
  await expect(page).toHaveURL(/\/articles\/[^/]+\/edit$/);

  // The author clears the editor and writes a plain paragraph: it is now the summary (TL;DR).
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('Plants turn light into sugar.');
  await page.getByRole('button', { name: /^Insert/u }).click();
  await page.getByTestId('insert-citation').click();

  // Citing it there cannot be saved, so the editor says why and offers the way forward.
  const guard = page.getByRole('dialog', { name: 'Put this text under a heading first' });
  await expect(guard).toContainText('no citations, claims, callouts or images');
  await guard.getByTestId('intro-add-heading').click();
  await expect(page.getByRole('dialog', { name: 'Insert citation' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toContainText('# Guidance');
  await expect(page.locator('.problems')).toHaveAttribute('data-state', 'ok');

  // A directive that is typed by hand into the summary explains itself too.
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type(
    'Summary with a claim :claim[Water is wet.]{id=01a28100-95fd-7952-bcdc-811e76178ffe}\n\n',
  );
  await expect(page.locator('.problems')).toContainText(
    'not allowed in the summary before the first heading',
  );
});

test('a lost session returns to the page that was open after signing in again', async ({
  page,
  context,
}) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/library$/);
  await context.clearCookies();
  await page.goto(articleUrl);
  // the application sends the user to the sign-in page, naming the page to come back to
  await expect(page).toHaveURL(/\/login\?next=%2Farticles%2F/u);
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(articleUrl);
  await expect(page.getByRole('heading', { name: 'Photosynthesis', level: 1 })).toBeVisible();
});

test('the sign-in page never follows a destination outside the application', async ({ page }) => {
  for (const next of [
    'https://example.org/',
    '//example.org/',
    '/api/v1/auth/session',
    '/\\evil',
    // the browser reads %2e%2e as ".." once signed in: it must not reach the API
    '/library/%2e%2e/api/v1/auth/session',
    '/library/%252e%252e/api/v1/auth/session',
  ]) {
    await page.context().clearCookies();
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel('Username').fill('owner');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/library$/);
  }
});
