import { sql, type Kysely, type RawBuilder } from 'kysely';

import type { DatabaseSchema, Language } from '../db/database.ts';
import { decodeCursor, encodeCursor, type CursorBinding } from '../http/pagination.ts';
import { folderRefs, folderScope } from './read.ts';
import { escapeLike } from './names.ts';
import { tagRefsOf, type TagRef } from './tags.ts';
import type { ParsedQuery } from './search-query.ts';

/**
 * The application search service of `search.query` (docs/KNOWLEDGE_MANAGEMENT.md §7; D-043;
 * docs/API_SPECIFICATION.md §14.3): PostgreSQL full-text search over the live knowledge base in
 * German and English, with the knowledge filters, relevance ordering and keyset pagination.
 *
 * The index is the stored `search_vector` of every searchable row, maintained by triggers
 * (migration `0009_search`). Visibility is decided here, at query time, from the rows themselves:
 * an article, section, source or tag with `trashed_at` set, a section of a trashed article and a
 * claim of either never match, and a purged row no longer exists, so its vector is gone with it.
 * A restore needs no search work at all: the row is live again and matches again.
 *
 * A query is run in German, English and unstemmed (`simple`) form against the language copy and
 * the unstemmed copy of the indexed text (D-043). Exclusions are separate queries that hold in
 * every form, so `-katze` also removes a text that only contains `Katzen`.
 */

type Db = Kysely<DatabaseSchema>;
type Fragment = RawBuilder<unknown>;

export const SEARCH_ENTITY_TYPES = ['article', 'section', 'claim', 'source', 'tag'] as const;
export type SearchEntityType = (typeof SEARCH_ENTITY_TYPES)[number];

export interface SearchOptions {
  readonly limit: number;
  readonly cursor: string | undefined;
  readonly key: Buffer;
  readonly principalId: string;
  /** The parsed, valid query (`parseSearchQuery`); `undefined` for `match=title_prefix`. */
  readonly query: ParsedQuery | undefined;
  /** The raw query, which the cursor is bound to. */
  readonly rawQuery: string;
  readonly match: 'text' | 'title_prefix';
  readonly folderId: string | undefined;
  readonly descendants: boolean;
  readonly homeOnly: boolean;
  readonly tagIds: readonly string[];
  readonly entityTypes: readonly SearchEntityType[];
  readonly language: Language | undefined;
}

interface Snippet {
  text: string;
  highlights: { start: number; end: number }[];
}

interface EntityLink {
  entity_type: 'article' | 'section';
  id: string;
  title: string;
  state: 'live';
}

export interface SearchHit {
  entity_type: SearchEntityType;
  id: string;
  title: string;
  matched_field: string;
  language: Language | null;
  snippet: Snippet | null;
  article: EntityLink | null;
  section: EntityLink | null;
  path: { id: string; name: string }[];
  tags: TagRef[];
}

export interface Suggestion {
  entity_type: 'article' | 'tag';
  id: string;
  title: string;
}

export interface SearchPage {
  items: SearchHit[];
  next_cursor: string | null;
  suggestions?: Suggestion[];
}

/** `SearchHit.title` is bounded by the contract (`maxLength` 300). */
const TITLE_MAX = 300;
/** `Snippet.text` and `Snippet.highlights` are bounded by the contract. */
const SNIPPET_MAX = 600;
const HIGHLIGHTS_MAX = 50;
/** The indexed text of the headline: a match further into a very long text is not shown. */
const HEADLINE_INPUT_MAX = 50_000;
const SUGGESTIONS_MAX = 3;

const clip = (text: string, max: number): string => {
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join('')}…`;
};

const allOf = (conditions: readonly Fragment[]): Fragment => sql.join([...conditions], sql` and `);

/** The query in German, English and unstemmed form, OR-ed: each form meets its copy of the text. */
function forms(text: string): Fragment {
  return sql`(websearch_to_tsquery('german', ${text}) || websearch_to_tsquery('english', ${text})
    || websearch_to_tsquery('simple', ${text}))`;
}

// ------------------------------------------------------------------------------ the branches

/** The content language of a source: German or English by its BCP 47 tag, otherwise none. */
const sourceLanguage = sql`(case when so.language ~* '^de(-|$)' then 'de'
  when so.language ~* '^en(-|$)' then 'en' end)`;

interface Plan {
  readonly options: SearchOptions;
  /** `title_prefix`: no tsquery, a prefix of the normalized title. */
  readonly prefix: string | undefined;
}

/** What the filters of the request say about the entity types that no filter can describe. */
function excludes(plan: Plan, kind: 'source' | 'tag' | 'claim'): boolean {
  const { options } = plan;
  if (kind === 'claim') return plan.prefix !== undefined;
  if (options.folderId !== undefined) return true; // folders hold articles only
  if (kind === 'tag') return options.tagIds.length > 0 || options.language !== undefined;
  return false;
}

function matches(plan: Plan, vector: string): Fragment {
  const negative = plan.options.query?.negative;
  const positive = sql`${sql.raw(vector)} @@ qq.p`;
  return negative === undefined
    ? positive
    : sql`(${positive} and not (${sql.raw(vector)} @@ qq.n))`;
}

/** Conditions on the article `a` that every article-bound entity must satisfy. */
function articleConditions(plan: Plan): Fragment[] {
  const { options } = plan;
  const conditions: Fragment[] = [sql`a.trashed_at is null`];
  if (options.folderId !== undefined) {
    const scope = folderScope(options.folderId, options.descendants);
    conditions.push(
      options.homeOnly
        ? sql`a.home_folder_id in ${scope}`
        : sql`(a.home_folder_id in ${scope} or exists (
            select 1 from article_cross_listing cl
             where cl.article_id = a.id and cl.folder_id in ${scope}))`,
    );
  }
  // Every tag must be carried (AND); a trashed or unknown tag matches nothing. A section and a
  // claim inherit the tags of their article (D-043).
  for (const tagId of options.tagIds) {
    conditions.push(
      sql`exists (select 1 from article_tag j join tag t on t.id = j.tag_id
        where j.article_id = a.id and j.tag_id = ${tagId}::uuid and t.trashed_at is null)`,
    );
  }
  return conditions;
}

function languageCondition(plan: Plan, language: Fragment): Fragment[] {
  return plan.options.language === undefined ? [] : [sql`${language} = ${plan.options.language}`];
}

function rankOf(plan: Plan, vector: string, title: string): Fragment {
  return plan.prefix === undefined
    ? // `ts_rank` (not the cover-density `ts_rank_cd`): three to five times cheaper at design volume;
      // normalization 1 divides by the logarithm of the text length, so a short title ranks above
      // a hit in a long body (docs/DATA_MODEL.md §10: search p95 < 300 ms).
      sql`ts_rank(${sql.raw(vector)}, qq.p, 1)::float4`
    : // A shorter title is the closer one to the prefix that was typed.
      sql`(1.0 / (1 + char_length(${sql.raw(title)})))::float4`;
}

function prefixMatch(prefix: string, title: string): Fragment {
  return sql`lower(${sql.raw(title)}) like ${prefix} escape '\\'`;
}

function branch(plan: Plan, type: SearchEntityType): Fragment | undefined {
  const { prefix } = plan;
  const from = prefix === undefined ? sql`cross join qq` : sql``;
  switch (type) {
    case 'article':
      return sql`select 'article'::text as entity_type, a.id, ${rankOf(plan, 'a.search_vector', 'a.title')} as rank
        from article a ${from}
       where ${allOf([
         ...articleConditions(plan),
         prefix === undefined ? matches(plan, 'a.search_vector') : prefixMatch(prefix, 'a.title'),
         ...languageCondition(plan, sql`a.language`),
       ])}`;
    case 'section':
      return sql`select 'section'::text as entity_type, s.id, ${rankOf(plan, 's.search_vector', 's.title')} as rank
        from section s join article a on a.id = s.article_id ${from}
       where ${allOf([
         sql`s.trashed_at is null`,
         ...articleConditions(plan),
         prefix === undefined ? matches(plan, 's.search_vector') : prefixMatch(prefix, 's.title'),
         ...languageCondition(plan, sql`coalesce(s.language, a.language)`),
       ])}`;
    case 'claim':
      if (excludes(plan, 'claim')) return undefined;
      return sql`select 'claim'::text as entity_type, c.id, ${rankOf(plan, 'c.search_vector', 'c.text')} as rank
        from claim c join section s on s.id = c.section_id join article a on a.id = s.article_id ${from}
       where ${allOf([
         sql`s.trashed_at is null`,
         ...articleConditions(plan),
         matches(plan, 'c.search_vector'),
         ...languageCondition(plan, sql`coalesce(s.language, a.language)`),
       ])}`;
    case 'source': {
      if (excludes(plan, 'source')) return undefined;
      const conditions = [
        sql`so.trashed_at is null`,
        prefix === undefined ? matches(plan, 'so.search_vector') : prefixMatch(prefix, 'so.title'),
        ...languageCondition(plan, sourceLanguage),
      ];
      for (const tagId of plan.options.tagIds) {
        conditions.push(
          sql`exists (select 1 from source_tag j join tag t on t.id = j.tag_id
            where j.source_id = so.id and j.tag_id = ${tagId}::uuid and t.trashed_at is null)`,
        );
      }
      return sql`select 'source'::text as entity_type, so.id, ${rankOf(plan, 'so.search_vector', 'so.title')} as rank
        from source so ${from} where ${allOf(conditions)}`;
    }
    case 'tag':
      if (excludes(plan, 'tag')) return undefined;
      return sql`select 'tag'::text as entity_type, t.id, ${rankOf(plan, 't.search_vector', 't.name')} as rank
        from tag t ${from}
       where ${allOf([
         sql`t.trashed_at is null`,
         prefix === undefined
           ? matches(plan, 't.search_vector')
           : sql`exists (select 1 from tag_key k where k.tag_id = t.id
               and k.key like ${prefix} escape '\\')`,
       ])}`;
  }
}

// ------------------------------------------------------------------------------- hydration

interface Row {
  entity_type: SearchEntityType;
  id: string;
  rank_text: string;
}

interface Candidate {
  readonly field: string;
  readonly text: string;
}

interface Loaded {
  readonly type: SearchEntityType;
  readonly id: string;
  readonly title: string;
  readonly language: Language | null;
  readonly article: { id: string; title: string } | null;
  readonly section: { id: string; title: string } | null;
  /** The home folder of the article the entity belongs to (the breadcrumb of the hit). */
  readonly home: string | null;
  readonly fields: Candidate[];
}

const asLanguage = (value: string | null): Language | null =>
  value === 'de' || value === 'en' ? value : null;

async function loadEntities(db: Db, rows: readonly Row[]): Promise<Map<string, Loaded>> {
  const idsOf = (type: SearchEntityType): string[] =>
    rows.filter((row) => row.entity_type === type).map((row) => row.id);
  const loaded = new Map<string, Loaded>();
  const articleIds = idsOf('article');
  const sectionIds = idsOf('section');
  const claimIds = idsOf('claim');
  const sourceIds = idsOf('source');
  const tagIds = idsOf('tag');

  if (articleIds.length > 0) {
    const result = await sql<{
      id: string;
      title: string;
      description: string;
      language: string;
      tldr: string;
      home_folder_id: string;
    }>`select id, title, description, language, home_folder_id,
              coalesce(noetelia_ast_text(tldr_ast), '') as tldr
         from article where id = any(${articleIds}::uuid[])`.execute(db);
    for (const row of result.rows) {
      loaded.set(row.id, {
        type: 'article',
        id: row.id,
        title: row.title,
        language: asLanguage(row.language),
        article: null,
        section: null,
        home: row.home_folder_id,
        fields: [
          { field: 'title', text: row.title },
          { field: 'tldr', text: row.tldr },
          { field: 'summary', text: row.description },
        ],
      });
    }
  }

  if (sectionIds.length > 0) {
    const result = await sql<{
      id: string;
      title: string;
      language: string;
      summary: string;
      body: string;
      code: string;
      article_id: string;
      article_title: string;
      home_folder_id: string;
    }>`select s.id, s.title, coalesce(s.language, a.language) as language,
              coalesce(noetelia_ast_text(s.summary_ast), '') as summary,
              coalesce(noetelia_ast_text(s.body_ast), '') as body,
              noetelia_ast_code(s.body_ast) as code,
              a.id as article_id, a.title as article_title, a.home_folder_id
         from section s join article a on a.id = s.article_id
        where s.id = any(${sectionIds}::uuid[])`.execute(db);
    for (const row of result.rows) {
      loaded.set(row.id, {
        type: 'section',
        id: row.id,
        title: row.title,
        language: asLanguage(row.language),
        article: { id: row.article_id, title: row.article_title },
        section: null,
        home: row.home_folder_id,
        fields: [
          { field: 'title', text: row.title },
          { field: 'summary', text: row.summary },
          { field: 'body', text: `${row.body} ${row.code}`.trim() },
        ],
      });
    }
  }

  if (claimIds.length > 0) {
    const result = await sql<{
      id: string;
      text: string;
      language: string;
      section_id: string;
      section_title: string;
      article_id: string;
      article_title: string;
      home_folder_id: string;
    }>`select c.id, c.text, coalesce(s.language, a.language) as language,
              s.id as section_id, s.title as section_title,
              a.id as article_id, a.title as article_title, a.home_folder_id
         from claim c join section s on s.id = c.section_id join article a on a.id = s.article_id
        where c.id = any(${claimIds}::uuid[])`.execute(db);
    for (const row of result.rows) {
      loaded.set(row.id, {
        type: 'claim',
        id: row.id,
        title: clip(row.text, TITLE_MAX),
        language: asLanguage(row.language),
        article: { id: row.article_id, title: row.article_title },
        section: { id: row.section_id, title: row.section_title },
        home: row.home_folder_id,
        fields: [{ field: 'claim', text: row.text }],
      });
    }
  }

  if (sourceIds.length > 0) {
    const result = await sql<{ id: string; title: string; language: string | null; meta: string }>`
      select so.id, so.title, ${sourceLanguage} as language,
             concat_ws(' ', array_to_string(so.authors, ' '), so.notes,
                       so.csl ->> 'container-title', so.csl ->> 'publisher') as meta
        from source so where so.id = any(${sourceIds}::uuid[])`.execute(db);
    for (const row of result.rows) {
      loaded.set(row.id, {
        type: 'source',
        id: row.id,
        title: clip(row.title, TITLE_MAX),
        language: asLanguage(row.language),
        article: null,
        section: null,
        home: null,
        fields: [
          { field: 'title', text: row.title },
          { field: 'source', text: row.meta },
        ],
      });
    }
  }

  if (tagIds.length > 0) {
    const result = await sql<{ id: string; name: string; aliases: string }>`
      select t.id, t.name,
             coalesce((select string_agg(k.display, ' ' order by k.key) from tag_key k
                        where k.tag_id = t.id and k.kind = 'alias'), '') as aliases
        from tag t where t.id = any(${tagIds}::uuid[])`.execute(db);
    for (const row of result.rows) {
      loaded.set(row.id, {
        type: 'tag',
        id: row.id,
        title: row.name,
        language: null,
        article: null,
        section: null,
        home: null,
        fields: [
          { field: 'title', text: row.name },
          { field: 'alias', text: row.aliases },
        ],
      });
    }
  }
  return loaded;
}

// --------------------------------------------------------------------------- field and snippet

const SENTINELS: readonly (readonly [string, string])[] = [
  ['\uE000', '\uE001'],
  ['\uE002', '\uE003'],
  ['\uE004', '\uE005'],
  ['\uE006', '\uE007'],
];

function configOf(language: Language | null): 'german' | 'english' | 'simple' {
  return language === 'de' ? 'german' : language === 'en' ? 'english' : 'simple';
}

/** For every candidate text: does it match the whole query, or at least one of its terms? */
async function fieldMatches(
  db: Db,
  query: ParsedQuery | undefined,
  texts: readonly { config: string; text: string }[],
): Promise<{ full: boolean; any: boolean }[]> {
  if (texts.length === 0) return [];
  if (query === undefined) return texts.map(() => ({ full: true, any: true }));
  const vector = sql`(to_tsvector(t.cfg::regconfig, t.txt) || to_tsvector('simple', t.txt))`;
  const full =
    query.negative === undefined
      ? sql`${vector} @@ ${forms(query.positive)}`
      : sql`(${vector} @@ ${forms(query.positive)} and not ${vector} @@ ${forms(query.negative)})`;
  const result = await sql<{ i: number; full: boolean; any: boolean }>`
    select t.i::int as i, ${full} as full, ${vector} @@ ${forms(query.relaxed)} as any
      from unnest(${texts.map((_, index) => index)}::int[], ${texts.map((entry) => entry.config)}::text[],
                  ${texts.map((entry) => entry.text)}::text[]) as t(i, cfg, txt)`.execute(db);
  const byIndex = new Map(result.rows.map((row) => [row.i, row]));
  return texts.map((_, index) => ({
    full: byIndex.get(index)?.full ?? false,
    any: byIndex.get(index)?.any ?? false,
  }));
}

/** Highlighted fragments of the texts; the markers are private-use characters, see `snippetOf`. */
async function headlines(
  db: Db,
  query: ParsedQuery,
  texts: readonly { config: string; text: string }[],
  markers: readonly [string, string],
): Promise<string[]> {
  if (texts.length === 0) return [];
  const options = `StartSel=${markers[0]}, StopSel=${markers[1]}, MaxFragments=1, MaxWords=35, MinWords=15, ShortWord=2`;
  const result = await sql<{ i: number; headline: string }>`
    select t.i::int as i,
           ts_headline(t.cfg::regconfig, left(t.txt, ${HEADLINE_INPUT_MAX}), ${forms(query.relaxed)}, ${options}) as headline
      from unnest(${texts.map((_, index) => index)}::int[], ${texts.map((entry) => entry.config)}::text[],
                  ${texts.map((entry) => entry.text)}::text[]) as t(i, cfg, txt)`.execute(db);
  const byIndex = new Map(result.rows.map((row) => [row.i, row.headline]));
  return texts.map((_, index) => byIndex.get(index) ?? '');
}

/**
 * Splits a headline into plain text and `[start, end)` ranges in UTF-16 code units, the unit of
 * JavaScript string indices (`Snippet.highlights`, UN-SEARCH-02). No markup ever crosses the API.
 */
export function snippetOf(headline: string, markers: readonly [string, string]): Snippet {
  const [open, close] = markers;
  let text = '';
  const highlights: { start: number; end: number }[] = [];
  let start = -1;
  for (const char of headline) {
    if (char === open) {
      start = text.length;
    } else if (char === close) {
      if (start >= 0 && text.length > start) highlights.push({ start, end: text.length });
      start = -1;
    } else {
      text += char;
    }
  }
  return bound({ text, highlights });
}

/** Fits a snippet into the contract: at most 600 units and 50 ranges, a window around the first hit. */
function bound(snippet: Snippet): Snippet {
  let { text, highlights } = snippet;
  if (text.length > SNIPPET_MAX) {
    const first = highlights[0]?.start ?? 0;
    let from = first > SNIPPET_MAX - 200 ? first - 100 : 0;
    let to = from + SNIPPET_MAX;
    // Never cut a surrogate pair in two.
    if (from > 0 && /[\uDC00-\uDFFF]/u.test(text.charAt(from))) from += 1;
    if (to < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(to - 1))) to -= 1;
    highlights = highlights
      .filter((range) => range.start >= from && range.start < to)
      .map((range) => ({ start: range.start - from, end: Math.min(range.end, to) - from }));
    text = text.slice(from, to);
  }
  return { text, highlights: highlights.slice(0, HIGHLIGHTS_MAX) };
}

function markersFor(texts: readonly string[]): readonly [string, string] | undefined {
  return SENTINELS.find(([open, close]) =>
    texts.every((text) => !text.includes(open) && !text.includes(close)),
  );
}

interface Chosen {
  readonly loaded: Loaded;
  readonly field: string;
  readonly text: string;
}

/** The field a hit is reported for: the first that matches the whole query, else any term. */
async function chooseFields(
  db: Db,
  query: ParsedQuery | undefined,
  entities: readonly Loaded[],
): Promise<Chosen[]> {
  const flat = entities.flatMap((loaded) =>
    loaded.fields.map((candidate) => ({
      loaded,
      candidate,
      config: configOf(loaded.language),
      text: candidate.text,
    })),
  );
  const verdicts = await fieldMatches(db, query, flat);
  return entities.map((loaded) => {
    const own = flat
      .map((entry, index) => ({ entry, verdict: verdicts[index] }))
      .filter(({ entry }) => entry.loaded === loaded);
    const pick =
      own.find(({ entry, verdict }) => verdict?.full === true && entry.text !== '') ??
      own.find(({ entry, verdict }) => verdict?.any === true && entry.text !== '') ??
      own[0];
    return {
      loaded,
      field: pick?.entry.candidate.field ?? 'title',
      text: pick?.entry.text ?? loaded.title,
    };
  });
}

async function snippetsOf(
  db: Db,
  query: ParsedQuery | undefined,
  chosen: readonly Chosen[],
): Promise<(Snippet | null)[]> {
  const markers = markersFor(chosen.map((entry) => entry.text));
  const plain = (entry: Chosen): Snippet | null =>
    entry.text === '' ? null : bound({ text: entry.text.slice(0, SNIPPET_MAX), highlights: [] });
  if (query === undefined || markers === undefined) return chosen.map(plain);

  const inLanguage = await headlines(
    db,
    query,
    chosen.map((entry) => ({ config: configOf(entry.loaded.language), text: entry.text })),
    markers,
  );
  const snippets = inLanguage.map((headline) => snippetOf(headline, markers));
  // A match that only exists in unstemmed form (code, names) is highlighted by `simple`.
  const retry = snippets
    .map((snippet, index) => ({ snippet, index }))
    .filter(
      ({ snippet, index }) =>
        snippet.highlights.length === 0 &&
        configOf(chosen[index]?.loaded.language ?? null) !== 'simple',
    );
  if (retry.length > 0) {
    const second = await headlines(
      db,
      query,
      retry.map(({ index }) => ({ config: 'simple', text: chosen[index]?.text ?? '' })),
      markers,
    );
    retry.forEach(({ index }, position) => {
      const again = snippetOf(second[position] ?? '', markers);
      if (again.highlights.length > 0) snippets[index] = again;
    });
  }
  return chosen.map((entry, index) =>
    entry.text === '' ? null : (snippets[index] ?? plain(entry)),
  );
}

// ------------------------------------------------------------------------------ suggestions

/** Up to three title and tag-name suggestions for a query without hits (`pg_trgm`, D-043). */
export async function suggestionsFor(db: Db, words: string): Promise<Suggestion[]> {
  const needle = words.toLowerCase();
  if (needle === '') return [];
  const result = await sql<Suggestion & { score: number }>`
    select * from (
      select 'article'::text as entity_type, a.id, a.title,
             similarity(lower(a.title), ${needle}) as score
        from article a
       where a.trashed_at is null and lower(a.title) % ${needle}
      union all
      select 'tag'::text, t.id, t.name, max(similarity(k.key, ${needle})) as score
        from tag_key k join tag t on t.id = k.tag_id
       where t.trashed_at is null and k.key % ${needle}
       group by t.id, t.name
    ) candidates
    order by score desc, id
    limit ${SUGGESTIONS_MAX}`.execute(db);
  return result.rows.map((row) => ({ entity_type: row.entity_type, id: row.id, title: row.title }));
}

// ---------------------------------------------------------------------------------- the search

/** The key of a title prefix: names-1.md §1 (NFKC, lower case, collapsed white space). */
function prefixKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replaceAll(/\s+/gu, ' ').trim();
}

export async function search(db: Db, options: SearchOptions): Promise<SearchPage> {
  const titlePrefix = options.match === 'title_prefix';
  const binding: CursorBinding = {
    operation: 'search.query',
    params: {
      q: options.rawQuery,
      match: options.match,
      folder_id: options.folderId,
      descendants: options.folderId === undefined ? undefined : options.descendants,
      home_only: options.folderId === undefined ? undefined : options.homeOnly,
      tag_id: [...options.tagIds].sort(),
      entity_type: [...options.entityTypes].sort(),
      language: options.language,
    },
    principalId: options.principalId,
  };
  const after =
    options.cursor === undefined ? undefined : decodeCursor(options.key, binding, options.cursor);
  if (after !== undefined && (typeof after[0] !== 'string' || typeof after[1] !== 'string')) {
    throw new Error('cursor position of the wrong shape');
  }

  const plan: Plan = {
    options,
    // The prefix comes from the whole query as typed: operators are plain text in this mode.
    prefix: titlePrefix ? `${escapeLike(prefixKey(options.rawQuery))}%` : undefined,
  };
  const types = options.entityTypes.length === 0 ? SEARCH_ENTITY_TYPES : options.entityTypes;
  const branches = types
    .map((type) => branch(plan, type))
    .filter((fragment): fragment is Fragment => fragment !== undefined);

  // The query that the hits are chosen and highlighted with; none for a prefix match.
  const query = options.query;
  let rows: Row[] = [];
  if (branches.length > 0) {
    const negative = query?.negative;
    const head =
      query === undefined
        ? sql``
        : sql`with qq as (select ${forms(query.positive)} as p${
            negative === undefined ? sql`` : sql`, ${forms(negative)} as n`
          })`;
    const keyset =
      after === undefined
        ? sql``
        : sql`where (h.rank < ${String(after[0])}::float4
                     or (h.rank = ${String(after[0])}::float4 and h.id > ${String(after[1])}::uuid))`;
    const result = await sql<Row>`
      ${head}
      select h.entity_type, h.id, h.rank::text as rank_text
        from (${sql.join(branches, sql` union all `)}) h
        ${keyset}
       order by h.rank desc, h.id asc
       limit ${options.limit + 1}`.execute(db);
    rows = result.rows;
  }

  const pageRows = rows.slice(0, options.limit);
  const items = await hydrate(db, query, pageRows);
  const last = pageRows[pageRows.length - 1];
  const page: SearchPage = {
    items,
    next_cursor:
      rows.length > options.limit && last !== undefined
        ? encodeCursor(options.key, binding, [last.rank_text, last.id])
        : null,
  };
  if (after === undefined && items.length === 0) {
    page.suggestions = await suggestionsFor(
      db,
      options.query?.words ?? prefixKey(options.rawQuery),
    );
  }
  return page;
}

async function hydrate(
  db: Db,
  query: ParsedQuery | undefined,
  rows: readonly Row[],
): Promise<SearchHit[]> {
  if (rows.length === 0) return [];
  const loaded = await loadEntities(db, rows);
  const entities = rows.flatMap((row) => {
    const entity = loaded.get(row.id);
    return entity === undefined ? [] : [entity];
  });
  const articleIds = [
    ...new Set(
      entities.flatMap((entity) =>
        entity.type === 'article'
          ? [entity.id]
          : entity.article === null
            ? []
            : [entity.article.id],
      ),
    ),
  ];
  const sourceIds = entities
    .filter((entity) => entity.type === 'source')
    .map((entity) => entity.id);
  const chosen = await chooseFields(db, query, entities);
  const [snippets, folders, articleTags, sourceTags] = await Promise.all([
    snippetsOf(db, query, chosen),
    folderRefs(
      db,
      entities.flatMap((entity) => entity.home ?? []),
    ),
    tagRefsOf(db, 'article', articleIds),
    tagRefsOf(db, 'source', sourceIds),
  ]);
  return chosen.map((entry, index): SearchHit => {
    const entity = entry.loaded;
    const home = entity.home;
    const articleId = entity.type === 'article' ? entity.id : entity.article?.id;
    return {
      entity_type: entity.type,
      id: entity.id,
      title: entity.title,
      matched_field: entry.field,
      language: entity.language,
      snippet: snippets[index] ?? null,
      article:
        entity.article === null
          ? null
          : {
              entity_type: 'article',
              id: entity.article.id,
              title: entity.article.title,
              state: 'live',
            },
      section:
        entity.section === null
          ? null
          : {
              entity_type: 'section',
              id: entity.section.id,
              title: entity.section.title,
              state: 'live',
            },
      path: home === null ? [] : (folders.get(home)?.path ?? []),
      tags:
        entity.type === 'source'
          ? (sourceTags.get(entity.id) ?? [])
          : articleId === undefined
            ? []
            : (articleTags.get(articleId) ?? []),
    };
  });
}
