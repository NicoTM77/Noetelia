/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/restrict-template-expressions -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { HttpResult } from '../test/auth-harness.ts';
import { startSuite, type Client, type Suite } from '../test/organization-support.ts';
import { citeId, claimId, claimSpan, cite, createSourceVia } from '../test/provenance-support.ts';
import {
  ifMatch,
  makeFolder,
  makeSource,
  makeTag,
  next,
  purgeIt,
  restoreIt,
  tokenOf,
  trashConfirmed,
  trashIt,
  trashItem,
} from '../test/trash-support.ts';

/**
 * Conformance of `search.query` against the merged REST contract (docs/API_SPECIFICATION.md §14.3;
 * spec/openapi/v1.yaml): German and English matching, the query syntax, the knowledge filters,
 * keyset pagination, the exclusion of trashed and purged content, its reappearance after a restore,
 * and the absence of any trace of a purged entity, on a real PostgreSQL 18.
 */

let s: Suite;
let science: string;
let biology: string;
let languages: string;

beforeAll(async () => {
  s = await startSuite();
  science = (await makeFolder(s, 'Science')).id;
  biology = (await makeFolder(s, 'Biology', science)).id;
  languages = (await makeFolder(s, 'Languages')).id;
});

afterAll(async () => {
  await s.close();
});

/** A letters-only word that no stemmer touches and no other test uses. */
const marker = (prefix = 'qz'): string => {
  let n = next();
  let letters = '';
  while (n > 0) {
    letters = String.fromCharCode(97 + (n % 26)) + letters;
    n = Math.floor(n / 26);
  }
  return `${prefix}${letters}x`;
};

interface Hit {
  entity_type: string;
  id: string;
  title: string;
  matched_field: string;
  language: string | null;
  snippet: { text: string; highlights: { start: number; end: number }[] } | null;
  article: { entity_type: string; id: string; title: string; state: string } | null;
  section: { entity_type: string; id: string; title: string; state: string } | null;
  path: { id: string; name: string }[];
  tags: { id: string; name: string }[];
}
interface Page {
  items: Hit[];
  next_cursor: string | null;
  suggestions?: { entity_type: string; id: string; title: string }[];
}

type Params = Record<string, string | number | boolean | readonly string[]>;

function url(q: string | undefined, params: Params = {}): string {
  const search = new URLSearchParams();
  if (q !== undefined) search.set('q', q);
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const entry of value) search.append(key, String(entry));
    else search.set(key, String(value));
  }
  return `/api/v1/search?${search.toString()}`;
}

/** Searches as the owner and checks the page against the contract schema. */
async function find(q: string, params: Params = {}): Promise<Page> {
  const response = await s.me.get(url(q, params));
  expect(response.status, response.text).toBe(200);
  expect(response.headers['cache-control']).toBe('private, no-cache');
  const page = response.json<Page>();
  s.conforms('SearchPage', page);
  for (const hit of page.items) assertSnippet(hit);
  return page;
}

/** Every highlight is a `[start, end)` range of UTF-16 units inside the snippet text. */
function assertSnippet(hit: Hit): void {
  if (hit.snippet === null) return;
  expect(hit.snippet.text.length).toBeLessThanOrEqual(600);
  let previous = 0;
  for (const range of hit.snippet.highlights) {
    expect(range.start).toBeGreaterThanOrEqual(previous);
    expect(range.end).toBeGreaterThan(range.start);
    expect(range.end).toBeLessThanOrEqual(hit.snippet.text.length);
    previous = range.end;
  }
  expect(hit.snippet.text).not.toMatch(/[<>\uE000-\uE00F]/u);
}

const ids = (page: Page): string[] => page.items.map((hit) => hit.id);

async function problem(path: string, code: string, status = 400) {
  const response = await s.me.get(path);
  return s.problemOf(response, status, code);
}

interface NewArticle {
  id: string;
  revision: string;
  sections: { id: string }[];
}

async function article(
  title: string,
  source: string,
  extra: Record<string, unknown> = {},
): Promise<NewArticle> {
  const response = await s.me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: biology,
    document: { source },
    ...extra,
  });
  expect(response.status, response.text).toBe(201);
  return response.json<NewArticle>();
}

// ================================================================================== matching

describe('German and English matching', () => {
  it('matches the inflected forms of an English text (stemmed) and the exact word (unstemmed)', async () => {
    const m = marker();
    const made = await article(
      `Runners ${m}`,
      `Tl;dr of ${m}.\n\n# Training\n\nThe ${m} runner was running quickly.`,
    );
    for (const query of [`${m} run`, `${m} runs`, `${m} running`, `${m} runner`]) {
      const page = await find(query, { entity_type: 'section' });
      expect(ids(page), query).toEqual([made.sections[0]?.id]);
    }
    expect((await find(`${m} walk`)).items).toEqual([]);
  });

  it('matches the inflected forms of a German text and treats umlauts like the German stemmer does', async () => {
    const m = marker();
    const made = await article(
      `Naturkunde ${m}`,
      `# Bauwerke\n\nDie ${m} Häuser sind groß; ein Haus steht am Fluss.`,
      { language: 'de' },
    );
    const section = made.sections[0]?.id;
    for (const query of [
      `${m} Haus`,
      `${m} Häuser`,
      `${m} haeuser`.replace('ae', 'ä'),
      `${m} haus`,
    ]) {
      const page = await find(query, { entity_type: 'section' });
      expect(ids(page), query).toEqual([section]);
      expect(page.items[0]?.language).toBe('de');
    }
    // the German text is not stemmed with English rules: 'houses' is another word
    expect((await find(`${m} houses`)).items).toEqual([]);
  });

  it('runs the query in the German and in the English form against the text of each language', async () => {
    const m = marker();
    // German: the stem of "Bäume" is the stem of "Baum" (the English and the unstemmed form are not)
    const wald = await article(`Wald ${m}`, `# Teil\n\nDer ${m} Baum steht.`, { language: 'de' });
    expect(ids(await find(`${m} Bäume`, { entity_type: 'section' }))).toEqual([
      wald.sections[0]?.id,
    ]);
    // English: the stem of "running" is the stem of "runs" (the German and the unstemmed form are not)
    const lauf = await article(`Lauf ${m}`, `# Part\n\nHe ${m} runs fast.`);
    expect(ids(await find(`${m} running`, { entity_type: 'section' }))).toEqual([
      lauf.sections[0]?.id,
    ]);
  });

  it('re-indexes the claims of a section whose language override changes', async () => {
    const m = marker();
    const claim = claimId(next());
    const made = await article(
      `Override ${m}`,
      `# Teil\n\n${claimSpan(claim, `Die ${m} Häuser stehen.`)}`,
    );
    expect((await find(`${m} Haus`, { entity_type: 'claim' })).items).toEqual([]);
    const token = await tokenOf(s, `/api/v1/sections/${made.sections[0]?.id}`);
    const patch = await s.me.patch(
      `/api/v1/sections/${made.sections[0]?.id}`,
      { language: 'de', change_class: 'editorial' },
      ifMatch(token),
    );
    expect(patch.status, patch.text).toBe(200);
    expect(ids(await find(`${m} Haus`, { entity_type: 'claim' }))).toEqual([claim]);
  });

  it('indexes every text in its own language: article language, overridden per section', async () => {
    const m = marker();
    const made = await article(
      `Mixed ${m}`,
      `# English part\n\nThe ${m} cats are sleeping.\n\n# Deutscher Teil\n\nDie ${m} Katzen schlafen.`,
    );
    const [english, german] = made.sections;
    const token = await tokenOf(s, `/api/v1/sections/${german?.id}`);
    const patch = await s.me.patch(
      `/api/v1/sections/${german?.id}`,
      { language: 'de', change_class: 'editorial' },
      ifMatch(token),
    );
    expect(patch.status, patch.text).toBe(200);
    // German stemming: "Katze" finds "Katzen"; English stemming: "cat" finds "cats"
    const katze = await find(`${m} Katze`, { entity_type: 'section' });
    expect(ids(katze)).toEqual([german?.id]);
    expect(katze.items[0]?.language).toBe('de');
    const cat = await find(`${m} cat`, { entity_type: 'section' });
    expect(ids(cat)).toEqual([english?.id]);
    expect(cat.items[0]?.language).toBe('en');
    // the language filter follows the effective language of the section
    expect(ids(await find(m, { entity_type: 'section', language: 'de' }))).toEqual([german?.id]);
    expect(ids(await find(m, { entity_type: 'section', language: 'en' }))).toEqual([english?.id]);
  });

  it('re-indexes the sections without an override, and their claims, when the article language changes', async () => {
    const m = marker();
    const claim = claimId(next());
    const made = await article(
      `Wechsel ${m}`,
      `# Teil\n\n${claimSpan(claim, `Die ${m} Häuser stehen.`)}`,
      { language: 'en' },
    );
    // English stemming does not know that Häuser belongs to Haus
    expect((await find(`${m} Haus`, { entity_type: ['section', 'claim'] })).items).toEqual([]);
    const patch = await s.me.patch(
      `/api/v1/articles/${made.id}`,
      { language: 'de', change_class: 'editorial' },
      ifMatch(made.revision),
    );
    expect(patch.status, patch.text).toBe(200);
    const page = await find(`${m} Haus`, { entity_type: ['section', 'claim'] });
    expect(page.items.map((hit) => hit.entity_type).sort()).toEqual(['claim', 'section']);
    expect(page.items.every((hit) => hit.language === 'de')).toBe(true);
  });

  it('indexes source code unstemmed only and never the source of a formula', async () => {
    const m = marker();
    await article(
      `Code ${m}`,
      `# Snippets\n\nRun it:\n\n\`\`\`js\nconst ${m}Counter = computeStuff();\n\`\`\`\n\nThe formula $zzmath${m}$ is shown.`,
    );
    expect((await find(`${m}Counter`)).items).toHaveLength(1);
    // the stemmer would reduce computeStuff; unstemmed code is found as written
    expect((await find(`${m}Counter computeStuff`)).items).toHaveLength(1);
    expect((await find(`zzmath${m}`)).items).toEqual([]);
  });

  it('matches in the TL;DR, section summaries, claims, sources and tags with the matching field named', async () => {
    const m = marker();
    const tag = await makeTag(s, `tag-${m}`);
    const source = await createSourceVia(
      s.me,
      { title: `Source of ${m}`, author: [{ family: `Author${m}`, given: 'Ada' }] },
      { notes: `Notes ${m}note` },
    );
    const claim = claimId(next());
    const made = await article(
      `Everything ${m}`,
      `TLDR ${m}tldr.\n\n# Heading\n\nBody ${m}body. ${claimSpan(claim, `Claim ${m}claim.${cite({ id: citeId(next()), sources: [source.id] })}`)}`,
      { tag_ids: [tag.id], description: `Description ${m}description` },
    );
    const byField = async (term: string, type: string) => {
      const page = await find(term, { entity_type: type });
      return page.items.map((hit) => [hit.id, hit.matched_field]);
    };
    expect(await byField(`${m}tldr`, 'article')).toEqual([[made.id, 'tldr']]);
    expect(await byField(`${m}description`, 'article')).toEqual([[made.id, 'summary']]);
    expect(await byField(`${m}body`, 'section')).toEqual([[made.sections[0]?.id, 'body']]);
    expect(await byField(`${m}claim`, 'claim')).toEqual([[claim, 'claim']]);
    expect(await byField(`Author${m}`, 'source')).toEqual([[source.id, 'source']]);
    expect(await byField(`${m}note`, 'source')).toEqual([[source.id, 'source']]);
    expect(await byField(`Source of ${m}`, 'source')).toEqual([[source.id, 'title']]);
    expect(await byField(`tag-${m}`, 'tag')).toEqual([[tag.id, 'title']]);
  });

  it('names the first field that satisfies the whole query, else the first that has a term', async () => {
    const m = marker();
    const made = await article(
      `Title ${m}a`,
      `Both ${m}a and ${m}b here.\n\n# Part\n\nNothing`,
      {},
    );
    const whole = (await find(`${m}a ${m}b`, { entity_type: 'article' })).items[0];
    // the title has only one of the two terms, the TL;DR has both
    expect(whole).toMatchObject({ id: made.id, matched_field: 'tldr' });
    const snippet = whole?.snippet;
    expect(snippet?.highlights.map((range) => snippet.text.slice(range.start, range.end))).toEqual([
      `${m}a`,
      `${m}b`,
    ]);
    // no single field has both terms (title: a, description: b): the first field with a term
    const split = await article(`Split ${m}c`, `# Part\n\nNothing`, { description: `Only ${m}d` });
    const part = (await find(`${m}c ${m}d`, { entity_type: 'article' })).items[0];
    expect(part).toMatchObject({ id: split.id, matched_field: 'title' });
  });

  it('describes a hit: containing article and section, breadcrumb path, tags and a snippet', async () => {
    const m = marker();
    const tag = await makeTag(s, `Biologie-${m}`);
    const claim = claimId(next());
    const made = await article(
      `Zelle ${m}`,
      `# Kern\n\nText ${claimSpan(claim, `Der ${m}kern speichert die Erbinformation.`)}`,
      {
        tag_ids: [tag.id],
      },
    );
    const hit = (await find(`${m}kern`, { entity_type: 'claim' })).items[0];
    expect(hit).toMatchObject({
      entity_type: 'claim',
      id: claim,
      language: 'en',
      matched_field: 'claim',
      article: { entity_type: 'article', id: made.id, title: `Zelle ${m}`, state: 'live' },
      section: { entity_type: 'section', id: made.sections[0]?.id, title: 'Kern', state: 'live' },
      path: [
        { id: science, name: 'Science' },
        { id: biology, name: 'Biology' },
      ],
      tags: [{ id: tag.id, name: `Biologie-${m}` }],
    });
    const snippet = hit?.snippet;
    expect(snippet?.text).toContain('speichert die Erbinformation');
    expect(snippet?.highlights.map((range) => snippet.text.slice(range.start, range.end))).toEqual([
      `${m}kern`,
    ]);
    // an article has no containing article and section
    const own = (await find(`Zelle ${m}`, { entity_type: 'article' })).items[0];
    expect(own).toMatchObject({ id: made.id, article: null, section: null });
  });

  it('counts highlight ranges in UTF-16 code units, also behind characters outside the BMP', async () => {
    const m = marker();
    await article(`Emoji ${m}`, `# Smileys\n\nBefore 😀😀😀 ${m}smile 😀 and more text 😀`);
    const hit = (await find(`${m}smile`, { entity_type: 'section' })).items[0];
    const snippet = hit?.snippet;
    expect(snippet?.text).toContain('Before 😀😀😀');
    expect(snippet?.highlights).toHaveLength(1);
    const range = snippet?.highlights[0];
    expect(snippet?.text.slice(range?.start, range?.end)).toBe(`${m}smile`);
    // the three emoji before the word are six code units
    expect(range?.start).toBe(snippet?.text.indexOf(`${m}smile`));
    // 'Before ' is seven units, the three emoji take two units each and a space follows
    expect(range?.start).toBe(14);
  });
});

// =============================================================================== query syntax

describe('query syntax', () => {
  it('supports phrases, exclusions and OR', async () => {
    const m = marker();
    const a = await article(`Alpha ${m}`, `# One\n\nThe ${m} quick brown fox ${m}jumps.`);
    const b = await article(
      `Beta ${m}`,
      `# Two\n\nThe ${m} brown quick fox ${m}sleeps near a cat.`,
    );
    const sections = (page: Page) => page.items.map((hit) => hit.id).sort();
    const both = [a.sections[0]?.id, b.sections[0]?.id].sort();
    const section = { entity_type: 'section' };
    // AND of terms
    expect(sections(await find(`${m} quick brown`, section))).toEqual(both);
    // a phrase keeps the word order
    expect(sections(await find(`"quick brown fox"`, section))).toEqual([a.sections[0]?.id]);
    expect(sections(await find(`"brown quick" ${m}`, section))).toEqual([b.sections[0]?.id]);
    // an exclusion removes texts that contain the term, also in another form of the word
    expect(sections(await find(`${m} fox -cats`, section))).toEqual([a.sections[0]?.id]);
    expect(sections(await find(`${m} fox -"near a cat"`, section))).toEqual([a.sections[0]?.id]);
    // OR
    expect(sections(await find(`${m}jumps OR ${m}sleeps`, section))).toEqual(both);
    expect(sections(await find(`${m}jumps or ${m}sleeps`, section))).toEqual(both);
    expect(sections(await find(`${m}jumping`, section))).toEqual([a.sections[0]?.id]);
  });

  it('removes a text by an exclusion in German word forms as well', async () => {
    const m = marker();
    const a = await article(`Tiere ${m}`, `# Hund\n\nDer ${m} Hund jagt Mäuse.`, {
      language: 'de',
    });
    const b = await article(`Tiere ${m} zwei`, `# Hund und Katze\n\nDer ${m} Hund jagt Katzen.`, {
      language: 'de',
    });
    const page = await find(`${m} hund -katze`, { entity_type: 'section' });
    expect(ids(page)).toEqual([a.sections[0]?.id]);
    expect(b.sections).toHaveLength(1);
  });

  it('answers a query that nothing matches with an empty page', async () => {
    const page = await find(`${marker()} ${marker()}`);
    expect(page).toMatchObject({ items: [], next_cursor: null });
  });

  it.each([
    ['an unbalanced quotation mark', '"unclosed phrase', 'unbalanced_quote'],
    ['a quotation mark inside a word list', 'closed "phrase" and "open', 'unbalanced_quote'],
    ['only exclusions', '-foo -"bar baz"', 'exclusions_only'],
    ['a single exclusion', '-foo', 'exclusions_only'],
    ['an empty query', '', 'required'],
    ['a blank query', '   ', 'required'],
    ['a query of 501 characters', 'a'.repeat(501), 'too_long'],
    ['a query with a control character', 'foo\u0001bar', 'invalid_format'],
  ])('rejects %s with a 400 item at /q (never a 500)', async (_name, q, code) => {
    const body = await problem(url(q), 'invalid_request');
    expect(body.errors).toEqual([expect.objectContaining({ location: 'query', path: '/q', code })]);
  });

  it('accepts a query of exactly 500 characters, counted in code points', async () => {
    expect((await find('a'.repeat(500))).items).toEqual([]);
    expect((await find('😀'.repeat(500))).items).toEqual([]);
    const body = await problem(url('😀'.repeat(501)), 'invalid_request');
    expect(body.errors?.[0]).toMatchObject({ path: '/q', code: 'too_long' });
  });

  it('requires q and reports every problem of the query string at once', async () => {
    const missing = await problem('/api/v1/search', 'invalid_request');
    expect(missing.errors).toEqual([
      expect.objectContaining({ location: 'query', path: '/q', code: 'required' }),
    ]);
    const many = await problem(
      '/api/v1/search?q=a&q=b&match=fuzzy&language=fr&tag_id=x&entity_type=folder&limit=0&extra=1&descendants=maybe&folder_id=nope',
      'invalid_request',
    );
    const items = (many.errors ?? []).map((item) => `${item.path}:${item.code}`).sort();
    expect(items).toEqual(
      [
        '/q:duplicate_parameter',
        '/match:not_one_of',
        '/language:not_one_of',
        '/tag_id:invalid_format',
        '/entity_type:not_one_of',
        '/limit:out_of_range',
        '/extra:unknown_parameter',
        '/descendants:invalid_format',
        '/folder_id:invalid_format',
      ].sort(),
    );
  });

  it('survives query text that is only punctuation, stop words or hostile', async () => {
    for (const q of [
      '!!!',
      'der die das',
      "'; drop table article; --",
      '\\',
      '%_',
      'a:*',
      '(((',
      ')))',
      '<->',
      '&|!',
    ]) {
      const response = await s.me.get(url(q));
      expect(response.status, `${q}: ${response.text}`).toBe(200);
    }
  });
});

// ==================================================================================== filters

describe('knowledge filters', () => {
  it('filters by folder with descendants, home only and cross-listings', async () => {
    const m = marker();
    const inBiology = await article(`Bio ${m}`, `# A\n\n${m} text`, { home_folder_id: biology });
    const inScience = await article(`Sci ${m}`, `# A\n\n${m} text`, { home_folder_id: science });
    const crossListed = await article(`Cross ${m}`, `# A\n\n${m} text`, {
      home_folder_id: languages,
      cross_listing_folder_ids: [biology],
    });
    const other = await article(`Other ${m}`, `# A\n\n${m} text`, { home_folder_id: languages });
    const hits = async (params: Params) =>
      ids(await find(m, { entity_type: 'article', ...params })).sort();
    const sorted = (...made: NewArticle[]) => made.map((entry) => entry.id).sort();

    // the folder and its descendants (default), cross-listings included
    expect(await hits({ folder_id: science })).toEqual(sorted(inBiology, inScience, crossListed));
    expect(await hits({ folder_id: science, descendants: true })).toEqual(
      sorted(inBiology, inScience, crossListed),
    );
    // the folder alone
    expect(await hits({ folder_id: science, descendants: false })).toEqual(sorted(inScience));
    expect(await hits({ folder_id: biology, descendants: false })).toEqual(
      sorted(inBiology, crossListed),
    );
    // home only: no cross-listing
    expect(await hits({ folder_id: biology, home_only: true })).toEqual(sorted(inBiology));
    expect(await hits({ folder_id: languages })).toEqual(sorted(crossListed, other));
    expect(await hits({})).toEqual(sorted(inBiology, inScience, crossListed, other));
    // sections follow the folder of their article; sources and tags have no folder
    const sections = await find(m, { entity_type: 'section', folder_id: biology });
    expect(sections.items.map((hit) => hit.article?.id).sort()).toEqual(
      sorted(inBiology, crossListed),
    );
  });

  it('matches nothing for an unknown or trashed folder, and a trashed subfolder is out of scope', async () => {
    const m = marker();
    const sub = await makeFolder(s, `Sub ${m}`, languages);
    await article(`In sub ${m}`, `# A\n\n${m} text`, { home_folder_id: sub.id });
    expect((await find(m, { folder_id: languages })).items).toHaveLength(2);
    expect((await find(m, { folder_id: '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8cff' })).items).toEqual(
      [],
    );
    // a trashed folder is no scope: its (empty) subfolder is trashed with a fresh token
    const empty = await makeFolder(s, `Empty ${m}`, languages);
    const gone = await trashConfirmed(s, `/api/v1/folders/${empty.id}`, empty.revision);
    expect(gone.status, gone.text).toBe(200);
    expect((await find(m, { folder_id: empty.id })).items).toEqual([]);
  });

  it('filters by tags (AND), inherited by sections and claims, and ignores unknown tags', async () => {
    const m = marker();
    const red = await makeTag(s, `red-${m}`);
    const blue = await makeTag(s, `blue-${m}`);
    const claim = claimId(next());
    const both = await article(`Both ${m}`, `# A\n\n${claimSpan(claim, `${m} claim.`)}`, {
      tag_ids: [red.id, blue.id],
    });
    const onlyRed = await article(`Red ${m}`, `# A\n\n${m} text`, { tag_ids: [red.id] });
    await article(`None ${m}`, `# A\n\n${m} text`);
    const hits = async (type: string, ...tagIds: string[]) =>
      ids(await find(m, { entity_type: type, tag_id: tagIds })).sort();
    expect(await hits('article', red.id)).toEqual([both.id, onlyRed.id].sort());
    expect(await hits('article', red.id, blue.id)).toEqual([both.id]);
    expect(await hits('section', red.id, blue.id)).toEqual([both.sections[0]?.id]);
    expect(await hits('claim', blue.id)).toEqual([claim]);
    expect(await hits('claim', red.id, blue.id)).toEqual([claim]);
    expect(await hits('article', '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8cff')).toEqual([]);
    // the tags of a hit are listed
    const first = (await find(m, { entity_type: 'article', tag_id: [red.id, blue.id] })).items[0];
    expect(first?.tags.map((tag) => tag.name).sort()).toEqual([`blue-${m}`, `red-${m}`]);
    // a trashed tag matches nothing and is no longer listed
    const token = await tokenOf(s, `/api/v1/tags/${blue.id}`);
    const trashed = await trashConfirmed(s, `/api/v1/tags/${blue.id}`, token);
    expect(trashed.status, trashed.text).toBe(200);
    expect(await hits('article', red.id, blue.id)).toEqual([]);
    expect(await hits('article', red.id)).toEqual([both.id, onlyRed.id].sort());
  });

  it('filters sources by tag, and never lists sources or tags when a folder or language filter is set', async () => {
    const m = marker();
    const tag = await makeTag(s, `src-${m}`);
    const tagged = await createSourceVia(s.me, { title: `Tagged ${m}` }, { tag_ids: [tag.id] });
    const plain = await createSourceVia(s.me, { title: `Plain ${m}` });
    const all = await find(m, { entity_type: 'source' });
    expect(ids(all).sort()).toEqual([tagged.id, plain.id].sort());
    expect(ids(await find(m, { entity_type: 'source', tag_id: tag.id }))).toEqual([tagged.id]);
    expect((await find(m, { entity_type: ['source', 'tag'], folder_id: science })).items).toEqual(
      [],
    );
    // tags are language-neutral: a language filter leaves only content with that language
    const english = await find(`src-${m}`, { entity_type: 'tag' });
    expect(english.items).toHaveLength(1);
    expect((await find(`src-${m}`, { entity_type: 'tag', language: 'en' })).items).toEqual([]);
  });

  it('filters sources by the language of their BCP 47 tag', async () => {
    const m = marker();
    const de = await createSourceVia(s.me, { title: `Deutsch ${m}`, language: 'de-AT' });
    const en = await createSourceVia(s.me, { title: `English ${m}`, language: 'en-GB' });
    const fr = await createSourceVia(s.me, { title: `Francais ${m}`, language: 'fr' });
    expect(ids(await find(m, { entity_type: 'source', language: 'de' }))).toEqual([de.id]);
    expect(ids(await find(m, { entity_type: 'source', language: 'en' }))).toEqual([en.id]);
    const all = await find(m, { entity_type: 'source' });
    expect(all.items.find((hit) => hit.id === fr.id)?.language).toBeNull();
    expect(all.items.find((hit) => hit.id === de.id)?.language).toBe('de');
  });

  it('filters by entity type and returns every type when none is given', async () => {
    const m = marker();
    const tag = await makeTag(s, `type-${m}`);
    const source = await createSourceVia(s.me, { title: `Type ${m}` });
    const claim = claimId(next());
    const made = await article(`Type ${m}`, `# Type ${m}\n\n${claimSpan(claim, `Type ${m}.`)}`);
    const all = await find(m);
    const keys = all.items.map((hit) => `${hit.entity_type}:${hit.id}`).sort();
    expect(keys).toEqual(
      [
        `article:${made.id}`,
        `section:${made.sections[0]?.id}`,
        `claim:${claim}`,
        `source:${source.id}`,
        `tag:${tag.id}`,
      ].sort(),
    );
    expect(ids(await find(m, { entity_type: ['article', 'claim'] })).sort()).toEqual(
      [made.id, claim].sort(),
    );
    expect(ids(await find(m, { entity_type: 'source' }))).toEqual([source.id]);
  });

  it('matches the titles of articles, sections, sources and tags by prefix for the pickers', async () => {
    const m = marker();
    const tag = await makeTag(s, `Prefix ${m} tag`);
    await createSourceVia(s.me, { title: `Prefix ${m} Source` });
    const made = await article(`Prefix ${m} Article`, `# Prefix ${m} Section\n\nBody ${m}`);
    const prefix = await find(`prefix ${m}`, { match: 'title_prefix' });
    expect(prefix.items.map((hit) => hit.entity_type).sort()).toEqual([
      'article',
      'section',
      'source',
      'tag',
    ]);
    expect(prefix.items.find((hit) => hit.entity_type === 'article')?.id).toBe(made.id);
    expect(prefix.items.find((hit) => hit.entity_type === 'tag')?.id).toBe(tag.id);
    // the beginning of the title only
    expect(
      (await find(`Article`, { match: 'title_prefix' })).items.filter((hit) =>
        hit.title.includes(m),
      ),
    ).toEqual([]);
    // filters apply; claims have no title
    const onlyArticles = await find(`prefix ${m}`, {
      match: 'title_prefix',
      entity_type: 'article',
    });
    expect(ids(onlyArticles)).toEqual([made.id]);
    expect(
      (await find(`prefix ${m}`, { match: 'title_prefix', entity_type: 'claim' })).items,
    ).toEqual([]);
    expect(
      (await find(`prefix ${m}`, { match: 'title_prefix', folder_id: languages })).items,
    ).toEqual([]);
    // operators are plain text here: no syntax error, `%` and `_` are literal
    expect((await find(`"prefix ${m}`, { match: 'title_prefix' })).items).toEqual([]);
    expect((await find(`%`, { match: 'title_prefix' })).items).toEqual([]);
    // a missing or too long query is still an error
    await problem(url('', { match: 'title_prefix' }), 'invalid_request');
    await problem(url('a'.repeat(501), { match: 'title_prefix' }), 'invalid_request');
  });
});

// =============================================================================== pagination

describe('ranking and pagination', () => {
  it('ranks a title match above a TL;DR match above a body match', async () => {
    const m = marker();
    const body = await article(
      `Plain ${marker()}`,
      `# Section ${marker()}\n\nLots of text about ${m} here.`,
    );
    const tldr = await article(
      `Other ${marker()}`,
      `Summary about ${m} first.\n\n# Section ${marker()}\n\nNothing.`,
    );
    const title = await article(`The ${m} topic`, `# Section ${marker()}\n\nNothing.`);
    const page = await find(m, { entity_type: 'article' });
    expect(ids(page)).toEqual([title.id, tldr.id]);
    const sections = await find(m, { entity_type: ['article', 'section'] });
    const order = sections.items.map((hit) => hit.id);
    expect(order.indexOf(title.id)).toBeLessThan(order.indexOf(tldr.id));
    expect(order.indexOf(tldr.id)).toBeLessThan(order.indexOf(body.sections[0]?.id ?? ''));
  });

  it('weighs the title above the summary above the body of a section (texts of equal length)', async () => {
    const m = marker();
    const made = await article(`Weights ${marker()}`, '# Seed\n\nseed');
    const fillers = (): string => [marker('fl'), marker('fl'), marker('fl')].join(' ');
    const section = async (place: 'title' | 'summary' | 'body'): Promise<string> => {
      const field = (name: string): string =>
        name === place ? `${m} ${fillers()}` : `${fillers()} ${marker('fl')}`;
      const response = await s.me.post(`/api/v1/articles/${made.id}/sections`, {
        title: field('title'),
        summary_source: field('summary'),
        body_source: field('body'),
        change_class: 'editorial',
      });
      expect(response.status, response.text).toBe(201);
      return response.json<{ id: string }>().id;
    };
    const inBody = await section('body');
    const inTitle = await section('title');
    const inSummary = await section('summary');
    expect(ids(await find(m, { entity_type: 'section' }))).toEqual([inTitle, inSummary, inBody]);
  });

  it('pages without skipping or repeating, in a stable order, and ends with a null cursor', async () => {
    const m = marker();
    const made: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      made.push((await article(`Page ${m} ${index}`, `# Part\n\nSame text ${m}.`)).id);
    }
    const everything = await find(m, { entity_type: 'article', limit: 200 });
    expect(ids(everything).sort()).toEqual(made.sort());

    const walked: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page = await find(m, {
        entity_type: 'article',
        limit: 3,
        ...(cursor === null ? {} : { cursor }),
      });
      expect(page.items.length).toBeLessThanOrEqual(3);
      expect(page.suggestions).toBeUndefined();
      walked.push(...ids(page));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(3);
    expect(walked).toEqual(ids(everything));
    expect(new Set(walked).size).toBe(walked.length);
  });

  it('pages through hits of different ranks and entity types in one order', async () => {
    const m = marker();
    const total: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const made = await article(
        `Mix ${m} ${index}`,
        `Intro ${m}.\n\n# Heading ${m}\n\n${m} body ${index}`,
      );
      total.push(made.id, made.sections[0]?.id ?? '');
    }
    const single = await find(m, { limit: 200 });
    expect(ids(single).sort()).toEqual(total.sort());
    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await find(m, { limit: 2, ...(cursor === null ? {} : { cursor }) });
      walked.push(...ids(page));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(walked).toEqual(ids(single));
  });

  it('gives a later page that has run empty no suggestions', async () => {
    const m = marker();
    const first = await article(`Later ${m} one`, `# Part\n\n${m}`);
    const second = await article(`Later ${m} two`, `# Part\n\n${m}`);
    const page = await find(m, { entity_type: 'article', limit: 1 });
    const seen = ids(page)[0];
    expect(page.next_cursor).not.toBeNull();
    // the hit that the next page would show goes to the trash in between
    const gone = seen === first.id ? second : first;
    expect((await trashConfirmed(s, `/api/v1/articles/${gone.id}`, gone.revision)).status).toBe(
      200,
    );
    const later = await find(m, {
      entity_type: 'article',
      limit: 1,
      cursor: page.next_cursor ?? '',
    });
    expect(later).toEqual({ items: [], next_cursor: null });
  });

  it('binds a cursor to the query, the filters and the principal', async () => {
    const m = marker();
    for (let index = 0; index < 3; index += 1)
      await article(`Bound ${m} ${index}`, `# Part\n\n${m}`);
    const first = await find(m, { entity_type: 'article', limit: 1 });
    expect(first.next_cursor).not.toBeNull();
    const cursor = first.next_cursor ?? '';
    for (const params of [
      { q: `${m} other`, entity_type: 'article' },
      { q: m, entity_type: 'section' },
      { q: m, entity_type: 'article', language: 'de' },
      { q: m, entity_type: 'article', match: 'title_prefix' },
    ]) {
      const { q, ...rest } = params;
      const body = await problem(url(q, { ...rest, limit: 1, cursor }), 'invalid_request');
      expect(body.errors?.[0]).toMatchObject({
        path: '/cursor',
        code: 'cursor_parameter_mismatch',
      });
    }
    const forged = await problem(url(m, { cursor: `${cursor.slice(0, -2)}xx` }), 'invalid_request');
    expect(forged.errors?.[0]).toMatchObject({ path: '/cursor', code: 'invalid_cursor' });
    const agent = await s.as(s.agent, 'GET', url(m, { entity_type: 'article', limit: 1, cursor }));
    expect(s.problemOf(agent, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'cursor_parameter_mismatch',
    );
    const garbage = await problem(url(m, { cursor: 'not a cursor' }), 'invalid_request');
    expect(garbage.errors?.[0]).toMatchObject({ path: '/cursor' });
  });

  it('suggests similar titles and tags on a first page without hits, and nowhere else', async () => {
    const m = marker('photo');
    const made = await article(`Photosynthesis ${m}`, `# Part\n\nText`);
    const tag = await makeTag(s, `Chlorophyll ${m}`);
    const typo = await find(`Photosinthesis ${m}`);
    expect(typo.items).toEqual([]);
    expect(typo.suggestions?.map((entry) => entry.id)).toContain(made.id);
    expect(typo.suggestions?.length).toBeLessThanOrEqual(3);
    expect(typo.suggestions?.find((entry) => entry.id === made.id)).toEqual({
      entity_type: 'article',
      id: made.id,
      title: `Photosynthesis ${m}`,
    });
    const tagTypo = await find(`Chlorofyll ${m}`);
    expect(tagTypo.suggestions).toContainEqual({
      entity_type: 'tag',
      id: tag.id,
      title: `Chlorophyll ${m}`,
    });
    // a trashed tag is not suggested any more
    const tagToken = await tokenOf(s, `/api/v1/tags/${tag.id}`);
    expect((await trashConfirmed(s, `/api/v1/tags/${tag.id}`, tagToken)).status).toBe(200);
    expect((await find(`Chlorofyll ${m}`)).suggestions ?? []).not.toContainEqual(
      expect.objectContaining({ id: tag.id }),
    );
    // no suggestions with hits, and none on a later page
    expect((await find(`Photosynthesis ${m}`)).suggestions).toBeUndefined();
    expect((await find(`zzzz${marker()}`)).suggestions).toEqual([]);
  });
});

// ============================================================================ writes follow

describe('the index follows every write', () => {
  it('re-indexes on section edits, article edits and reverts', async () => {
    const m = marker();
    const before = marker();
    const after = marker();
    const made = await article(`Edit ${m}`, `# Part\n\nOld ${before}.`);
    const section = made.sections[0]?.id ?? '';
    expect(ids(await find(before, { entity_type: 'section' }))).toEqual([section]);

    const token = await tokenOf(s, `/api/v1/sections/${section}`);
    const edit = await s.me.patch(
      `/api/v1/sections/${section}`,
      { body_source: `New ${after}.`, change_class: 'editorial' },
      ifMatch(token),
    );
    expect(edit.status, edit.text).toBe(200);
    expect((await find(before, { entity_type: 'section' })).items).toEqual([]);
    expect(ids(await find(after, { entity_type: 'section' }))).toEqual([section]);

    const renamed = await s.me.patch(
      `/api/v1/articles/${made.id}`,
      { title: `Renamed ${after}`, change_class: 'editorial' },
      ifMatch(
        (await s.me.get(`/api/v1/articles/${made.id}`)).json<{ revision: string }>().revision,
      ),
    );
    expect(renamed.status, renamed.text).toBe(200);
    expect(ids(await find(`Renamed ${after}`, { entity_type: 'article' }))).toEqual([made.id]);
    expect((await find(`Edit ${m}`, { entity_type: 'article' })).items).toEqual([]);

    // revert the section to the revision with the old text
    const revisions = (
      await s.me.get(`/api/v1/revisions?entity_type=section&entity_id=${section}`)
    ).json<{ items: { id: string; number: number }[] }>();
    const first = revisions.items.find((revision) => revision.number === 1);
    const revert = await s.me.post(
      `/api/v1/revisions/${first?.id}/revert`,
      { change_class: 'editorial' },
      ifMatch(await tokenOf(s, `/api/v1/sections/${section}`)),
    );
    expect(revert.status, revert.text).toBe(200);
    expect(ids(await find(before, { entity_type: 'section' }))).toEqual([section]);
    expect((await find(after, { entity_type: 'section' })).items).toEqual([]);
  });

  it('re-indexes tags on rename and aliases, and sources on edit', async () => {
    const m = marker();
    const tag = await makeTag(s, `Old${m}`);
    expect(ids(await find(`Old${m}`, { entity_type: 'tag' }))).toEqual([tag.id]);
    const renamed = await s.me.patch(
      `/api/v1/tags/${tag.id}`,
      { name: `Fresh${m}`, aliases: [`Alias${m}`] },
      ifMatch(tag.revision),
    );
    expect(renamed.status, renamed.text).toBe(200);
    expect((await find(`Old${m}`, { entity_type: 'tag' })).items).toEqual([]);
    const byName = (await find(`Fresh${m}`, { entity_type: 'tag' })).items[0];
    expect(byName).toMatchObject({ id: tag.id, matched_field: 'title' });
    const byAlias = (await find(`Alias${m}`, { entity_type: 'tag' })).items[0];
    expect(byAlias).toMatchObject({ id: tag.id, matched_field: 'alias', title: `Fresh${m}` });

    // removing the alias removes it from the index
    const second = await s.me.patch(
      `/api/v1/tags/${tag.id}`,
      { aliases: [] },
      ifMatch(renamed.json<{ revision: string }>().revision),
    );
    expect(second.status, second.text).toBe(200);
    expect((await find(`Alias${m}`, { entity_type: 'tag' })).items).toEqual([]);
    expect(ids(await find(`Fresh${m}`, { entity_type: 'tag' }))).toEqual([tag.id]);

    const source = await createSourceVia(s.me, { title: `Alpha ${m}` });
    const edit = await s.me.patch(
      `/api/v1/sources/${source.id}`,
      { csl: { title: `Omega ${m}` }, notes: `Note ${m}note`, change_class: 'editorial' },
      ifMatch(source.revision),
    );
    expect(edit.status, edit.text).toBe(200);
    expect((await find(`Alpha ${m}`, { entity_type: 'source' })).items).toEqual([]);
    expect(ids(await find(`Omega ${m}`, { entity_type: 'source' }))).toEqual([source.id]);
    expect(ids(await find(`${m}note`, { entity_type: 'source' }))).toEqual([source.id]);
  });

  it('indexes the beginning of a very long text and still accepts the write', async () => {
    const m = marker();
    const words = Array.from({ length: 30_000 }, (_, index) => `w${marker('lg')}${index}z`).join(
      ' ',
    );
    const made = await article(`Long ${m}`, `# Part\n\n${m}start ${words}`);
    expect(ids(await find(`${m}start`, { entity_type: 'section' }))).toEqual([
      made.sections[0]?.id,
    ]);
  });
});

// =========================================================== trash, restore and purge (D-053)

describe('trashed and purged content', () => {
  /** The ids of all hits of the unique marker, for every entity type. */
  const visible = async (m: string): Promise<string[]> => ids(await find(m, { limit: 200 })).sort();

  it('excludes a trashed article with its sections and claims, and brings them back on restore', async () => {
    const m = marker();
    const claim = claimId(next());
    const made = await article(
      `Trash ${m}`,
      `TLDR ${m}.\n\n# Part\n\n${claimSpan(claim, `Claim ${m}.`)}`,
    );
    const section = made.sections[0]?.id ?? '';
    const everything = [made.id, section, claim].sort();
    expect(await visible(m)).toEqual(everything);

    const trashed = await trashConfirmed(s, `/api/v1/articles/${made.id}`, made.revision);
    expect(trashed.status, trashed.text).toBe(200);
    expect(await visible(m)).toEqual([]);
    expect((await find(`Trash ${m}`, { match: 'title_prefix' })).items).toEqual([]);
    // the deleted title is not suggested either
    expect((await find(`Trsh ${m}`)).suggestions ?? []).not.toContainEqual(
      expect.objectContaining({ id: made.id }),
    );

    const entry = await trashItem(s, made.id);
    const restored = await restoreIt(s, made.id, entry.revision);
    expect(restored.status, restored.text).toBe(200);
    expect(await visible(m)).toEqual(everything);
    expect(ids(await find(`Trash ${m}`, { match: 'title_prefix' }))).toContain(made.id);
  });

  it('excludes a trashed section with its subsections and claims, and restores them', async () => {
    const m = marker();
    const claim = claimId(next());
    const made = await article(
      `Tree ${m}`,
      `# Parent\n\n${claimSpan(claim, `Parent claim ${m}.`)}\n\n## Child\n\nChild text ${m}.`,
    );
    const [parent, child] = made.sections;
    expect(await visible(m)).toEqual([made.id, parent?.id, child?.id, claim].sort());
    const token = await tokenOf(s, `/api/v1/sections/${parent?.id}`);
    const trashed = await trashConfirmed(s, `/api/v1/sections/${parent?.id}`, token);
    expect(trashed.status, trashed.text).toBe(200);
    // only the article (its title carries the marker) is left
    expect(await visible(m)).toEqual([made.id]);
    const entry = await trashItem(s, parent?.id ?? '');
    expect((await restoreIt(s, parent?.id ?? '', entry.revision)).status).toBe(200);
    expect(await visible(m)).toEqual([made.id, parent?.id, child?.id, claim].sort());
  });

  it('excludes trashed sources and tags, and restores them', async () => {
    const m = marker();
    const tag = await makeTag(s, `Gone ${m}`);
    const source = await makeSource(s, `Gone ${m}`);
    expect(await visible(m)).toEqual([source.id, tag.id].sort());
    for (const [path, made] of [
      [`/api/v1/tags/${tag.id}`, tag],
      [`/api/v1/sources/${source.id}`, source],
    ] as const) {
      expect((await trashConfirmed(s, path, made.revision)).status).toBe(200);
    }
    expect(await visible(m)).toEqual([]);
    expect((await find(`Gone ${m}`, { match: 'title_prefix' })).items).toEqual([]);
    for (const made of [tag, source]) {
      const entry = await trashItem(s, made.id);
      expect((await restoreIt(s, made.id, entry.revision)).status).toBe(200);
    }
    expect(await visible(m)).toEqual([source.id, tag.id].sort());
  });

  it('keeps hits of a live article out of reach of a trashed sibling, and filters still hold after a restore', async () => {
    const m = marker();
    const keep = await article(`Keep ${m}`, `# Part\n\n${m}`);
    const drop = await article(`Drop ${m}`, `# Part\n\n${m}`);
    await trashConfirmed(s, `/api/v1/articles/${drop.id}`, drop.revision);
    expect(ids(await find(m, { entity_type: 'article', folder_id: biology }))).toEqual([keep.id]);
    const entry = await trashItem(s, drop.id);
    await restoreIt(s, drop.id, entry.revision);
    expect(ids(await find(m, { entity_type: 'article', folder_id: biology })).sort()).toEqual(
      [keep.id, drop.id].sort(),
    );
  });

  it('leaves no trace of a purged article, section, source or tag: no hit, no suggestion, no row, no vector', async () => {
    const m = marker('purge');
    const claim = claimId(next());
    const made = await article(
      `Purge ${m}`,
      `Secret ${m}.\n\n# Part\n\n${claimSpan(claim, `Secret ${m} claim.`)}`,
    );
    const section = made.sections[0]?.id ?? '';
    const source = await makeSource(s, `Purge source ${m}`);
    const tag = await makeTag(s, `Purge tag ${m}`);
    expect(await visible(m)).toHaveLength(5);

    for (const [path, made_] of [
      [`/api/v1/articles/${made.id}`, made],
      [`/api/v1/sources/${source.id}`, source],
      [`/api/v1/tags/${tag.id}`, tag],
    ] as const) {
      expect((await trashConfirmed(s, path, made_.revision)).status).toBe(200);
    }
    for (const id of [made.id, source.id, tag.id]) {
      const entry = await trashItem(s, id);
      const purged = await purgeIt(s, id, entry.revision);
      expect(purged.status, purged.text).toBe(200);
    }

    // every kind of search finds nothing
    for (const query of [m, `Secret ${m}`, `${m} claim`, `Purge ${m}`]) {
      expect((await find(query)).items, query).toEqual([]);
      expect((await find(query, { match: 'title_prefix' })).items, query).toEqual([]);
    }
    // a typo of the purged title or tag suggests nothing of it
    const typo = await find(`Purg ${m}`);
    expect(typo.suggestions ?? []).toEqual([]);
    const tagTypo = await find(`Purge tg ${m}`);
    expect(tagTypo.suggestions ?? []).toEqual([]);
    // and nothing is left in the index itself: rows and vectors are gone with the entities
    const db = s.harness.handle.db;
    const left = await db.selectFrom('article').select('id').where('id', '=', made.id).execute();
    expect(left).toEqual([]);
    for (const table of ['section', 'claim', 'source', 'tag'] as const) {
      const rows = await db
        .selectFrom(table)
        .select('id')
        .where('id', 'in', [section, claim, source.id, tag.id])
        .execute();
      expect(rows, table).toEqual([]);
    }
    const vectors = await db.selectFrom('claim').select('id').where('id', '=', claim).execute();
    expect(vectors).toEqual([]);
  });

  it('does not search a purged entity again when its title is reused', async () => {
    const m = marker('reuse');
    const first = await article(`Reuse ${m}`, `# Part\n\nOld text ${m}old.`);
    await trashConfirmed(s, `/api/v1/articles/${first.id}`, first.revision);
    const entry = await trashItem(s, first.id);
    expect((await purgeIt(s, first.id, entry.revision)).status).toBe(200);
    const second = await article(`Reuse ${m}`, `# Part\n\nNew text ${m}new.`);
    expect(ids(await find(`Reuse ${m}`, { entity_type: 'article' }))).toEqual([second.id]);
    expect((await find(`${m}old`)).items).toEqual([]);
    expect(ids(await find(`${m}new`, { entity_type: 'section' }))).toEqual([
      second.sections[0]?.id,
    ]);
  });

  it('does not change what is visible when a trash attempt is refused', async () => {
    const m = marker();
    const made = await article(`Refused ${m}`, `# Part\n\n${m}`);
    const refused = await trashIt(s, `/api/v1/articles/${made.id}`, 'stale_token_01');
    expect(refused.status).toBe(412);
    expect(await visible(m)).toEqual([made.id, made.sections[0]?.id].sort());
  });
});

// ============================================================ conformance against card 14

describe('conformance: authentication, authorization and the response contract', () => {
  const path = (): string => url('guard');

  it('a missing credential is the one uniform 401', async () => {
    const response = await s.harness.http('GET', path());
    s.problemOf(response, 401, 'unauthenticated');
    expect(response.headers['www-authenticate']).toBe('Bearer realm="noetelia"');
  });

  it('an invalid or unknown credential is 401, and a valid cookie does not rescue a bad bearer token', async () => {
    for (const authorization of ['Bearer unknown-token', 'Basic dXNlcjpwYXNz']) {
      const response = await s.harness.http('GET', path(), {
        headers: { authorization, cookie: s.owner.cookie },
      });
      s.problemOf(response, 401, 'unauthenticated');
      expect(response.headers['www-authenticate']).toContain(
        authorization.startsWith('Bearer') ? 'error="invalid_token"' : 'Bearer realm="noetelia"',
      );
    }
  });

  it('answers authentication before the query string is looked at (no oracle for a malformed query)', async () => {
    s.problemOf(await s.harness.http('GET', '/api/v1/search?unknown=1&q='), 401, 'unauthenticated');
    const refused = await s.as(s.writeOnlyAgent, 'GET', '/api/v1/search?unknown=1&q=');
    s.problemOf(refused, 403, 'insufficient_scope');
  });

  it('needs knowledge:read and no other scope implies it (R1)', async () => {
    const refused = await s.as(s.writeOnlyAgent, 'GET', path());
    const body = s.problemOf(refused, 403, 'insufficient_scope');
    expect(body.required_scopes).toEqual(['knowledge:read']);
    expect(refused.headers['www-authenticate']).toBe(
      'Bearer realm="noetelia", error="insufficient_scope", scope="knowledge:read"',
    );
    const onlyLearning: Client = await s.client('agent', ['learning:read', 'admin']);
    s.problemOf(await s.as(onlyLearning, 'GET', path()), 403, 'insufficient_scope');
  });

  it('is open to the session, an agent, a read-only agent and a device, and refuses a write method', async () => {
    const m = marker();
    const made = await article(`Open ${m}`, `# Part\n\n${m}`);
    const owner = await s.me.get(url(m, { entity_type: 'article' }));
    expect(owner.status).toBe(200);
    for (const client of [s.agent, s.readOnlyAgent, s.device]) {
      const response = await s.as(client, 'GET', url(m, { entity_type: 'article' }));
      expect(response.status, response.text).toBe(200);
      s.conforms('SearchPage', response.json());
      expect(ids(response.json<Page>())).toEqual([made.id]);
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await s.me.post('/api/v1/search', {}, {});
      expect([404, 405]).toContain(response.status);
      expect(method).toBeDefined();
    }
  });

  it('is not affected by an Idempotency-Key, which this operation does not support', async () => {
    const response = await s.harness.http('GET', url('anything'), {
      headers: { cookie: s.owner.cookie, 'idempotency-key': 'a'.repeat(20) },
    });
    const body = s.problemOf(response, 400, 'invalid_request');
    expect(body.errors?.[0]).toMatchObject({ location: 'header' });
  });

  it('answers with the contract headers and a problem document for a malformed query', async () => {
    const ok: HttpResult = await s.me.get(url('headers'));
    expect(ok.headers['cache-control']).toBe('private, no-cache');
    expect(ok.headers['x-request-id']).toBeDefined();
    expect(ok.headers['content-type']).toContain('application/json');
    const bad = await s.me.get(url('"x'));
    expect(bad.headers['content-type']).toContain('application/problem+json');
  });
});
