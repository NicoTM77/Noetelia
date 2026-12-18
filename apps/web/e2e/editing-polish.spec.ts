// Polished article editing and Move to Trash (card t_86cdd6f7; FR-WEB-001, FR-KB-002/003/009,
// FR-REV-001/006), in real browsers against the stand-in API of e2e/api.ts:
//   1 the Tab help without the Control-key note        4 no toolbar "Edit insert" button
//   2 Save only when something changed                  5 the preview follows edits, not the cursor
//   3 the editor outline nests by heading level         6 Move to Trash, cancel, confirm, restore
import { expect, test, type Locator, type Page } from '@playwright/test';

import { IDS, mockApi, type MockApi } from './api.ts';
import { applyTheme, expectNoAxeViolations, watchPage } from './helpers.ts';

const EDIT = `/articles/${IDS.article}/edit`;
const ARTICLE = `/articles/${IDS.article}`;

async function openEditor(
  page: Page,
  options: { source?: string; width?: number; height?: number } = {},
): Promise<{ api: MockApi; editor: Locator }> {
  await applyTheme(page, 'light');
  const api = await mockApi(page);
  if (options.source !== undefined) api.state.source = options.source;
  await page.setViewportSize({ width: options.width ?? 1440, height: options.height ?? 900 });
  await page.goto(EDIT);
  const editor = page.getByTestId('source-editor');
  await expect(editor).toBeVisible();
  return { api, editor };
}

const save = (page: Page): Locator => page.getByRole('button', { name: 'Save…' });
const patches = (api: MockApi): MockApi['calls'] => api.calls.filter((c) => c.method === 'PATCH');

// --- 1 ----------------------------------------------------------------------------------------

test.describe('the Tab help', () => {
  test('keeps the instruction, drops the Control-key note, in both states, and Control+Shift+M still toggles', async ({
    page,
  }) => {
    await openEditor(page);
    const help = page.locator('#source-help');
    const toggle = page.getByTestId('tab-toggle');
    await expect(help).toHaveText(
      'Tab moves to the next control. Press Control+Shift+M or use the button to turn on Tab for indenting.',
    );
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('source-editor').click();
    await page.keyboard.press('Control+Shift+M');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(help).toHaveText(
      'Tab indents text. Press Control+Shift+M or use the button to make Tab move to the next control again.',
    );
    await expect(page.locator('body')).not.toContainText('also on a Mac)');
    // Tab really indents now, and the button toggles back
    await page.keyboard.press('Tab');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });
});

// --- 2 ----------------------------------------------------------------------------------------

test.describe('Save only when something changed', () => {
  test('is disabled on open, enabled by a real change (also whitespace), disabled again when undone and after a save', async ({
    page,
  }) => {
    const { api, editor } = await openEditor(page);
    await expect(save(page)).toBeDisabled();
    await expect(page.getByTestId('editor-status')).toContainText('No changes');

    // the keyboard path is guarded as well: no dialog and not one request
    await editor.click();
    await page.keyboard.press('Control+s');
    await expect(page.getByRole('dialog', { name: 'Save changes' })).toBeHidden();
    await expect(page.locator('#announcer')).toContainText('There is nothing to save.');
    expect(api.calls.filter((c) => c.method !== 'GET')).toEqual([]);

    // a change enables it; undoing it completely disables it again
    await page.keyboard.press('Control+End');
    await page.keyboard.type('x');
    await expect(save(page)).toBeEnabled();
    await page.keyboard.press('Control+z');
    await expect(save(page)).toBeDisabled();
    await expect(page.getByTestId('editor-status')).toContainText('No changes');

    // deliberate whitespace is a change
    await page.keyboard.type(' ');
    await expect(save(page)).toBeEnabled();
    await save(page).click();
    const dialog = page.getByRole('dialog', { name: 'Save changes' });
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('editor-status')).toContainText(/Saved/);
    expect(patches(api).filter((c) => !c.search.includes('dry_run'))).toHaveLength(1);
    // what was saved is what was typed, trailing space included
    expect(api.state.source.endsWith('``` ')).toBe(true);

    // clean again: the button, the keyboard and the leave guard agree
    await expect(save(page)).toBeDisabled();
    const before = api.calls.length;
    await page.keyboard.press('Control+s');
    await expect(page.getByRole('dialog', { name: 'Save changes' })).toBeHidden();
    expect(api.calls.length).toBe(before);
    await page.getByTestId('view-article').click();
    await expect(page).toHaveURL(new RegExp(`${ARTICLE}$`));
  });

  test('a change that is not saved still stops the user from leaving', async ({ page }) => {
    const { editor } = await openEditor(page);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ');
    await expect(save(page)).toBeEnabled();
    await page.getByTestId('view-article').click();
    await expect(page.getByRole('alertdialog', { name: 'Leave without saving?' })).toBeVisible();
  });
});

// --- 3 ----------------------------------------------------------------------------------------

test.describe('the editor outline nests by heading level', () => {
  const NESTED = [
    '# Alpha',
    '',
    'Text.',
    '',
    '## Beta',
    '',
    'Text.',
    '',
    '### Gamma',
    '',
    'Text.',
    '',
    '## Delta',
    '',
    'Text.',
    '',
    '# Omega',
    '',
    'Text.',
  ].join('\n');

  const xOf = async (page: Page, name: string): Promise<number> => {
    const box = await page
      .getByTestId('editor-outline-tree')
      .getByRole('button', { name, exact: true })
      .boundingBox();
    if (box === null) throw new Error(`no outline entry ${name}`);
    return box.x;
  };

  test('#, ##, ### step in progressively, siblings align, and it follows edits', async ({
    page,
  }) => {
    const { editor } = await openEditor(page, { source: NESTED });
    const tree = page.getByTestId('editor-outline-tree');
    await expect(tree.getByRole('button')).toHaveCount(5);
    const [alpha, beta, gamma, delta, omega] = [
      await xOf(page, 'Alpha'),
      await xOf(page, 'Beta'),
      await xOf(page, 'Gamma'),
      await xOf(page, 'Delta'),
      await xOf(page, 'Omega'),
    ];
    expect(beta).toBeGreaterThan(alpha + 8);
    expect(gamma).toBeGreaterThan(beta + 8);
    expect(delta).toBe(beta);
    expect(omega).toBe(alpha);
    // real list nesting, so a screen reader announces the levels
    await expect(tree.locator('li > ul > li > ul > li').getByRole('button')).toHaveText('Gamma');

    // an edit: a new ## with a ### below it
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n## Last child\n\nText.\n\n### Deep one');
    await expect(tree.getByRole('button', { name: 'Deep one' })).toBeVisible();
    expect(await xOf(page, 'Deep one')).toBeGreaterThan(await xOf(page, 'Last child'));
    expect(await xOf(page, 'Last child')).toBe(beta);

    // navigation still works: the entry moves the caret to its heading line
    await tree.getByRole('button', { name: 'Gamma', exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(page.locator('.cm-activeLine')).toHaveText('### Gamma');
  });

  test('at 768 px the outline is a tab and nests as well', async ({ page }) => {
    await openEditor(page, { source: NESTED, width: 768, height: 1000 });
    await page.getByRole('tab', { name: 'Outline' }).click();
    const tree = page.getByTestId('editor-outline-tree');
    await expect(tree.getByRole('button', { name: 'Gamma', exact: true })).toBeVisible();
    expect(await xOf(page, 'Gamma')).toBeGreaterThan(await xOf(page, 'Beta'));
    await expectNoAxeViolations(page);
  });
});

// --- 4 ----------------------------------------------------------------------------------------

test.describe('the toolbar', () => {
  test('has no "Edit insert" button; the lists of inserts keep their own Edit controls', async ({
    page,
  }) => {
    await openEditor(page);
    const toolbar = page.getByRole('group', { name: 'Editor actions' });
    await expect(toolbar.getByRole('button', { name: 'Upload media' })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: /Edit insert/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Edit insert/ })).toHaveCount(0);

    // "Citations in this article" and "Other inserts" stay, each with its own disclosure
    const citations = page.getByTestId('citations-panel');
    const inserts = page.getByTestId('inserts-panel');
    await expect(citations.locator('summary')).toContainText('Citations in this article (1)');
    await expect(citations).not.toHaveAttribute('open', '');
    await citations.locator('summary').click();
    await expect(citations).toHaveAttribute('open', '');
    await expect(inserts).not.toHaveAttribute('open', ''); // independent
    await citations.getByRole('button', { name: /^Edit/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit citation' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await inserts.locator('summary').click();
    await expect(inserts.getByRole('button', { name: /^Edit/ }).first()).toBeVisible();
  });
});

// --- 5 ----------------------------------------------------------------------------------------

function longDocument(sections: number): string {
  const parts = ['# Long article', '', 'A short summary paragraph.'];
  for (let n = 1; n <= sections; n += 1) {
    parts.push('', `## Section ${String(n)}`);
    for (let p = 1; p <= 3; p += 1) {
      parts.push(
        '',
        `Paragraph ${String(n)}.${String(p)} holds some text that is long enough to wrap onto more than one line in the narrow preview, so that every section is tall.`,
      );
    }
  }
  return parts.join('\n');
}

test.describe('the preview follows edits, not the cursor', () => {
  const region = (page: Page): Locator => page.locator('#panel-preview');

  const scrollTop = (page: Page): Promise<number> => region(page).evaluate((el) => el.scrollTop);

  /** The element in the preview that holds the text is inside the visible part of the region. */
  async function expectShown(page: Page, text: string): Promise<void> {
    const target = region(page).getByText(text).first();
    await expect(target).toBeVisible();
    await expect
      .poll(async () => {
        const [inner, outer] = await Promise.all([
          target.boundingBox(),
          region(page).boundingBox(),
        ]);
        if (inner === null || outer === null) return false;
        return inner.y >= outer.y - 1 && inner.y + inner.height <= outer.y + outer.height + 1;
      })
      .toBe(true);
  }

  const settle = (page: Page): Promise<void> => page.waitForTimeout(500); // analysis is debounced

  test('typing in the middle, typing at the end and an insert scroll it; moving the cursor does not', async ({
    page,
  }) => {
    const { editor } = await openEditor(page, { source: longDocument(60), height: 900 });
    await editor.click();
    await page.keyboard.press('Control+Home');
    await settle(page);
    expect(await scrollTop(page)).toBe(0);
    const scrollable = await region(page).evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(scrollable).toBeGreaterThan(3000); // the preview is a long scrolling region

    // control: the cursor and the selection move (keys, a click, a selection), nothing is edited
    for (let i = 0; i < 8; i += 1) await page.keyboard.press('PageDown');
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Home');
    await settle(page);
    expect(await scrollTop(page)).toBe(0);

    // an edit in the middle of the document
    for (let i = 0; i < 8; i += 1) await page.keyboard.press('PageDown');
    await page.keyboard.press('End');
    await page.keyboard.type(' MIDDLE-MARK');
    await settle(page);
    const middle = await scrollTop(page);
    expect(middle).toBeGreaterThan(500);
    expect(middle).toBeLessThan(scrollable - 500);
    await expectShown(page, 'MIDDLE-MARK');
    // the caret was not moved by the scrolling: more typing lands right behind it
    await expect(editor).toBeFocused();
    await page.keyboard.type('XY');
    await expect(editor).toContainText('MIDDLE-MARKXY');

    // moving the cursor away is not an edit: the preview stays where the edit put it
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await settle(page);
    expect(await scrollTop(page)).toBe(middle);

    // typing at the end of the document
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n## Tail section\n\nTAIL-MARK');
    await settle(page);
    await expectShown(page, 'TAIL-MARK');
    expect(await scrollTop(page)).toBeGreaterThan(middle + 500);
    await expect(editor).toBeFocused();

    // back to the middle, an insert tool (Insert, Callout)
    const tail = await scrollTop(page);
    await page.keyboard.press('Control+Home');
    for (let i = 0; i < 14; i += 1) await page.keyboard.press('PageDown');
    await page.getByRole('button', { name: 'Insert', exact: true }).click();
    await page.getByRole('button', { name: /^Callout/u }).click();
    const callout = page.getByRole('dialog', { name: 'Insert callout' });
    await callout.getByLabel('Text', { exact: true }).fill('CALLOUT-MARK');
    await callout.getByTestId('callout-insert').click();
    // (the dialog hands the focus back to its opener when it closes: that is not part of this card)
    await settle(page);
    await expectShown(page, 'CALLOUT-MARK');
    // it went to the insert in the middle, away from where the tail edit had put it
    expect(await scrollTop(page)).toBeLessThan(tail - 500);
  });

  test('the first line of a new section scrolls to its heading and nothing else moves the page focus', async ({
    page,
  }) => {
    const { editor } = await openEditor(page, { source: longDocument(40) });
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n## Brand new heading');
    await settle(page);
    await expectShown(page, 'Brand new heading');
    await expect(editor).toBeFocused();
  });

  test('below 1024 px an edit made on the Write tab is shown when the Preview tab opens', async ({
    page,
  }) => {
    const { editor } = await openEditor(page, {
      source: longDocument(40),
      width: 768,
      height: 1000,
    });
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nNARROW-MARK');
    await settle(page);
    await page.getByRole('tab', { name: 'Preview' }).click();
    await expectShown(page, 'NARROW-MARK');
    // switching tabs without an edit does not move it again
    const there = await scrollTop(page);
    await page.getByRole('tab', { name: 'Write' }).click();
    await page.getByRole('tab', { name: 'Preview' }).click();
    expect(await scrollTop(page)).toBe(there);
  });
});

// --- 6 ----------------------------------------------------------------------------------------

test.describe('Move to Trash', () => {
  async function openArticle(page: Page, scopes?: string[]) {
    await applyTheme(page, 'light');
    const watch = watchPage(page);
    const api = await mockApi(page, scopes === undefined ? {} : { scopes });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(ARTICLE);
    await expect(page.getByRole('heading', { level: 1, name: 'Spaced repetition' })).toBeVisible();
    return { api, watch };
  }
  const deletes = (api: MockApi, dry: boolean): MockApi['calls'] =>
    api.calls.filter((c) => c.method === 'DELETE' && c.search.includes('dry_run') === dry);

  test('is offered beside Edit and History, names the article, and cancelling changes and sends nothing', async ({
    page,
  }) => {
    const { api } = await openArticle(page);
    const actions = page.getByRole('group', { name: 'Article actions' });
    await expect(actions.getByRole('link', { name: 'Edit' })).toBeVisible();
    const open = actions.getByRole('button', { name: 'Move to Trash…' });
    await expect(open).toBeVisible();
    await open.click();

    const dialog = page.getByRole('alertdialog', { name: 'Move “Spaced repetition” to Trash?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('You can restore it from Trash.');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expectNoAxeViolations(page);

    // Escape cancels and returns the focus to the opener
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    // so does Cancel
    await open.click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    expect(api.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    expect(api.state.articleTrashed).toBe(false);
    await expect(page).toHaveURL(new RegExp(`${ARTICLE}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Spaced repetition' })).toBeVisible();
  });

  test('confirming checks, deletes once with the revision and reason, lands in the Library, and the article is in Trash and restorable', async ({
    page,
  }) => {
    const { api, watch } = await openArticle(page);
    await page.getByRole('button', { name: 'Move to Trash…' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByLabel('Reason').fill('Merged into “Interleaving”');
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();

    // a sensible live view: the article's folder in the Library, without the article
    await expect(page).toHaveURL(new RegExp(`/library\\?folder=${IDS.folder}`));
    await expect(page.getByTestId('toast')).toHaveText(
      'Moved “Spaced repetition” to Trash. You can restore it there.',
    );
    await expect(page.getByRole('link', { name: 'Interleaving' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Spaced repetition' })).toHaveCount(0);
    expect(deletes(api, true)).toHaveLength(1);
    expect(deletes(api, false)).toHaveLength(1);
    const real = deletes(api, false)[0];
    expect(real?.headers['if-match']).toBe('"rev-1"');
    expect(decodeURIComponent(real?.headers['x-delete-reason'] ?? '')).toBe(
      'Merged into “Interleaving”',
    );
    // the page of the trashed article is gone, not stale
    await page.goto(ARTICLE);
    await expect(page.getByText('This article isn’t available')).toBeVisible();

    // Trash lists it with the reason, and Restore brings it back
    await page.goto('/trash');
    const row = page.getByRole('listitem').filter({ hasText: 'Spaced repetition' });
    await expect(row).toContainText('Merged into “Interleaving”');
    await row.getByRole('button', { name: /Restore/ }).click();
    await expect(page.locator('#announcer')).toContainText('Restored “Spaced repetition”');
    await page.goto(ARTICLE);
    await expect(page.getByRole('heading', { level: 1, name: 'Spaced repetition' })).toBeVisible();
    expect(await watch.violations()).toEqual([]);
  });

  test('dependents are listed first and need a second, explicit confirmation with the token', async ({
    page,
  }) => {
    const { api } = await openArticle(page);
    api.state.deleteDependents = [{ entity_type: 'article', kind: 'relationship', count: 2 }];
    await page.getByRole('button', { name: 'Move to Trash…' }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();

    await expect(dialog.getByRole('heading', { name: 'Review the effects' })).toBeVisible();
    await expect(dialog.getByRole('list', { name: 'Effects' })).toContainText(
      '2 relationships to other items',
    );
    expect(deletes(api, false)).toHaveLength(0);
    await expectNoAxeViolations(page);
    await dialog.getByRole('button', { name: 'Confirm and move to Trash' }).click();
    await expect(page).toHaveURL(/\/library/);
    expect(deletes(api, false)).toHaveLength(1);
    expect(deletes(api, false)[0]?.headers['x-confirmation-token']).toBe('tok-delete');
    expect(api.state.articleTrashed).toBe(true);
  });

  test('a stale page is reported, nothing is trashed, and Reload article loads the current one', async ({
    page,
  }) => {
    const { api } = await openArticle(page);
    await page.getByRole('button', { name: 'Move to Trash…' }).click();
    api.state.deleteFailure = 'stale';
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();

    const notice = dialog.getByRole('alert');
    await expect(notice).toContainText('This article changed since you opened it.');
    await expect(notice).toContainText('not moved to Trash');
    await expect(page).toHaveURL(new RegExp(`${ARTICLE}$`));
    expect(api.state.articleTrashed).toBe(false);
    await expect(page.getByTestId('toast')).toHaveCount(0);
    await page.waitForTimeout(400);
    expect(deletes(api, false)).toHaveLength(1); // never retried
    await expectNoAxeViolations(page);

    api.state.revision = 'rev-2';
    await dialog.getByRole('button', { name: 'Reload article' }).click();
    await expect(dialog).toBeHidden();
    // the next attempt uses the revision that was loaded
    await page.getByRole('button', { name: 'Move to Trash…' }).click();
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(page).toHaveURL(/\/library/);
    expect(deletes(api, false).at(-1)?.headers['if-match']).toBe('"rev-2"');
  });

  test('a refusal and an article that is already gone are never shown as success', async ({
    page,
  }) => {
    const { api } = await openArticle(page);
    await page.getByRole('button', { name: 'Move to Trash…' }).click();
    const dialog = page.getByRole('alertdialog');
    api.state.deleteFailure = 'forbidden';
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('You don’t have permission');
    await expect(page.getByTestId('toast')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${ARTICLE}$`));
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

    // the same dialog, a second try, and now the article has been trashed elsewhere
    api.state.deleteFailure = 'gone';
    await dialog.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#announcer')).toContainText('no longer in the Library');
    await expect(page.getByTestId('toast')).toHaveCount(0);
    expect(api.state.articleTrashed).toBe(false);
  });

  test('without knowledge:delete the action is not offered', async ({ page }) => {
    await openArticle(page, ['knowledge:read', 'knowledge:write']);
    await expect(page.getByRole('link', { name: 'Edit' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Move to Trash/ })).toHaveCount(0);
  });

  test('on a phone the action is reachable and the dialog fits the screen', async ({ page }) => {
    await applyTheme(page, 'light');
    await mockApi(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(ARTICLE);
    const open = page.getByRole('button', { name: 'Move to Trash…' });
    await open.scrollIntoViewIfNeeded();
    await expect(open).toBeVisible();
    const target = await open.boundingBox();
    expect(target?.height ?? 0).toBeGreaterThanOrEqual(24); // WCAG 2.2 target size minimum
    await open.click();
    const dialog = page.getByRole('alertdialog');
    const box = await dialog.boundingBox();
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(360);
    // no horizontal scrolling at 360 px (WCAG 1.4.10)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await expectNoAxeViolations(page);
  });
});
