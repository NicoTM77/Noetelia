/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { expect } from 'vitest';

import type { HttpResult } from './auth-harness.ts';
import { createSourceVia } from './provenance-support.ts';
import type { Suite } from './organization-support.ts';

/**
 * Builders and calls of the trash tests (card v0.2-9): entities are created through the real REST
 * operations, deleted, restored and purged through the operations under test, and read back through
 * the public read operations, so every assertion is about observable behaviour.
 */

export const ifMatch = (revision: string): Record<string, string> => ({
  'if-match': `"${revision}"`,
});

let counter = 1000;
export const next = (): number => (counter += 1);

export interface Made {
  id: string;
  revision: string;
  sections: { id: string }[];
}

export async function makeArticle(
  s: Suite,
  folder: string,
  title = `Article ${String(next())}`,
  source?: string,
): Promise<Made> {
  const response = await s.me.post('/api/v1/articles', {
    title,
    language: 'en',
    home_folder_id: folder,
    ...(source === undefined ? {} : { document: { source } }),
  });
  expect(response.status, response.text).toBe(201);
  return response.json<Made>();
}

export async function makeSource(
  s: Suite,
  title = `Source ${String(next())}`,
): Promise<{ id: string; revision: string }> {
  return createSourceVia(s.me, { title });
}

export async function makeTag(
  s: Suite,
  name = `tag-${String(next())}`,
): Promise<{ id: string; revision: string }> {
  const response = await s.me.post('/api/v1/tags', { name });
  expect(response.status, response.text).toBe(201);
  return response.json();
}

export async function makeFolder(
  s: Suite,
  name = `Folder ${String(next())}`,
  parentId?: string,
): Promise<{ id: string; revision: string }> {
  const response = await s.me.post('/api/v1/folders', {
    name,
    ...(parentId === undefined ? {} : { parent_id: parentId }),
  });
  expect(response.status, response.text).toBe(201);
  return response.json();
}

export const end = (entityType: string, id: string) => ({ entity_type: entityType, id });

export async function makeRelationship(
  s: Suite,
  type: string,
  source: { entity_type: string; id: string },
  target: { entity_type: string; id: string },
  extra: Record<string, unknown> = {},
): Promise<{ id: string; revision: string }> {
  const response = await s.me.post('/api/v1/relationships', { type, source, target, ...extra });
  expect(response.status, response.text).toBe(201);
  return response.json();
}

/** The current `ETag` token of an entity, read through its `get` operation. */
export async function tokenOf(s: Suite, path: string): Promise<string> {
  const response = await s.me.get(path);
  expect(response.status, response.text).toBe(200);
  const etag = response.headers.etag;
  if (typeof etag !== 'string') throw new Error('no ETag');
  return etag.slice(1, -1);
}

export interface TrashOptions {
  readonly token?: string;
  readonly reason?: string;
  readonly dryRun?: boolean;
  readonly headers?: Record<string, string>;
}

/** `DELETE <path>` as the owner's browser sends it (soft delete). */
export function trashIt(
  s: Suite,
  path: string,
  revision: string,
  options: TrashOptions = {},
): Promise<HttpResult> {
  return s.me.delete(`${path}${options.dryRun === true ? '?dry_run=true' : ''}`, {
    ...ifMatch(revision),
    ...(options.token === undefined ? {} : { 'x-confirmation-token': options.token }),
    ...(options.reason === undefined ? {} : { 'x-delete-reason': options.reason }),
    ...(options.headers ?? {}),
  });
}

/** Deletes with a dry run first, as the dialog does, and confirms with its token if it asks. */
export async function trashConfirmed(
  s: Suite,
  path: string,
  revision: string,
  reason?: string,
): Promise<HttpResult> {
  const preview = await trashIt(s, path, revision, { dryRun: true });
  expect(preview.status, preview.text).toBe(200);
  const body = preview.json<{ confirmation_token: string }>();
  return trashIt(s, path, revision, {
    token: body.confirmation_token,
    ...(reason === undefined ? {} : { reason }),
  });
}

export async function trashItem(s: Suite, id: string): Promise<any> {
  const page = (await s.me.get('/api/v1/trash?limit=200')).json<{ items: any[] }>();
  return page.items.find((item) => item.id === id);
}

export function restoreIt(
  s: Suite,
  id: string,
  revision: string,
  extra: Record<string, string> = {},
): Promise<HttpResult> {
  return s.me.post(`/api/v1/trash/${id}/restore`, undefined, { ...ifMatch(revision), ...extra });
}

export function purgeIt(
  s: Suite,
  id: string,
  revision: string,
  dryRun = false,
): Promise<HttpResult> {
  return s.me.delete(`/api/v1/trash/${id}${dryRun ? '?dry_run=true' : ''}`, ifMatch(revision));
}

/** Row counts of the tables a purge or a rolled-back purge could touch. */
export async function snapshotOf(s: Suite): Promise<Record<string, number>> {
  const db = s.harness.handle.db;
  const tables = [
    'article',
    'section',
    'claim',
    'citation',
    'source',
    'folder',
    'tag',
    'relationship',
    'revision',
    'media_reference',
    'trash_entry',
    'trash_member',
    'content_tombstone',
    'audit_log',
    'idempotency_record',
  ] as const;
  const out: Record<string, number> = {};
  for (const table of tables) {
    const row = await db
      .selectFrom(table)
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    out[table] = Number(row.n);
  }
  return out;
}
