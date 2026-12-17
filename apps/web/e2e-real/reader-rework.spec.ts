// Card t_31c79dd8 against the REAL deployment (built server, PostgreSQL 18; see playwright.real
// config): where a source is cited (paginated `source.usages`), the reader, section summaries,
// editing inserts in place and the Tab setting. Fixtures are written through the signed-in
// page's own session (the same cookie and CSRF token the UI uses); everything that is checked is
// checked through visible controls.
import { expect, test, type Page } from '@playwright/test';

const PASSWORD = process.env['REAL_E2E_PASSWORD'] ?? 'Noetelia-first-run-e2e-2026';

test.describe.configure({ mode: 'serial' });

interface Reply<T> {
  readonly status: number;
  readonly body: T;
  readonly etag: string | null;
}

function uuidv7(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i += 1) bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/library$/);
}

/** One API call with the page's own session. */
async function api<T>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
  revision?: string,
): Promise<Reply<T>> {
  return page.evaluate(
    async ({ method, path, body, revision }) => {
      const session = (await (await fetch('/api/v1/auth/session')).json()) as {
        csrf_token: string;
      };
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-CSRF-Token': session.csrf_token,
      };
      if (body !== undefined) {
        headers['Content-Type'] =
          method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';
      }
      if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
      if (revision !== undefined) headers['If-Match'] = `"${revision}"`;
      const response = await fetch(`/api/v1${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return {
        status: response.status,
        body: (await response.json().catch(() => null)) as never,
        etag: response.headers.get('etag')?.replaceAll('"', '') ?? null,
      };
    },
    { method, path, body, revision },
  );
}

async function ok<T>(reply: Promise<Reply<T>>, what: string): Promise<T> {
  const r = await reply;
  expect(r.status, `${what}: ${JSON.stringify(r.body).slice(0, 300)}`).toBeLessThan(300);
  return r.body;
}

interface Made {
  readonly id: string;
}
interface SectionDto {
  readonly id: string;
  readonly title: string;
  readonly revision: string;
}
interface ArticleDto extends Made {
  readonly sections: SectionDto[];
  readonly revision: string;
}

const fixture = {
  folder: '',
  usageSource: '',
  usageArticle: '',
  readerSource: '',
  readerArticle: '',
  quoteSource: '',
};

const SECTIONS = 60; // more than one page of 50

test('Cited in lists every citing section across pages and links to the exact section', async ({
  page,
}) => {
  await signIn(page);
  const folder = await ok<Made>(
    api(page, 'POST', '/folders', { name: 'Rework', parent_id: null }),
    'folder',
  );
  fixture.folder = folder.id;
  const source = await ok<Made>(
    api(page, 'POST', '/sources', {
      type: 'scientific_paper',
      csl: {
        title: 'Distributed practice in verbal recall tasks',
        author: [{ family: 'Cepeda', given: 'Nicholas' }],
        issued: { 'date-parts': [[2006]] },
        type: 'article-journal',
      },
    }),
    'source',
  );
  fixture.usageSource = source.id;

  // 60 sections that each cite the source in ordinary prose, and one that cites it in an explicit
  // claim. The article titles and section titles are written so that they sort in order.
  let text = 'Probe article.\n\n';
  for (let i = 1; i <= SECTIONS; i += 1) {
    text += `# Probe section ${String(i).padStart(3, '0')}\n\nText ${String(i)}.:cite{id=${uuidv7()} kind=paraphrase src="noetelia:source/${source.id}#pages=${String(i)}"}\n\n`;
  }
  text += `# Claim section\n\n:claim[Spacing beats massing.]{id=${uuidv7()}} :cite{id=${uuidv7()} kind=paraphrase src="noetelia:source/${source.id}"}\n`;
  const article = await ok<ArticleDto>(
    api(page, 'POST', '/articles', {
      title: 'Usage probe',
      language: 'en',
      home_folder_id: folder.id,
      document: { source: text },
    }),
    'article',
  );
  fixture.usageArticle = article.id;

  await test.step('the first page says it is not the whole list and offers more', async () => {
    await page.goto(`/sources/${source.id}`);
    const list = page.getByTestId('usage-list');
    await expect(list).toBeVisible();
    await expect(page.getByTestId('usage-foot')).toContainText('More places cite this source');
    await expect(page.getByTestId('usage-foot')).not.toContainText('complete list');
    expect(await list.locator('ul li').count()).toBe(50);
  });

  await test.step('every page is reachable and the end is stated only at the end', async () => {
    await page.getByTestId('usage-more').click();
    await expect(page.getByTestId('usage-foot')).toContainText('This is the complete list');
    await expect(page.getByTestId('usage-more')).toHaveCount(0);
    await expect(page.getByTestId('usage-list').locator('ul li')).toHaveCount(SECTIONS + 1);
    // citations of both kinds count: 60 in prose and 1 in a claim's sentence
    await expect(page.getByTestId('usage-foot')).toContainText(`${String(SECTIONS + 1)} citations`);
  });

  await test.step('a section on the second page opens that exact section', async () => {
    await page
      .getByTestId('usage-list')
      .getByRole('link', { name: /Probe section 058/u })
      .click();
    await expect(page).toHaveURL(new RegExp(`/articles/${article.id}#section-`, 'u'));
    const hash = new URL(page.url()).hash.slice(1);
    const heading = page.locator(`[id="${hash}"]`);
    await expect(heading).toHaveText('Probe section 058');
    await expect(heading).toBeInViewport();
  });

  await test.step('a citation removed from the saved text leaves the list', async () => {
    const current = await ok<
      ArticleDto & { document: { source: string; headings: { section_id: string | null }[] } }
    >(api(page, 'GET', `/articles/${article.id}?include=document`), 'article document');
    const revision = (await api<unknown>(page, 'GET', `/articles/${article.id}`)).etag ?? '';
    const edited = current.document.source.replace(
      /Text 58\.:cite\{[^}]*\}/u,
      'Text 58 without a citation.',
    );
    expect(edited).not.toBe(current.document.source);
    await ok(
      api(
        page,
        'PATCH',
        `/articles/${article.id}`,
        {
          document: {
            source: edited,
            section_ids: current.document.headings.map((h) => h.section_id),
          },
          change_class: 'editorial',
        },
        revision,
      ),
      'save',
    );
    await page.goto(`/sources/${source.id}`);
    await expect(page.getByTestId('usage-list')).toBeVisible();
    await page.getByTestId('usage-more').click();
    await expect(page.getByTestId('usage-foot')).toContainText('This is the complete list');
    await expect(page.getByTestId('usage-list').locator('ul li')).toHaveCount(SECTIONS);
    await expect(page.getByTestId('usage-list').getByText('Probe section 058')).toHaveCount(0);
  });
});

test('the reader: hierarchy, summaries, quotations, pinpoints, callouts and the reading width', async ({
  page,
}) => {
  await signIn(page);
  const mk = (title: string, family: string, year: number): Promise<Made> =>
    ok<Made>(
      api(page, 'POST', '/sources', {
        type: 'scientific_paper',
        csl: {
          title,
          author: [{ family, given: 'A' }],
          issued: { 'date-parts': [[year]] },
          type: 'article-journal',
        },
      }),
      `source ${title}`,
    );
  const ebbinghaus = await mk('Memory: a contribution', 'Ebbinghaus', 1885);
  const cepeda = await mk('Distributed practice', 'Cepeda', 2006);
  fixture.readerSource = cepeda.id;
  fixture.quoteSource = ebbinghaus.id;
  const q = uuidv7();
  const text = [
    'Spacing flattens the forgetting curve.',
    '',
    '# Spacing and forgetting',
    '',
    `Ebbinghaus described the loss as :cite[Savings fall steeply in the first hour]{id=${q} kind=quote src="noetelia:source/${ebbinghaus.id}#pages=106..107" passage="Savings fall steeply in the first hour"} before it levels off. A later study agrees.:cite{id=${uuidv7()} kind=paraphrase src="noetelia:source/${cepeda.id}#pages=354"} Spacing sessions out helps.:cite{id=${uuidv7()} kind=paraphrase src="noetelia:source/${cepeda.id}#pages=360..362&figure=2"}`,
    '',
    '## Why spacing works',
    '',
    'Retrieval after a delay is harder, and the effort strengthens memory.',
    '',
    '::::details[Why does a harder recall help?]',
    ':::callout{kind=warning}',
    'Only when the learner can still succeed.',
    ':::',
    '::::',
    '',
    '### Retrieval practice',
    '',
    'Testing yourself is itself a learning event.',
    '',
    '# Second top-level section',
    '',
    'No summary here, so the full text always shows.',
    '',
  ].join('\n');
  const article = await ok<ArticleDto>(
    api(page, 'POST', '/articles', {
      title: 'Reading probe',
      language: 'en',
      home_folder_id: fixture.folder,
      document: { source: text },
    }),
    'article',
  );
  fixture.readerArticle = article.id;
  await page.setViewportSize({ width: 1440, height: 900 });

  await test.step('the title outweighs the section headings, which are underlined', async () => {
    await page.goto(`/articles/${article.id}`);
    await expect(page.getByRole('heading', { name: 'Reading probe', level: 1 })).toBeVisible();
    const px = (selector: string): Promise<number> =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const sizes = {
      title: await px('.reader-title'),
      h2: await px('.reader h2[id^=section-]'),
      h3: await px('.reader h3[id^=section-]'),
    };
    expect(sizes.title).toBeGreaterThan(sizes.h2 * 1.4);
    expect(sizes.h2).toBeGreaterThan(sizes.h3);
    // the rule under a top-level heading belongs to the whole heading row
    const rule = await page
      .locator('.section[data-depth="1"] > .section__head')
      .first()
      .evaluate((el) => getComputedStyle(el).borderBottomWidth);
    expect(parseFloat(rule)).toBeGreaterThanOrEqual(2);
    // the reading text sits in its own bordered container, apart from the controls
    await expect(page.locator('.reader-surface')).toHaveCSS('border-top-width', '1px');
    await expect(page.locator('.reader-surface .reader')).toBeVisible();
    await expect(page.locator('.reader-surface')).toContainText('Spacing flattens');
    await expect(page.locator('.article-head .breadcrumb--quiet')).toBeVisible();
  });

  await test.step('the outline nests ## under # and ### under ##', async () => {
    await page.getByRole('button', { name: 'Outline', exact: true }).click();
    const outline = page.locator('#outline-pane');
    await expect(outline.getByRole('button', { name: 'x' })).toHaveCount(0);
    const depthOf = async (name: string): Promise<number> =>
      outline.getByRole('link', { name, exact: true }).evaluate((a) => {
        let depth = 0;
        for (let el = a.parentElement; el; el = el.parentElement)
          if (el.tagName === 'UL') depth += 1;
        return depth;
      });
    const top = await depthOf('Spacing and forgetting');
    expect(await depthOf('Why spacing works')).toBe(top + 1);
    expect(await depthOf('Retrieval practice')).toBe(top + 2);
    expect(await depthOf('Second top-level section')).toBe(top);
    // the section links stay
    await expect(outline.getByRole('link', { name: 'Why spacing works' })).toHaveAttribute(
      'href',
      /#section-/u,
    );
    // the toggle shows its state in words and in aria, not by colour alone
    const toggle = page.getByRole('button', { name: 'Hide outline' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(page.getByRole('button', { name: 'Outline', exact: true })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  await test.step('a quotation shows where it starts and ends; a paraphrase has no marks', async () => {
    const quote = page.locator('.reader q.quote');
    await expect(quote).toHaveCount(1);
    await expect(quote).toHaveText('Savings fall steeply in the first hour');
    const marks = await quote.evaluate((el) => [
      getComputedStyle(el, '::before').content,
      getComputedStyle(el, '::after').content,
    ]);
    expect(marks).toEqual(['open-quote', 'close-quote']);
  });

  await test.step('each citation shows its own pinpoint, also for a source cited twice', async () => {
    const markers = await page.locator('.reader .cite').allTextContents();
    expect(markers).toEqual(['[1, pp. 106–107]', '[2, p. 354]', '[2, pp. 360–362, fig. 2]']);
    // the list of sources at the end of the article says where each source is cited
    const uses = page.locator('#sources').locator('xpath=..').locator('.source-uses').last();
    await expect(uses).toContainText('p. 354');
    await expect(uses).toContainText('pp. 360–362, fig. 2');
    const quoted = page.locator('#sources').locator('xpath=..').locator('.source-uses').first();
    await expect(quoted).toContainText('Quotation');
    await expect(quoted).toContainText('pp. 106–107');
  });

  await test.step('a collapsible callout is one coloured box: the header stays, the text folds', async () => {
    const box = page.locator('details.callout');
    await expect(box).toHaveAttribute('data-kind', 'warning');
    const header = box.locator('summary');
    await expect(header).toBeVisible();
    await expect(box.locator('.callout__body')).toBeHidden();
    const closedBox = await box.boundingBox();
    await header.click();
    await expect(box.locator('.callout__body')).toBeVisible();
    await expect(header).toBeVisible();
    // the body is inside the same coloured box: the box grows, no second container appears
    const openBox = await box.boundingBox();
    expect(openBox?.height ?? 0).toBeGreaterThan(closedBox?.height ?? 0);
    expect(await page.locator('.reader details').count()).toBe(1);
    const bg = await box.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');
  });

  await test.step('a section summary is written in reading mode and changes Show', async () => {
    const section = page.locator('section.section', {
      has: page.getByRole('heading', { name: 'Why spacing works' }),
    });
    await expect(section.locator('.summary')).toHaveCount(0);
    await section.getByTestId('edit-summary').click();
    const dialog = page.getByRole('dialog', { name: 'Add section summary' });
    await dialog
      .getByLabel('Summary')
      .fill('A delay makes recall **harder**, so memory gains more.');
    await dialog.getByTestId('summary-save').click();
    await expect(section.locator('.summary')).toContainText('memory gains more');
    await expect(section.locator('.summary strong')).toHaveText('harder');
    // Full detail: the summary and the body are both there
    await expect(section.locator('.detail')).toBeVisible();
    // Summaries: the body is hidden, the summary and the heading stay; other sections keep theirs
    await page.getByRole('button', { name: 'Summaries', exact: true }).click();
    await expect(section.locator('.detail')).toBeHidden();
    await expect(section.locator('.summary')).toBeVisible();
    await expect(section.getByRole('heading', { name: 'Why spacing works' })).toBeVisible();
    await expect(page.getByText('No summary here, so the full text always shows.')).toBeVisible();
    // the article-wide TL;DR is not a section summary and shows in both modes
    await expect(page.locator('.reader .tldr')).toBeVisible();
    await page.getByRole('button', { name: 'Full detail' }).click();
    await expect(section.locator('.detail')).toBeVisible();
    // saved: still there after a reload, and the article text itself was not rewritten
    await page.reload();
    await expect(page.locator('.reader section .summary')).toHaveCount(1);
    const doc = await ok<{ document: { source: string } }>(
      api(page, 'GET', `/articles/${article.id}?include=document`),
      'document',
    );
    expect(doc.document.source).toContain('Retrieval after a delay is harder');
  });

  await test.step('the reading width is a cap; panels shrink the article; the safe zone is kept', async () => {
    const box = (selector: string): Promise<{ left: number; right: number; width: number }> =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, width: r.width };
        });
    const safe = async (): Promise<{ left: number; right: number }> => ({
      left: (await box('.brand')).left,
      right: (await box('.search-form')).right,
    });
    const open = async (outline: boolean, context: boolean): Promise<void> => {
      for (const name of ['Hide outline', 'Hide related and sources']) {
        const b = page.getByRole('button', { name, exact: true });
        if ((await b.count()) > 0) await b.click();
      }
      if (outline) await page.getByRole('button', { name: 'Outline', exact: true }).click();
      if (context) await page.getByRole('button', { name: 'Related and sources' }).click();
      await expect(page.locator('.pane--outline')).toHaveCount(outline ? 1 : 0);
      await expect(page.locator('.pane--context')).toHaveCount(context ? 1 : 0);
    };

    for (const width of [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/articles/${article.id}`);
      const zone = await safe();
      for (const setting of ['standard', 'none']) {
        await page.getByTestId('reading-width').selectOption(setting);
        const widths: Record<string, number> = {};
        for (const [outline, context] of [
          [false, false],
          [true, false],
          [false, true],
          [true, true],
        ] as const) {
          await open(outline, context);
          const surface = await box('.reader-surface');
          // never outside the logo-to-search safe zone, and never into the page gutters
          expect(surface.left).toBeGreaterThanOrEqual(zone.left - 1);
          expect(surface.right).toBeLessThanOrEqual(zone.right + 1);
          const article = await box('.reader-col');
          if (outline) {
            const pane = await box('.pane--outline');
            expect(pane.left).toBeGreaterThanOrEqual(zone.left - 1);
            expect(article.left - pane.right).toBeGreaterThanOrEqual(24);
          }
          if (context) {
            const pane = await box('.pane--context');
            expect(pane.right).toBeLessThanOrEqual(zone.right + 1);
            expect(pane.left - article.right).toBeGreaterThanOrEqual(24);
          }
          widths[`${String(outline)}-${String(context)}`] = Math.round(surface.width);
        }
        // open panels shrink the article; closing them gives the room back
        expect(widths['true-true']).toBeLessThanOrEqual(widths['true-false'] ?? 0);
        expect(widths['true-false']).toBeLessThanOrEqual(widths['false-false'] ?? 0);
        // where the cap is not already the limit, both panels take room from the article
        if (width === 1280 || setting === 'none') {
          expect(widths['true-true']).toBeLessThan(widths['false-false'] ?? 0);
        }
        if (setting === 'standard') {
          // a cap, not a width: with room to spare the article stops at the cap (50rem = 800px)
          expect(widths['false-false']).toBeLessThanOrEqual(801);
        } else if (width === 1920) {
          // no limit: only the cap goes; the article fills the safe zone between the gutters
          expect(widths['false-false']).toBeGreaterThan(1200);
          expect(widths['false-false']).toBeLessThanOrEqual(zone.right - zone.left + 1);
        }
      }
    }
  });

  await test.step('on a phone the layout is one column with the page padding', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/articles/${article.id}`);
    await expect(page.locator('.reader-surface')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByTestId('reading-width')).toBeHidden();
    const surface = await page.locator('.reader-surface').boundingBox();
    expect(surface?.x ?? 0).toBeGreaterThanOrEqual(8);
    expect((surface?.x ?? 0) + (surface?.width ?? 0)).toBeLessThanOrEqual(390 - 8 + 1);
  });
});

test('the editor reopens the dialog of an existing insert and the Tab setting works', async ({
  page,
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/articles/${fixture.readerArticle}/edit`);
  const editor = page.locator('.cm-content');
  await expect(editor).toBeVisible();

  const gotoLine = async (needle: string): Promise<void> => {
    const line = page.locator('.cm-line', { hasText: needle }).first();
    for (let i = 0; i < 40 && (await line.count()) === 0; i += 1) {
      await page.locator('.cm-scroller').evaluate((el) => {
        el.scrollTop += 300;
      });
    }
    await line.scrollIntoViewIfNeeded();
    await line.click();
    await page.keyboard.press('Home');
  };

  await test.step('the cursor in a callout offers to edit it, and the dialog is the Insert dialog', async () => {
    await gotoLine('Only when the learner');
    await expect(page.getByTestId('insert-hint')).toContainText('callout');
    await page.getByTestId('insert-hint-edit').click();
    const dialog = page.getByRole('dialog', { name: 'Edit callout' });
    await expect(dialog.getByRole('checkbox', { name: /Collapsible/u })).toBeChecked();
    await expect(dialog.getByLabel('Title for the collapsed callout')).toHaveValue(
      'Why does a harder recall help?',
    );
    await dialog.getByRole('radio', { name: /Tip/u }).check();
    await dialog
      .getByLabel('Text', { exact: true })
      .fill('A harder recall helps while it can succeed.');
    await dialog.getByTestId('callout-insert').click();
    await expect(editor).toContainText(':::callout{kind=tip}');
    await expect(editor).toContainText('A harder recall helps while it can succeed.');
    // one callout, not two: nothing was re-created
    expect(await page.locator('.cm-line', { hasText: ':::callout{' }).count()).toBe(1);
    await expect(page.locator('.problems h3')).toContainText('No problems found');
  });

  await test.step('the list of inserts reaches the others without knowing their syntax', async () => {
    await page.locator('#inserts-panel summary').click();
    const panel = page.locator('#inserts-panel');
    await expect(panel).toContainText('callout');
    await expect(panel.getByRole('button', { name: /^Edit/u })).not.toHaveCount(0);
  });

  await test.step('editing one citation leaves the shared source record unchanged', async () => {
    const etag = async (): Promise<string | null> =>
      (await api(page, 'GET', `/sources/${fixture.readerSource}`)).etag;
    const before = await etag();
    await page.locator('#citations-panel summary').click();
    await page.locator('#citations-panel').getByRole('button', { name: /^Edit/u }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Edit citation' });
    await expect(dialog).toContainText('apply to this citation only');
    await dialog.getByLabel('Pages').fill('201..203');
    await dialog.getByTestId('citation-submit').click();
    await expect(editor).toContainText('pages=201..203');
    expect(await etag()).toBe(before);
  });

  await test.step('editing a quote does not ask for the quoted words a second time', async () => {
    await gotoLine('Ebbinghaus described');
    await page.keyboard.press('Control+End');
    await page.locator('#citations-panel').getByRole('button', { name: /^Edit/u }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Edit citation' });
    await expect(dialog.getByTestId('quoted-text')).toContainText(
      'Savings fall steeply in the first hour',
    );
    await expect(dialog.getByLabel('Quoted passage')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });

  await test.step('a new quotation takes its verbatim passage from the marked article text', async () => {
    await gotoLine('Testing yourself');
    await page.keyboard.press('Shift+End');
    await page.getByRole('button', { name: /^Insert/u }).click();
    await page.getByTestId('insert-citation').click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByRole('button', { name: /Distributed practice/u })
      .first()
      .click();
    await dialog.getByLabel('Quote').check();
    // the marked text is the quoted text: nothing is asked for twice
    await expect(dialog.getByLabel('Quoted passage')).toHaveCount(0);
    await expect(dialog.getByLabel('Quoted text')).toHaveValue(
      'Testing yourself is itself a learning event.',
    );
    await dialog.getByLabel('Pages').fill('77');
    await dialog.getByTestId('citation-submit').click();
    await expect(editor).toContainText(':cite[Testing yourself is itself a learning event.]{id=');
    await expect(editor).toContainText('kind=quote');
    await expect(editor).toContainText('passage="Testing yourself is itself a learning event."');
    await expect(page.locator('.problems h3')).toContainText('No problems found');
  });

  await test.step('Control+Shift+M turns Tab indenting on and off, and Tab still moves focus when off', async () => {
    await gotoLine('Testing yourself');
    const state = async (): Promise<string | null> =>
      page.evaluate(() => window.localStorage.getItem('noetelia.tab-indents'));
    expect(await state()).not.toBe('on');
    await page.keyboard.press('Control+Shift+M');
    expect(await state()).toBe('on');
    await expect(page.getByTestId('tab-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Tab');
    await expect(page.locator('.cm-line', { hasText: 'Testing yourself' })).toHaveText(
      /^\s+:cite\[Testing yourself/u,
    );
    await page.keyboard.press('Control+Shift+M');
    expect(await state()).toBe('off');
    await expect(page.getByTestId('tab-toggle')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Tab');
    // focus left the editor: Tab is recoverable
    expect(await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null)).toBe(
      false,
    );
    // and the button does the same without a shortcut
    await page.getByTestId('tab-toggle').click();
    expect(await state()).toBe('on');
    await page.getByTestId('tab-toggle').click();
    expect(await state()).toBe('off');
  });

  await test.step('saving the edited text keeps the section summary written in reading mode', async () => {
    await page.getByRole('button', { name: /^Save/u }).click();
    await page
      .getByRole('dialog', { name: 'Save changes' })
      .getByRole('button', { name: /^Save$/u })
      .click();
    await expect(page.getByTestId('editor-status')).toContainText('Saved');
    await page.goto(`/articles/${fixture.readerArticle}`);
    await expect(page.locator('.reader .section .summary')).toContainText('memory gains more');
    await page.getByRole('button', { name: 'Summaries', exact: true }).click();
    await expect(page.locator('.reader .section .detail').first()).toBeHidden();
    await expect(page.locator('.reader .section .summary')).toBeVisible();
    // the callout edited in place is the saved one
    await page.getByRole('button', { name: 'Full detail' }).click();
    await expect(page.locator('.reader details.callout')).toHaveAttribute('data-kind', 'tip');
  });
});
