/* eslint-disable @typescript-eslint/no-explicit-any -- parsed JSON response bodies are checked against the contract schemas and then read untyped */
import { expect, it } from 'vitest';

import {
  createOpenApiValidators,
  loadOpenApi,
  type OpenApiValidators,
} from '../../../../packages/contract-tests/src/openapi-files.ts';
import type { Scope } from '../knowledge/authorize.ts';
import {
  browserHeaders,
  ORIGIN,
  provisionOwner,
  startHarness,
  type Harness,
  type HttpResult,
  type SessionState,
} from './auth-harness.ts';
import {
  AGENT_PRESET,
  asOwner,
  bearer,
  bearerRegistry,
  DEVICE_PRESET,
  insertClient,
} from './knowledge-support.ts';

/**
 * Shared fixture of the integration tests of folders, tags and relationships: the real server on a
 * throw-away PostgreSQL 18 database, the owner session, an agent, a read-only agent, a write-only
 * agent and a device (all with real principals), response validation against the contract schemas
 * of `spec/openapi/v1.yaml`, and the table-driven check of authentication, CSRF, principal type
 * and scope that card v0.2-14 requires of every new endpoint.
 */

export const MISSING_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8cff';

export interface Client {
  readonly token: string;
  readonly caller: { readonly principalId: string };
}

export interface Suite {
  readonly harness: Harness;
  readonly owner: SessionState;
  readonly me: ReturnType<typeof asOwner>;
  readonly agent: Client;
  readonly readOnlyAgent: Client;
  readonly writeOnlyAgent: Client;
  readonly device: Client;
  readonly validators: OpenApiValidators;
  conforms(schema: string, value: unknown): void;
  problemOf(response: HttpResult, status: number, code: string): Problem;
  /** A further agent or device principal with exactly these scopes (a fake token). */
  client(kind: 'agent' | 'device', scopes: readonly Scope[]): Promise<Client>;
  /** A request as a bearer client sends it (merge patches carry their own content type). */
  as(
    client: Client,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<HttpResult>;
  close(): Promise<void>;
}

export interface Problem {
  status: number;
  code: string;
  category: string;
  errors?: {
    location: string;
    path: string;
    code: string;
    details?: Record<string, any>;
    message: string;
  }[];
  required_scopes?: string[];
  current?: { id: string; revision: string };
}

export async function startSuite(): Promise<Suite> {
  const registry = bearerRegistry();
  const harness = await startHarness({ bearer: registry.resolver });
  try {
    const owner = await provisionOwner(harness);
    const validators = createOpenApiValidators(loadOpenApi());
    const agent = await insertClient(harness, 'agent', AGENT_PRESET, 'Curator');
    const readOnlyAgent = await insertClient(harness, 'agent', ['knowledge:read']);
    const writeOnlyAgent = await insertClient(harness, 'agent', ['knowledge:write']);
    const device = await insertClient(harness, 'device', DEVICE_PRESET);
    for (const client of [agent, readOnlyAgent, writeOnlyAgent, device]) registry.add(client);

    const conforms = (schema: string, value: unknown): void => {
      const validate = validators.compile({ $ref: `#/components/schemas/${schema}` });
      expect(validate(value), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);
    };
    return {
      harness,
      owner,
      me: asOwner(harness, owner),
      agent,
      readOnlyAgent,
      writeOnlyAgent,
      device,
      validators,
      conforms,
      problemOf(response, status, code) {
        expect(response.status, response.text).toBe(status);
        expect(response.headers['content-type']).toContain('application/problem+json');
        const body = response.json<Problem>();
        expect(body.code).toBe(code);
        conforms('Problem', body);
        return body;
      },
      async client(kind, scopes) {
        const added = await insertClient(harness, kind, scopes);
        registry.add(added);
        return added;
      },
      as: (client, method, path, body, headers = {}) =>
        harness.http(method, path, {
          headers: {
            ...bearer(client.token),
            ...(method === 'PATCH' ? { 'content-type': 'application/merge-patch+json' } : {}),
            ...headers,
          },
          ...(body === undefined ? {} : { body }),
        }),
      close: () => harness.close(),
    };
  } catch (error) {
    await harness.close();
    throw error;
  }
}

/**
 * Walks a keyset-paginated listing page by page (the `path` carries the filters and the page
 * size) and returns every item in order; each page must stay within `maxPage` items.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- T names the item shape the caller expects
export async function walkPages<T>(
  suite: Suite,
  path: string,
  maxPage: number,
): Promise<{ items: T[]; pages: number }> {
  const items: T[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const url: string = cursor === null ? path : `${path}&cursor=${cursor}`;
    const page = (await suite.me.get(url)).json<{ items: T[]; next_cursor: string | null }>();
    expect(page.items.length).toBeLessThanOrEqual(maxPage);
    items.push(...page.items);
    cursor = page.next_cursor;
    pages += 1;
  } while (cursor !== null && pages < 100);
  return { items, pages };
}

export interface GuardEndpoint {
  /** The operation key of the matrix (`folder.update`, …). */
  readonly name: string;
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly path: () => string;
  /** A valid request body of a write. */
  readonly body?: () => unknown;
  /** Further headers of a valid request (`If-Match` of a conditional write). */
  readonly headers?: () => Record<string, string>;
  /** Whether agents may call the operation (the `principals` of the matrix). */
  readonly agent: boolean;
  /** The AND-set of scopes of the matrix. */
  readonly scopes: readonly Scope[];
}

const isWrite = (endpoint: GuardEndpoint): boolean => endpoint.method !== 'GET';

/**
 * Registers the checks that every new endpoint needs against the merged contract (API
 * specification §14.6): a missing credential is the one uniform `401`; an invalid bearer token is
 * `401` and a valid cookie does not rescue it; a cookie session needs the CSRF token and origin on
 * unsafe methods (`403 csrf_failed`); a device is not a principal of any knowledge write; the
 * scopes are an explicit AND-set (`403 insufficient_scope` with `required_scopes`); the guard
 * answers before the body or the target is looked at.
 */
export function guardTests(suite: () => Suite, endpoints: () => readonly GuardEndpoint[]): void {
  const requestOf = (endpoint: GuardEndpoint, headers: Record<string, string>) => {
    const s = suite();
    return s.harness.http(endpoint.method, endpoint.path(), {
      headers: {
        ...(endpoint.method === 'PATCH' ? { 'content-type': 'application/merge-patch+json' } : {}),
        ...(endpoint.headers?.() ?? {}),
        ...headers,
      },
      ...(endpoint.body === undefined ? {} : { body: endpoint.body() }),
    });
  };

  it('a missing credential is the one uniform 401 on every operation', async () => {
    for (const endpoint of endpoints()) {
      const response = await requestOf(endpoint, {});
      suite().problemOf(response, 401, 'unauthenticated');
      expect(response.headers['www-authenticate'], endpoint.name).toBe('Bearer realm="noetelia"');
    }
  });

  it('an invalid or unknown bearer token is a 401 and a valid cookie does not rescue it', async () => {
    const s = suite();
    for (const endpoint of endpoints()) {
      for (const authorization of ['Bearer unknown-token', 'Basic dXNlcjpwYXNz']) {
        const response = await requestOf(endpoint, {
          authorization,
          cookie: s.owner.cookie,
          'x-csrf-token': s.owner.csrf,
          origin: ORIGIN,
        });
        s.problemOf(response, 401, 'unauthenticated');
        expect(response.headers['www-authenticate'], endpoint.name).toContain(
          authorization.startsWith('Bearer') ? 'error="invalid_token"' : 'Bearer realm="noetelia"',
        );
      }
    }
  });

  it('a cookie session needs a valid CSRF token and origin on every write (403 csrf_failed)', async () => {
    const s = suite();
    const { cookie, csrf } = s.owner;
    const variants: Record<string, string>[] = [
      { cookie, origin: ORIGIN }, // no token
      { cookie, origin: ORIGIN, 'x-csrf-token': 'x'.repeat(csrf.length) }, // wrong token
      { cookie, 'x-csrf-token': csrf }, // no origin indicator
      { cookie, 'x-csrf-token': csrf, origin: 'https://evil.example' }, // foreign origin
    ];
    for (const endpoint of endpoints().filter(isWrite)) {
      for (const headers of variants) {
        s.problemOf(await requestOf(endpoint, headers), 403, 'csrf_failed');
      }
    }
  });

  it('answers authentication and CSRF before principal, scope, validation or existence', async () => {
    const s = suite();
    for (const endpoint of endpoints()) {
      const missing = endpoint.path().replaceAll(/[0-9a-f]{8}-[0-9a-f-]{27}/gu, MISSING_ID);
      // an unauthenticated request to a missing target is 401, not 404 (no existence oracle)
      const unauthenticated = await s.harness.http(endpoint.method, missing, {
        headers:
          endpoint.method === 'PATCH' ? { 'content-type': 'application/merge-patch+json' } : {},
        ...(isWrite(endpoint) ? { body: { nonsense: true } } : {}),
      });
      s.problemOf(unauthenticated, 401, 'unauthenticated');
    }
  });

  it('devices are no principal of a write; reading needs knowledge:read and no other scope implies it', async () => {
    const s = suite();
    for (const endpoint of endpoints()) {
      if (isWrite(endpoint)) {
        // refused as a principal before the (invalid) body or the missing target is looked at
        const response = await s.as(s.device, endpoint.method, endpoint.path(), { nonsense: true });
        s.problemOf(response, 403, 'principal_not_permitted');
      } else {
        const refused = await s.as(s.writeOnlyAgent, endpoint.method, endpoint.path());
        const problem = s.problemOf(refused, 403, 'insufficient_scope');
        expect(problem.required_scopes, endpoint.name).toEqual(['knowledge:read']);
        expect(refused.headers['www-authenticate']).toBe(
          'Bearer realm="noetelia", error="insufficient_scope", scope="knowledge:read"',
        );
        for (const allowed of [s.readOnlyAgent, s.device, s.agent]) {
          const ok = await s.as(allowed, endpoint.method, endpoint.path());
          expect(ok.status, `${endpoint.name} ${ok.text}`).toBe(200);
        }
      }
    }
  });

  it('a write needs both knowledge:write and knowledge:read, and no other scope implies them (R1)', async () => {
    const s = suite();
    for (const endpoint of endpoints().filter(
      (candidate) => isWrite(candidate) && candidate.agent,
    )) {
      for (const client of [s.readOnlyAgent, s.writeOnlyAgent]) {
        const response = await s.as(
          client,
          endpoint.method,
          endpoint.path(),
          { nonsense: true },
          endpoint.headers?.() ?? {},
        );
        const problem = s.problemOf(response, 403, 'insufficient_scope');
        expect(problem.required_scopes, endpoint.name).toEqual([...endpoint.scopes]);
        expect(response.headers['www-authenticate']).toBe(
          `Bearer realm="noetelia", error="insufficient_scope", scope="${endpoint.scopes.join(' ')}"`,
        );
      }
    }
  });
}

export { browserHeaders };
