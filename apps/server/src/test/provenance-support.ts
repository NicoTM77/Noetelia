import type { Kysely } from 'kysely';

import type { DatabaseSchema } from '../db/database.ts';
import { checkTexts, parseTexts, type PreparedText } from '../knowledge/text.ts';
import type { HttpResult } from './auth-harness.ts';

/**
 * Support of the provenance integration tests: deterministic directive IDs, the directives of the
 * Noetelia Markdown dialect for claims and citations, sources created through REST, and the
 * preparation of a body for the shared writer (layers 1 and 2 of the validation).
 */

type Db = Kysely<DatabaseSchema>;

const hex = (n: number): string => n.toString(16).padStart(12, '0');

/** Lowercase UUIDv7 literals that cannot collide with generated IDs. */
export const claimId = (n: number): string => `0193a5c4-7e31-7a00-8000-${hex(n)}`;
export const citeId = (n: number): string => `0193a5c4-7e32-7a00-8000-${hex(n)}`;
export const MISSING_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8cff';

export interface CitationOptions {
  readonly id: string;
  readonly kind?: 'quote' | 'paraphrase' | 'synthesis';
  readonly stance?: 'supports' | 'contradicts' | 'qualifies' | 'background';
  /** Source IDs, each optionally followed by `#locator`. */
  readonly sources: readonly string[];
  readonly passage?: string;
  readonly note?: string;
}

/** The attributes of a `:cite` directive; `src` is repeated per source. */
export function citeAttributes(options: CitationOptions): string {
  const parts = [`id=${options.id}`, `kind=${options.kind ?? 'paraphrase'}`];
  if (options.stance !== undefined) parts.push(`stance=${options.stance}`);
  for (const src of options.sources) parts.push(`src="noetelia:source/${src}"`);
  if (options.passage !== undefined) parts.push(`passage="${options.passage}"`);
  if (options.note !== undefined) parts.push(`note="${options.note}"`);
  return parts.join(' ');
}

/** A bare citation: it supports the text since the previous citation. */
export const cite = (options: CitationOptions): string => `:cite{${citeAttributes(options)}}`;

/** A claim span, with its attributes after the label. */
export const claimSpan = (id: string, text: string): string => `:claim[${text}]{id=${id}}`;

export interface NewSource {
  readonly id: string;
  readonly revision: string;
}

interface Poster {
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<HttpResult>;
}

/** Creates a source through `source.create` and returns its ID and revision token. */
export async function createSourceVia(
  me: Poster,
  csl: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<NewSource> {
  const response = await me.post('/api/v1/sources', { type: 'book', csl, ...extra });
  if (response.status !== 201) throw new Error(`source.create failed: ${response.text}`);
  const body = response.json<{ id: string; revision: string }>();
  return { id: body.id, revision: body.revision };
}

/** A body that passed both validation layers, ready for the shared revision writer. */
export async function prepareBody(
  db: Db,
  sectionId: string,
  source: string,
): Promise<PreparedText> {
  const inputs = [{ path: '/body_source', source, profile: 'body' as const, ownerId: sectionId }];
  const parsed = parseTexts(inputs);
  const [prepared] = await checkTexts(db, { videoHosts: [] }, inputs, parsed);
  if (prepared === undefined) throw new Error('no prepared text');
  return prepared;
}
