import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  idempotencyKeyOf,
  IDEMPOTENCY_RETENTION_SECONDS,
  requestFingerprint,
} from './idempotency.ts';

interface Case {
  id: string;
  kind: string;
  input?: {
    operation: string;
    path_params: Record<string, string>;
    query: Record<string, string[]>;
    body: unknown;
  };
  canonical?: string;
  sha256?: string;
  key?: string;
  valid?: boolean;
}

const vectors = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../spec/vectors/rest/idempotency.json', import.meta.url)),
    'utf8',
  ),
) as { cases: Case[] };

const conventions = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../spec/openapi/rest-conventions.json', import.meta.url)),
    'utf8',
  ),
) as { idempotency: { retention_seconds: number } };

describe('request fingerprint against the hand-computed vectors of the contract', () => {
  const fingerprints = vectors.cases.filter((c) => c.kind === 'fingerprint');

  it('has vectors', () => {
    expect(fingerprints.length).toBeGreaterThan(4);
  });

  it.each(fingerprints.map((c) => [c.id, c] as const))('%s', (_id, vector) => {
    const input = vector.input;
    if (input === undefined) throw new Error('vector without input');
    expect(
      canonicalJson({
        operation: input.operation,
        path_params: input.path_params,
        query: input.query,
        body: input.body,
      }),
    ).toBe(vector.canonical);
    expect(
      requestFingerprint({
        operation: input.operation,
        pathParams: input.path_params,
        query: input.query,
        body: input.body,
      }),
    ).toBe(vector.sha256);
  });
});

describe('idempotency key format', () => {
  const keys = vectors.cases.filter((c) => c.kind === 'key-validation');

  it.each(keys.map((c) => [c.id, c] as const))('%s', (_id, vector) => {
    const result = idempotencyKeyOf(vector.key, true);
    expect(result.items.length === 0).toBe(vector.valid);
    expect(result.key !== undefined).toBe(vector.valid);
  });

  it('is refused where the operation does not support it', () => {
    expect(idempotencyKeyOf('a'.repeat(20), false).items[0]?.code).toBe('idempotency_unsupported');
    expect(idempotencyKeyOf(undefined, false)).toEqual({ key: undefined, items: [] });
  });

  it('retains a record for the period of the contract', () => {
    expect(IDEMPOTENCY_RETENTION_SECONDS).toBe(conventions.idempotency.retention_seconds);
  });
});
