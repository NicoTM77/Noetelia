import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { expect } from 'vitest';

import { defaultMediaPolicy, type MediaPolicy } from '../media/policy.ts';
import type { ProcessRunner } from '../media/runner.ts';
import type { UploadHooks } from '../media/upload.ts';
import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
import {
  browserHeaders,
  provisionOwner,
  startHarness,
  type Harness,
  type HttpResult,
  type SessionState,
} from './auth-harness.ts';
import { AGENT_PRESET, bearerRegistry, DEVICE_PRESET, insertClient } from './knowledge-support.ts';

/**
 * Support of the media integration tests: a started server with its owner session and a client of
 * each principal kind, request helpers for the raw-bytes operations and inspection of the database
 * and of the media volume.
 */

export const API = '/api/v1/media';
export const KEY = 'upload-key-0123456789abcdef';

export const sha256 = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('hex');

export interface Problem {
  status: number;
  code: string;
  retryable: boolean;
  limit?: string;
  accepted_media_types?: string[];
  required_scopes?: string[];
  errors?: { location: string; path: string; code: string }[];
  retry_after_seconds?: number;
}

export interface Descriptor {
  id: string;
  media_type: string;
  kind: string;
  byte_size: number;
  width?: number;
  height?: number;
  duration_seconds?: number;
  renditions: { rendition: string; width: number; height: number; media_type: string }[];
  created_at: string;
}

export interface Client {
  readonly token: string;
}

export interface Fixture {
  readonly harness: Harness;
  readonly owner: SessionState;
  readonly validators: OpenApiValidators;
  readonly agent: Client;
  readonly readOnlyAgent: Client;
  readonly writeOnlyAgent: Client;
  readonly device: Client;
  readonly deviceNoRead: Client;
  /** Registers one more agent with read and write scope (a further principal). */
  addAgent(): Promise<Client>;
  upload(
    type: string | undefined,
    bytes: Uint8Array,
    headers?: Record<string, string>,
  ): Promise<HttpResult>;
  read(id: string, query?: string, headers?: Record<string, string>): Promise<HttpResult>;
  conforms(schema: string, value: unknown): void;
  problem(response: HttpResult, status: number, code: string): Problem;
}

export interface FixtureOptions {
  policy?: MediaPolicy;
  runner?: ProcessRunner;
  hooks?: UploadHooks;
  freeSpace?: () => Promise<number>;
  /** Registers the media recovery job on the queue (off by default in tests). */
  mediaRecovery?: boolean;
}

export async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const registry = bearerRegistry();
  const media = {
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(options.runner === undefined ? {} : { runner: options.runner }),
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
    ...(options.freeSpace === undefined ? {} : { freeSpace: options.freeSpace }),
  };
  const harness = await startHarness({
    bearer: registry.resolver,
    media,
    ...(options.mediaRecovery === undefined ? {} : { mediaRecovery: options.mediaRecovery }),
  });
  const owner = await provisionOwner(harness);
  const validators = createOpenApiValidators(loadOpenApi());
  const client = async (
    kind: 'agent' | 'device',
    scopes: Parameters<typeof insertClient>[2],
    name?: string,
  ): Promise<Client> => {
    const created = await insertClient(harness, kind, scopes, name);
    registry.add(created);
    return created;
  };
  const conforms = (schema: string, value: unknown): void => {
    const validate = validators.compile({ $ref: `#/components/schemas/${schema}` });
    expect(validate(value), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
  };
  return {
    harness,
    owner,
    validators,
    agent: await client('agent', AGENT_PRESET, 'Curator'),
    readOnlyAgent: await client('agent', ['knowledge:read']),
    writeOnlyAgent: await client('agent', ['knowledge:write']),
    device: await client('device', DEVICE_PRESET),
    deviceNoRead: await client('device', ['learning:read']),
    addAgent: () => client('agent', AGENT_PRESET),
    upload: (type, bytes, headers = {}) =>
      harness.http('POST', API, {
        headers: browserHeaders(owner, {
          ...(type === undefined ? {} : { 'content-type': type }),
          ...headers,
        }),
        bytes,
      }),
    read: (id, query = '', headers = {}) =>
      harness.http('GET', `${API}/${id}${query}`, {
        headers: { cookie: owner.cookie, ...headers },
      }),
    conforms,
    problem(response, status, code) {
      expect(response.status, response.text).toBe(status);
      expect(response.headers['content-type']).toContain('application/problem+json');
      const body = response.json<Problem>();
      expect(body.code).toBe(code);
      conforms('Problem', body);
      return body;
    },
  };
}

/** Every file below `root`, relative and sorted. */
export async function listFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else found.push(path.slice(root.length + 1));
    }
  };
  await walk(root);
  return found.sort();
}

export const mediaRows = (f: Fixture) =>
  f.harness.handle.db.selectFrom('media').selectAll().orderBy('id').execute();

export const auditActions = (f: Fixture, action: string) =>
  f.harness.handle.db
    .selectFrom('audit_log')
    .selectAll()
    .where('action', '=', action as 'media.uploaded')
    .orderBy('occurred_at')
    .execute();

/** Waits until `check` holds (a cleanup after a dropped connection is asynchronous). */
export async function eventually(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** No copy, no file: nothing a failed upload created survives. */
export async function nothingLeft(f: Fixture): Promise<void> {
  expect(await mediaRows(f)).toEqual([]);
  expect(await listFiles(f.harness.mediaDir)).toEqual([]);
}

/** The default policy with some members replaced. */
export const lowered = (change: (policy: MediaPolicy) => Partial<MediaPolicy>): MediaPolicy => {
  const base = defaultMediaPolicy();
  return { ...base, ...change(base) };
};

export type { HttpResult };
