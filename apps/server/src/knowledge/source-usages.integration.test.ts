/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { browserHeaders } from '../test/auth-harness.ts';
import { insertFolder } from '../test/knowledge-support.ts';
import {
  guardTests,
  MISSING_ID,
  startSuite,
  type GuardEndpoint,
  type Suite,
} from '../test/organization-support.ts';
import { cite, citeAttributes, citeId, claimId, claimSpan } from '../test/provenance-support.ts';
import {
  ifMatch,
  makeArticle,
  makeSource,
  next,
  restoreIt,
  tokenOf,
  trashConfirmed,
  trashItem,
} from '../test/trash-support.ts';

/**
 * `source.usages` (`GET /api/v1/sources/{source_id}/usages`; docs/API_SPECIFICATION.md §14.6.7,
 * gap G-5, UN-EDIT-09, FR-SRC-008) end to end on a real PostgreSQL: documents are written through
 * the real REST operations, so the citation rows are the ones the revision writer derives, and the
 * expected rows are written out by hand. Every response is validated against `v1.yaml`.
 */

let s: Suite;
let folder: string;

beforeAll(async () => {
  s = await startSuite();
  folder = await insertFolder(s.harness.handle.db, { name: 'Usages' });
});

afterAll(async () => {
  await s.close();
});

interface Usage {
  article_id: string;
  article_title: string;
  section_id: string;
  section_title: string;
  citation_count: number;
}

const article = (title: string, source?: string) => makeArticle(s, folder, title, source);
const usagesPath = (sourceId: string, query = '') => `/api/v1/sources/${sourceId}/usages${query}`;

/** A prose citation: it belongs to no claim (the usual case). */
const prose = (source: string, text = 'A cited sentence.'): string =>
  `${text}${cite({ id: citeId(next()), sources: [source] })}`;

/** A citation attached to a claim (the explicit form). */
const claimed = (source: string, text = 'A claimed statement.'): string =>
  claimSpan(claimId(next()), `${text}${cite({ id: citeId(next()), sources: [source] })}`);

/** A block citation (`::cite`), always a quote. */
const block = (source: string): string =>
  `::cite{${citeAttributes({ id: citeId(next()), kind: 'quote', sources: [source], passage: 'Exact words.' })}}`;

async function usages(
  sourceId: string,
  query = '',
): Promise<{ items: Usage[]; next: string | null }> {
  const response = await s.me.get(usagesPath(sourceId, query));
  expect(response.status, response.text).toBe(200);
  const page = response.json<{ items: Usage[]; next_cursor: string | null }>();
  s.conforms('SourceUsagePage', page);
  return { items: page.items, next: page.next_cursor };
}

/** Walks every page with the given page size and returns all rows in order. */
async function walk(sourceId: string, limit: number): Promise<{ items: Usage[]; pages: number }> {
  const items: Usage[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const query = `?limit=${String(limit)}${cursor === null ? '' : `&cursor=${cursor}`}`;
    const page = await usages(sourceId, query);
    expect(page.items.length).toBeLessThanOrEqual(limit);
    items.push(...page.items);
    cursor = page.next;
    pages += 1;
    expect(pages).toBeLessThan(1000);
  } while (cursor !== null);
  return { items, pages };
}

const citationCountOf = async (sourceId: string): Promise<number> =>
  (await s.me.get(`/api/v1/sources/${sourceId}`)).json<{ citation_count: number }>().citation_count;

const sum = (rows: readonly Usage[]): number => rows.reduce((n, row) => n + row.citation_count, 0);

describe('rows: one per citing section, both citation types, aggregated without double counting', () => {
  it('returns article and section IDs and titles with the number of citations of each section', async () => {
    const source = (await makeSource(s, 'Cited source')).id;
    const other = (await makeSource(s, 'Another source')).id;
    const made = await article(
      'Plant biology',
      [
        '# Light reactions',
        '',
        // two prose citations and one claim-attached citation in ONE section: count 3
        prose(source),
        '',
        prose(source, 'Another prose sentence.'),
        '',
        claimed(source),
        '',
        '## Chlorophyll',
        '',
        // only the other source is cited here: no row for `source`
        prose(other),
        '',
        '### Pigments',
        '',
        claimed(source),
        '',
        '# Calvin cycle',
        '',
        'Nothing is cited here.',
        '',
        '# Summary',
        '',
        'A block quote follows.',
        '',
        block(source),
      ].join('\n'),
    );
    const [light, chlorophyll, pigments, calvin, summary] = made.sections.map((x) => x.id) as [
      string,
      string,
      string,
      string,
      string,
    ];
    expect(new Set([chlorophyll, calvin]).size).toBe(2);

    const response = await s.me.get(usagesPath(source));
    expect(response.status, response.text).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-cache');
    const page = response.json<{ items: Usage[]; next_cursor: string | null }>();
    s.conforms('SourceUsagePage', page);
    expect(page).toEqual({
      items: [
        {
          article_id: made.id,
          article_title: 'Plant biology',
          section_id: light,
          section_title: 'Light reactions',
          citation_count: 3,
        },
        {
          article_id: made.id,
          article_title: 'Plant biology',
          section_id: pigments,
          section_title: 'Pigments',
          citation_count: 1,
        },
        {
          article_id: made.id,
          article_title: 'Plant biology',
          section_id: summary,
          section_title: 'Summary',
          citation_count: 1,
        },
      ],
      next_cursor: null,
    });
    // the same totals as the counts of source.get, which counts distinct citations
    expect(await citationCountOf(source)).toBe(5);
    // the other source has its own, separate rows
    expect((await usages(other)).items.map((row) => [row.section_id, row.citation_count])).toEqual([
      [chlorophyll, 1],
    ]);
  });

  it('covers each citation type on its own: ordinary prose, claim-attached and block', async () => {
    const proseOnly = (await makeSource(s)).id;
    const claimOnly = (await makeSource(s)).id;
    const blockOnly = (await makeSource(s)).id;
    const made = await article(
      'Types',
      `# P\n\n${prose(proseOnly)}\n\n# C\n\n${claimed(claimOnly)}\n\n# B\n\nIntro to the quote.\n\n${block(blockOnly)}`,
    );
    const [p, c, b] = made.sections.map((x) => x.id) as [string, string, string];
    for (const [source, section, title] of [
      [proseOnly, p, 'P'],
      [claimOnly, c, 'C'],
      [blockOnly, b, 'B'],
    ] as const) {
      expect((await usages(source)).items).toEqual([
        {
          article_id: made.id,
          article_title: 'Types',
          section_id: section,
          section_title: title,
          citation_count: 1,
        },
      ]);
    }
    // the claim-attached citation also answers claim.list; the prose one has no claim at all
    const claims = (await s.me.get(`/api/v1/claims?source_id=${proseOnly}`)).json<{
      items: any[];
    }>();
    expect(claims.items).toEqual([]);
  });

  it('counts a citation once per source: twice in one citation is one, two sources are one each', async () => {
    const a = (await makeSource(s)).id;
    const b = (await makeSource(s)).id;
    const made = await article(
      'Multi',
      `# Both\n\nText.${cite({ id: citeId(next()), kind: 'synthesis', sources: [a, a, b] })}\n\nMore.${cite({ id: citeId(next()), sources: [b] })}`,
    );
    const section = made.sections[0]?.id ?? '';
    expect((await usages(a)).items.map((row) => [row.section_id, row.citation_count])).toEqual([
      [section, 1],
    ]);
    expect((await usages(b)).items.map((row) => [row.section_id, row.citation_count])).toEqual([
      [section, 2],
    ]);
    expect(await citationCountOf(a)).toBe(1);
    expect(await citationCountOf(b)).toBe(2);
  });

  it('answers an empty page for a source nobody cites', async () => {
    const lonely = (await makeSource(s)).id;
    expect(await usages(lonely)).toEqual({ items: [], next: null });
  });

  it('orders by article title (case-insensitive), then article, then section order', async () => {
    const source = (await makeSource(s)).id;
    const zebra = await article('zebra notes', `# Z\n\n${prose(source)}`);
    const alpha = await article(
      'Alpha notes',
      `# One\n\n${prose(source)}\n\n# Two\n\n${prose(source)}`,
    );
    const tieA = await article('Same title', `# T\n\n${prose(source)}`);
    const tieB = await article('Same title', `# T\n\n${prose(source)}`);
    const tied = [tieA.id, tieB.id].sort();
    const { items } = await usages(source);
    expect(items.map((row) => [row.article_title, row.section_title])).toEqual([
      ['Alpha notes', 'One'],
      ['Alpha notes', 'Two'],
      ['Same title', 'T'],
      ['Same title', 'T'],
      ['zebra notes', 'Z'],
    ]);
    expect(items.map((row) => row.article_id)).toEqual([
      alpha.id,
      alpha.id,
      tied[0],
      tied[1],
      zebra.id,
    ]);
  });
});

describe('pagination is complete and has no article cutoff', () => {
  it('yields every eligible section exactly once for any page size, over nested sections', async () => {
    const source = (await makeSource(s)).id;
    const expected: string[] = [];
    for (let n = 0; n < 7; n += 1) {
      const made = await article(
        `Paged ${String(n)}`,
        [
          `# A${String(n)}`,
          '',
          prose(source),
          '',
          `## B${String(n)}`,
          '',
          prose(source),
          '',
          `# C${String(n)}`,
          '',
          'No citation.',
          '',
          `# D${String(n)}`,
          '',
          claimed(source),
        ].join('\n'),
      );
      // sections come back in document order: A, B, C, D
      const [a, b, , d] = made.sections.map((x) => x.id) as [string, string, string, string];
      expected.push(a, b, d);
    }
    const reference = (await usages(source, '?limit=200')).items;
    expect(reference.map((row) => row.section_id)).toEqual(expected);
    for (const limit of [1, 2, 3, 5, 7, 20, 21, 22, 200]) {
      const walked = await walk(source, limit);
      expect(walked.items, `limit ${String(limit)}`).toEqual(reference);
      expect(new Set(walked.items.map((row) => row.section_id)).size).toBe(expected.length);
      expect(walked.pages).toBe(Math.ceil(expected.length / limit));
    }
    expect(sum(reference)).toBe(await citationCountOf(source));
  });

  it('is not cut off at 300 articles: 305 citing articles come back over every page size', async () => {
    const source = (await makeSource(s, 'Widely cited')).id;
    const ids: string[] = [];
    for (let start = 0; start < 305; start += 25) {
      const made = await Promise.all(
        Array.from({ length: Math.min(25, 305 - start) }, (_, k) =>
          article(`Wide ${String(start + k).padStart(4, '0')}`, `# S\n\n${prose(source)}`),
        ),
      );
      ids.push(...made.map((x) => x.sections[0]?.id ?? ''));
    }
    const walked = await walk(source, 200);
    expect(walked.pages).toBe(2);
    expect(walked.items).toHaveLength(305);
    expect(new Set(walked.items.map((row) => row.section_id))).toEqual(new Set(ids));
    expect(walked.items.map((row) => row.article_title)).toEqual(
      Array.from({ length: 305 }, (_, k) => `Wide ${String(k).padStart(4, '0')}`),
    );
    const small = await walk(source, 50);
    expect(small.items).toEqual(walked.items);
    expect(sum(walked.items)).toBe(305);
    expect(await citationCountOf(source)).toBe(305);
  });

  it('look-ahead: next_cursor is null on the last page even when it is exactly full', async () => {
    const source = (await makeSource(s)).id;
    await article('Exact', `# A\n\n${prose(source)}\n\n# B\n\n${prose(source)}`);
    const full = await usages(source, '?limit=2');
    expect(full.items).toHaveLength(2);
    expect(full.next).toBeNull();
    const part = await usages(source, '?limit=1');
    expect(part.next).not.toBeNull();
    const rest = await usages(source, `?limit=1&cursor=${part.next ?? ''}`);
    expect(rest.items).toHaveLength(1);
    expect(rest.next).toBeNull();
  });

  describe('every issued cursor conforms to the Cursor schema, for the longest titles and the deepest nesting', () => {
    /** Titles of 200 code points (the maximum) of characters that are 2, 3 and 4 bytes in UTF-8 and of JSON-escaped ones. */
    const longTitles: [string, string][] = [
      ['2-byte characters', 'ä'.repeat(200)],
      ['3-byte characters', '漢'.repeat(200)],
      ['4-byte characters', '😀'.repeat(200)],
      ['quotes and backslashes', '"\\'.repeat(100)],
    ];

    it.each(longTitles)(
      'walks every page at limit=1 for a 200-code-point title of %s with six levels of sections',
      async (_kind, title) => {
        expect(Array.from(title)).toHaveLength(200);
        const source = (await makeSource(s)).id;
        const document = (heading: string): string =>
          Array.from(
            { length: 6 },
            (_, level) => `${'#'.repeat(level + 1)} ${heading}${String(level)}\n\n${prose(source)}`,
          ).join('\n\n');
        // two articles with the same long title: the article ID is the tiebreaker after the key
        const first = await article(title, document('L'));
        const second = await article(title, document('M'));
        const expected = [first, second]
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .flatMap((made) => made.sections.map((x) => x.id));
        expect(expected).toHaveLength(12);

        const rows: Usage[] = [];
        let cursor: string | null = null;
        let pages = 0;
        const pageAfter = (
          after: string | null,
        ): Promise<{ items: Usage[]; next: string | null }> =>
          usages(source, `?limit=1${after === null ? '' : `&cursor=${after}`}`);
        do {
          const page = await pageAfter(cursor);
          expect(page.items).toHaveLength(1);
          rows.push(...page.items);
          if (page.next !== null) {
            expect(page.next).toMatch(/^[A-Za-z0-9_-]{1,1024}$/);
            expect(page.next.length).toBeLessThanOrEqual(1024);
          }
          cursor = page.next;
          pages += 1;
          expect(pages).toBeLessThan(50);
        } while (cursor !== null);

        expect(rows.map((row) => row.section_id)).toEqual(expected);
        expect(rows.every((row) => row.article_title === title)).toBe(true);
        expect(new Set(rows.map((row) => row.section_id)).size).toBe(12);
        expect(sum(rows)).toBe(await citationCountOf(source));
      },
    );

    it('orders titles that share their first 32 characters by article ID and still pages completely', async () => {
      const source = (await makeSource(s)).id;
      const prefix = 'a shared prefix of thirty-two ch';
      expect(Array.from(prefix)).toHaveLength(32);
      const early = await article(`${prefix} - Z`, `# S\n\n${prose(source)}`);
      const late = await article(`${prefix} - A`, `# S\n\n${prose(source)}`);
      const other = await article('Zzz after', `# S\n\n${prose(source)}`);
      const expected = [early, late]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((made) => made.sections[0]?.id ?? '');
      expected.push(other.sections[0]?.id ?? '');
      for (const limit of [1, 2, 3]) {
        const walked = await walk(source, limit);
        expect(
          walked.items.map((row) => row.section_id),
          `limit ${String(limit)}`,
        ).toEqual(expected);
      }
    });
  });

  it('refuses a cursor of another source, a tampered cursor, another principal and bad limits', async () => {
    const source = (await makeSource(s)).id;
    const other = (await makeSource(s)).id;
    await article('Cursors', `# A\n\n${prose(source)}${prose(other)}\n\n# B\n\n${prose(source)}`);
    const first = await usages(source, '?limit=1');
    const cursor = first.next ?? '';
    expect(cursor).not.toBe('');

    const foreign = await s.me.get(usagesPath(other, `?limit=1&cursor=${cursor}`));
    expect(s.problemOf(foreign, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'query',
      path: '/cursor',
      code: 'cursor_parameter_mismatch',
    });
    const tampered = await s.me.get(usagesPath(source, `?cursor=${cursor.slice(0, -2)}xx`));
    expect(s.problemOf(tampered, 400, 'invalid_request').errors?.[0]).toMatchObject({
      path: '/cursor',
      code: 'invalid_cursor',
    });
    // the cursor is bound to the principal it was issued to
    const agent = await s.as(s.agent, 'GET', usagesPath(source, `?limit=1&cursor=${cursor}`));
    expect(s.problemOf(agent, 400, 'invalid_request').errors?.[0]).toMatchObject({
      code: 'cursor_parameter_mismatch',
    });
    for (const query of ['?limit=0', '?limit=201', '?limit=x', '?foo=1', '?cursor=%20']) {
      const response = await s.me.get(usagesPath(source, query));
      expect(response.status, query).toBe(400);
      s.problemOf(response, 400, 'invalid_request');
    }
  });
});

describe('only current saved content counts: edits, removal, history', () => {
  /** A section write; one that removes a claim with citations needs the token of its dry run. */
  const edit = async (
    sectionId: string,
    body: string,
    confirm = false,
  ): Promise<{ revision: string }> => {
    const token = await tokenOf(s, `/api/v1/sections/${sectionId}`);
    const path = `/api/v1/sections/${sectionId}`;
    const payload = { body_source: body, change_class: 'editorial' };
    let headers = ifMatch(token);
    if (confirm) {
      const dry = await s.me.patch(`${path}?dry_run=true`, payload, headers);
      expect(dry.status, dry.text).toBe(200);
      headers = {
        ...headers,
        'x-confirmation-token': dry.json<{ confirmation_token: string }>().confirmation_token,
      };
    }
    const response = await s.me.patch(path, payload, headers);
    expect(response.status, response.text).toBe(200);
    return response.json<{ revision: string }>();
  };

  it('lowers the count when one citation is removed and drops the row with the last one', async () => {
    const source = (await makeSource(s)).id;
    const [first, claim, quote] = [prose(source), claimed(source), block(source)];
    const made = await article(
      'Removal',
      `# Section\n\n${first}\n\n${claim}\n\n${quote}\n\n# Stays\n\n${prose(source)}`,
    );
    const [target, stays] = made.sections.map((x) => x.id) as [string, string];
    const rows = async () =>
      (await usages(source)).items.map((x) => [x.section_id, x.citation_count]);
    expect(await rows()).toEqual([
      [target, 3],
      [stays, 1],
    ]);

    await edit(target, `${first}\n\n${claim}`);
    expect(await rows()).toEqual([
      [target, 2],
      [stays, 1],
    ]);
    expect(await citationCountOf(source)).toBe(3);

    // removing the claim-attached citation removes its claim: the write needs the confirmation
    await edit(target, first, true);
    expect(await rows()).toEqual([
      [target, 1],
      [stays, 1],
    ]);

    // the last citation of the section goes: the row disappears, the other section stays
    await edit(target, 'No citation any more.');
    expect(await rows()).toEqual([[stays, 1]]);
    expect(await citationCountOf(source)).toBe(1);

    // a document save through article.update has the same effect
    const articleToken = await tokenOf(s, `/api/v1/articles/${made.id}`);
    const saved = await s.me.patch(
      `/api/v1/articles/${made.id}`,
      {
        document: {
          source: '# Section\n\nNo citation.\n\n# Stays\n\nNone either.',
          section_ids: [target, stays],
        },
        change_class: 'editorial',
      },
      ifMatch(articleToken),
    );
    expect(saved.status, saved.text).toBe(200);
    expect(await usages(source)).toEqual({ items: [], next: null });
    expect(await citationCountOf(source)).toBe(0);
  });

  it('ignores historical revisions, and a revert brings the row back', async () => {
    const source = (await makeSource(s)).id;
    const made = await article('History', `# Section\n\n${prose(source)}`);
    const section = made.sections[0]?.id ?? '';
    const first = (
      await s.me.get(`/api/v1/revisions?entity_type=section&entity_id=${section}`)
    ).json<{ items: { id: string }[] }>().items[0];
    expect(first).toBeDefined();
    const edited = await edit(section, 'Nothing is cited in the current body.');
    // revision 1 still cites the source in its own snapshot, but history has no usages
    expect(await usages(source)).toEqual({ items: [], next: null });

    const revert = await s.me.post(
      `/api/v1/revisions/${first?.id ?? ''}/revert`,
      { change_class: 'editorial' },
      ifMatch(edited.revision),
    );
    expect(revert.status, revert.text).toBe(200);
    expect((await usages(source)).items.map((x) => [x.section_id, x.citation_count])).toEqual([
      [section, 1],
    ]);
  });

  it('a rejected write leaves the usages as they were', async () => {
    const source = (await makeSource(s)).id;
    const made = await article('Rejected', `# Section\n\n${prose(source)}`);
    const section = made.sections[0]?.id ?? '';
    const token = await tokenOf(s, `/api/v1/sections/${section}`);
    const rejected = await s.me.patch(
      `/api/v1/sections/${section}`,
      {
        body_source: `Cites nothing real.${cite({ id: citeId(next()), sources: [MISSING_ID] })}`,
        change_class: 'editorial',
      },
      ifMatch(token),
    );
    expect(rejected.status).toBe(400);
    expect((await usages(source)).items.map((x) => [x.section_id, x.citation_count])).toEqual([
      [section, 1],
    ]);
  });

  it('a citation moves with its section when the section is moved to another article position', async () => {
    const source = (await makeSource(s)).id;
    const made = await article(
      'Moving',
      `# First\n\n${prose(source)}\n\n# Second\n\n${prose(source)}\n\n${prose(source)}`,
    );
    const [first, second] = made.sections.map((x) => x.id) as [string, string];
    const token = await tokenOf(s, `/api/v1/sections/${second}`);
    const moved = await s.me.patch(
      `/api/v1/sections/${second}`,
      { position: 0, change_class: 'editorial' },
      ifMatch(token),
    );
    expect(moved.status, moved.text).toBe(200);
    expect((await usages(source)).items.map((x) => [x.section_id, x.citation_count])).toEqual([
      [second, 2],
      [first, 1],
    ]);
  });
});

describe('lifecycle: trashed content and sources are invisible, and come back with the restore', () => {
  it('hides a trashed section with its subsections, and a restore brings them back', async () => {
    const source = (await makeSource(s)).id;
    const made = await article(
      'Trashing sections',
      `# Keep\n\n${prose(source)}\n\n# Gone\n\n${prose(source)}\n\n## Child of gone\n\n${prose(source)}\n\n${prose(source)}`,
    );
    const [keep, gone, child] = made.sections.map((x) => x.id) as [string, string, string];
    expect((await usages(source)).items.map((x) => x.section_id)).toEqual([keep, gone, child]);
    expect(await citationCountOf(source)).toBe(4);

    const token = await tokenOf(s, `/api/v1/sections/${gone}`);
    const deleted = await trashConfirmed(s, `/api/v1/sections/${gone}`, token);
    expect(deleted.status, deleted.text).toBe(200);
    expect((await usages(source)).items.map((x) => [x.section_id, x.citation_count])).toEqual([
      [keep, 1],
    ]);
    expect(await citationCountOf(source)).toBe(1);
    expect((await walk(source, 1)).items.map((x) => x.section_id)).toEqual([keep]);

    const entry = await trashItem(s, gone);
    const restored = await restoreIt(s, gone, String(entry.revision));
    expect(restored.status, restored.text).toBe(200);
    expect((await usages(source)).items.map((x) => [x.section_id, x.citation_count])).toEqual([
      [keep, 1],
      [gone, 1],
      [child, 2],
    ]);
  });

  it('hides a trashed subsection while its live parent stays listed', async () => {
    const source = (await makeSource(s)).id;
    const made = await article(
      'Trashing a child',
      `# Parent\n\n${prose(source)}\n\n## Kid\n\n${prose(source)}\n\n## Sibling\n\n${prose(source)}`,
    );
    const [parent, kid, sibling] = made.sections.map((x) => x.id) as [string, string, string];
    expect((await usages(source)).items.map((x) => x.section_id)).toEqual([parent, kid, sibling]);
    const token = await tokenOf(s, `/api/v1/sections/${kid}`);
    expect((await trashConfirmed(s, `/api/v1/sections/${kid}`, token)).status).toBe(200);
    expect((await usages(source)).items.map((x) => x.section_id)).toEqual([parent, sibling]);
    expect(await citationCountOf(source)).toBe(2);
  });

  it('hides every section of a trashed article, and a restore brings them back', async () => {
    const source = (await makeSource(s)).id;
    const visible = await article('Visible', `# V\n\n${prose(source)}`);
    const doomed = await article('Doomed', `# D1\n\n${prose(source)}\n\n# D2\n\n${prose(source)}`);
    expect((await usages(source)).items).toHaveLength(3);

    const token = await tokenOf(s, `/api/v1/articles/${doomed.id}`);
    expect((await trashConfirmed(s, `/api/v1/articles/${doomed.id}`, token)).status).toBe(200);
    expect((await usages(source)).items.map((x) => x.article_id)).toEqual([visible.id]);
    expect(await citationCountOf(source)).toBe(1);

    const entry = await trashItem(s, doomed.id);
    expect((await restoreIt(s, doomed.id, String(entry.revision))).status).toBe(200);
    expect((await usages(source)).items).toHaveLength(3);
  });

  it('answers 404 for a missing, a trashed and a malformed source, and the trash leaves no trace', async () => {
    const source = (await makeSource(s)).id;
    await article('Cites the trashed', `# S\n\n${prose(source)}`);
    expect((await usages(source)).items).toHaveLength(1);

    s.problemOf(await s.me.get(usagesPath(MISSING_ID)), 404, 'not_found');
    const malformed = await s.me.get(usagesPath('not-a-uuid'));
    expect(s.problemOf(malformed, 400, 'invalid_request').errors?.[0]).toMatchObject({
      location: 'path',
    });

    const token = await tokenOf(s, `/api/v1/sources/${source}`);
    expect((await trashConfirmed(s, `/api/v1/sources/${source}`, token)).status).toBe(200);
    // the same 404 as a source that never existed: nothing about its former usages leaks
    const trashed = await s.me.get(usagesPath(source));
    const missing = await s.me.get(usagesPath(MISSING_ID));
    expect(trashed.status).toBe(404);
    expect({ ...trashed.json<any>(), request_id: '' }).toEqual({
      ...missing.json<any>(),
      request_id: '',
    });
    const cursorless = await s.me.get(usagesPath(source, '?limit=1'));
    expect(cursorless.status).toBe(404);

    // restoring the source restores its usages
    const entry = await trashItem(s, source);
    expect((await restoreIt(s, source, String(entry.revision))).status).toBe(200);
    expect((await usages(source)).items).toHaveLength(1);
  });
});

describe('authentication, principal type and scope (card v0.2-14 checks for every new endpoint)', () => {
  let sourceId = '';
  let citingSection = '';

  beforeAll(async () => {
    sourceId = (await makeSource(s, 'Guarded')).id;
    const made = await article('Guarded', `# S\n\n${prose(sourceId)}`);
    citingSection = made.sections[0]?.id ?? '';
  });

  const endpoints = (): readonly GuardEndpoint[] => [
    {
      name: 'source.usages',
      method: 'GET',
      path: () => usagesPath(sourceId),
      agent: true,
      scopes: ['knowledge:read'],
    },
  ];
  guardTests(() => s, endpoints);

  it('every principal with knowledge:read sees the same rows; no scope implies it', async () => {
    const expected = (await usages(sourceId)).items;
    expect(expected.map((x) => x.section_id)).toEqual([citingSection]);
    for (const client of [s.agent, s.readOnlyAgent, s.device]) {
      const response = await s.as(client, 'GET', usagesPath(sourceId));
      expect(response.status, response.text).toBe(200);
      const page = response.json<{ items: Usage[]; next_cursor: string | null }>();
      s.conforms('SourceUsagePage', page);
      expect(page.items).toEqual(expected);
    }
    for (const scopes of [['knowledge:write'], ['knowledge:delete'], ['learning:read']] as const) {
      const client = await s.client('agent', scopes);
      const refused = await s.as(client, 'GET', usagesPath(sourceId));
      expect(s.problemOf(refused, 403, 'insufficient_scope').required_scopes).toEqual([
        'knowledge:read',
      ]);
    }
  });

  it('checks the scope before the source is looked up: no existence oracle', async () => {
    const refused = await s.as(s.writeOnlyAgent, 'GET', usagesPath(MISSING_ID));
    s.problemOf(refused, 403, 'insufficient_scope');
    const real = await s.as(s.writeOnlyAgent, 'GET', usagesPath(sourceId));
    s.problemOf(real, 403, 'insufficient_scope');
    const unauthenticated = await s.harness.http('GET', usagesPath(MISSING_ID));
    s.problemOf(unauthenticated, 401, 'unauthenticated');
  });

  it('is read-only: no other method exists on the path', async () => {
    for (const [method, body] of [
      ['POST', {}],
      ['PATCH', {}],
      ['PUT', {}],
      ['DELETE', undefined],
    ] as const) {
      const response = await s.harness.http(method, usagesPath(sourceId), {
        headers: {
          ...browserHeaders(s.owner, {}),
          'content-type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json',
        },
        ...(body === undefined ? {} : { body }),
      });
      expect([404, 405], `${method} ${response.text}`).toContain(response.status);
    }
  });
});
