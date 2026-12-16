// Where a source is cited (UN-READ-06, card t_6c4e5e57).
//
// The REST contract (spec/openapi/v1.yaml) reports citation LOCATIONS only for citations that are
// attached to a claim (`claim.list?source_id=` answers article and section of each claim).
// `source.get` counts every citation in the live section bodies (`citation_count`) but names no
// location, so a citation in ordinary prose (the usual case: claims are optional) has no address in
// the contract. This is the open gap G-5 of docs/API_SPECIFICATION.md §14.4, reported to the owner.
//
// Until the contract carries the address, the UI uses only operations that exist: the claim
// locations, plus the authoritative AST of each article (`article.get`), which names the source of
// every citation node. Nothing is guessed: a location is shown only when an article body cites the
// source, and the result says how many articles were read, so an incomplete answer is never
// presented as complete.
import type { BlockNode } from '@noetelia/content';

import { walk } from '../render/env.ts';

import { getJson, request } from './api.ts';
import type { Article, ArticleSummary, Page } from './types.ts';

export interface UsageSection {
  readonly sectionId: string;
  readonly title: string;
  /** Citations of the source in this section's body. */
  readonly citations: number;
}

export interface UsageArticle {
  readonly articleId: string;
  readonly title: string;
  readonly sections: readonly UsageSection[];
}

export interface UsageResult {
  readonly articles: readonly UsageArticle[];
  /** Distinct citations found in the bodies that were read. */
  readonly citationsFound: number;
  readonly articlesRead: number;
  readonly articlesTotal: number;
  /** Every article was read: the list is complete. */
  readonly complete: boolean;
}

/** Counts the citations of `sourceId` in each section of an article body (pure). */
export function locateCitations(article: Article, sourceId: string): UsageArticle | null {
  const sections: UsageSection[] = [];
  const count = (blocks: readonly BlockNode[]): number => {
    const seen = new Set<string>();
    walk(blocks, (node) => {
      if (node.type === 'citation' || node.type === 'citation_block') {
        if (node.sources.some((s) => s.source_id === sourceId)) seen.add(node.id);
      }
    });
    return seen.size;
  };
  for (const section of article.sections) {
    const citations = count(section.body.ast.children);
    if (citations > 0) sections.push({ sectionId: section.id, title: section.title, citations });
  }
  // The TL;DR belongs to the article, not to a section, and its profile holds no citations: a hit
  // there would have no section to link to, so it is not counted as a location.
  return sections.length === 0 ? null : { articleId: article.id, title: article.title, sections };
}

async function readAllArticles(
  limit: number,
  signal: AbortSignal | undefined,
): Promise<ArticleSummary[]> {
  const items: ArticleSummary[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 100 && items.length < limit; guard += 1) {
    const page = await getJson<Page<ArticleSummary>>('/articles', {
      query: { limit: 100, cursor, sort: 'title' },
      signal,
    });
    items.push(...page.items);
    if (page.next_cursor === null) return items;
    cursor = page.next_cursor;
  }
  return items;
}

/** How many articles are read per request round (parallel, but bounded). */
const CONCURRENCY = 4;

/**
 * Finds where the source is cited. `maxArticles` bounds the work; the result reports whether the
 * library was read completely.
 */
export async function findUsage(
  sourceId: string,
  options: { maxArticles?: number; signal?: AbortSignal | undefined } = {},
): Promise<UsageResult> {
  const maxArticles = options.maxArticles ?? 300;
  const articles = await readAllArticles(maxArticles + 1, options.signal);
  const total = articles.length;
  const toRead = articles.slice(0, maxArticles);
  const found: UsageArticle[] = [];
  let read = 0;
  for (let at = 0; at < toRead.length; at += CONCURRENCY) {
    const batch = toRead.slice(at, at + CONCURRENCY);
    const loaded = await Promise.all(
      batch.map((summary) =>
        request<Article>(`/articles/${summary.id}`, { signal: options.signal }).then(
          ({ data }) => data,
          (error: unknown) => {
            if (error instanceof DOMException && error.name === 'AbortError') throw error;
            return null; // an article that vanished or cannot be read is skipped, and counted as unread
          },
        ),
      ),
    );
    for (const article of loaded) {
      if (article === null) continue;
      read += 1;
      if (!article.included.sources.some((s) => s.id === sourceId)) continue;
      const usage = locateCitations(article, sourceId);
      if (usage !== null) found.push(usage);
    }
  }
  const citationsFound = found.reduce(
    (sum, a) => sum + a.sections.reduce((inner, s) => inner + s.citations, 0),
    0,
  );
  return {
    articles: found.sort((a, b) => a.title.localeCompare(b.title)),
    citationsFound,
    articlesRead: read,
    articlesTotal: total > maxArticles ? total : read,
    complete: total <= maxArticles && read === total,
  };
}
