// Checks of the REST contract spec/openapi/v1.yaml (docs/API_SPECIFICATION.md §3.4, §11, §14; card v0.2-14).
// Lint = OpenAPI 3.1 meta-schema validation plus the project rules of §3.4 evaluated here; the
// examples of the document are validated against the schemas they illustrate.

import { Validator } from '@seriousme/openapi-schema-validator';
import { describe, expect, it } from 'vitest';

import {
  asRecord,
  clone,
  collectOperations,
  collectRefs,
  createOpenApiValidators,
  deref,
  isRecord,
  loadOpenApi,
  loadSchemaFiles,
  parametersOf,
  resolveLocal,
  stubExternalRefs,
} from './openapi-files.ts';
import type { JsonRecord } from './openapi-files.ts';
import type { Matrix, MatrixOperation } from './reference.ts';
import { readJson, readText, repoRoot, specRoot } from './spec-files.ts';
import { join } from 'node:path';

interface RestConventions {
  api: {
    base_path: string;
    unversioned_paths: string[];
    openapi: { version: string; json_schema_dialect: string };
  };
  pagination: { limit: { default: number; min: number; max: number } };
  validation_item_codes: string[];
  error_registry: {
    code: string;
    status: number;
    category: string;
    retryable: boolean;
    title: string;
  }[];
}

interface MediaPolicy {
  types: { type: string; stored_type: string; max_upload_bytes: number }[];
}

/** Removed from the v0.2.0 matrix by the owner's decision G-1 (docs/API_SPECIFICATION.md §14.4). */
const REMOVED_CLAIM_WRITES = ['claim.create', 'claim.update', 'claim.delete'];

const doc = loadOpenApi();
const matrix = readJson<Matrix>(join(specRoot, 'openapi', 'scope-matrix.json'));
const conventions = readJson<RestConventions>(join(specRoot, 'openapi', 'rest-conventions.json'));
const mediaPolicy = readJson<MediaPolicy>(join(specRoot, 'openapi', 'media-policy.json'));
const operations = collectOperations(doc);
const matrixByKey = new Map<string, MatrixOperation>(matrix.operations.map((o) => [o.key, o]));
const components = asRecord(doc['components'], 'components');
const componentSchemas = asRecord(components['schemas'], 'components.schemas');
const apiSpec = readText(join(repoRoot, 'docs', 'API_SPECIFICATION.md'));

function matrixOf(key: string): MatrixOperation {
  const entry = matrixByKey.get(key);
  if (entry === undefined) throw new Error(`matrix has no ${key}`);
  return entry;
}

function statusCodes(operation: JsonRecord): string[] {
  return Object.keys(asRecord(operation['responses'], 'responses'));
}

describe('v1.yaml is a valid OpenAPI 3.1 document', () => {
  it('passes the OpenAPI 3.1 meta-schema (external schema-file references stubbed)', async () => {
    const validator = new Validator();
    const result = await validator.validate(stubExternalRefs(clone(doc)));
    expect(result.errors).toBeUndefined();
    expect(result.valid).toBe(true);
    expect(validator.version).toBe('3.1');
  });

  it('uses the dialect fixed by the conventions', () => {
    expect(doc['openapi']).toBe(conventions.api.openapi.version);
    expect(doc['jsonSchemaDialect']).toBe(conventions.api.openapi.json_schema_dialect);
    expect(asRecord(asRecord(doc['info'], 'info')['license'], 'license')['identifier']).toBe(
      'Apache-2.0',
    );
  });

  it('resolves every reference: local pointers and the relative JSON Schema files', () => {
    const files = new Set(loadSchemaFiles().map((file) => file.relativePath));
    const problems: string[] = [];
    for (const { at, ref } of collectRefs(doc)) {
      if (ref.startsWith('#/')) {
        try {
          resolveLocal(doc, ref);
        } catch {
          problems.push(`${at}: ${ref}`);
        }
        continue;
      }
      const [path = '', fragment] = ref.split('#', 2);
      if (!files.has(path)) {
        problems.push(`${at}: ${ref} (no such schema file)`);
        continue;
      }
      if (fragment !== undefined && fragment !== '') {
        const file = loadSchemaFiles().find((candidate) => candidate.relativePath === path);
        try {
          resolveLocal(asRecord(file?.schema, path), `#${fragment}`);
        } catch {
          problems.push(`${at}: ${ref} (pointer)`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('operations are bound to the scope matrix (§3.4, §4.2)', () => {
  it('binds every matrix operation exactly once and nothing else', () => {
    const ids = operations.map((entry) => entry.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const unknown = ids.filter((id) => !matrixByKey.has(id));
    expect(unknown).toEqual([]);
    const unbound = matrix.operations.map((o) => o.key).filter((key) => !ids.includes(key));
    expect(unbound).toEqual([]);
  });

  it('has no claim write operation: claims are derived from the section body (G-1, owner decision)', () => {
    const claimKeys = matrix.operations.map((o) => o.key).filter((key) => key.startsWith('claim.'));
    expect(claimKeys.sort()).toEqual(['claim.get', 'claim.list']);
    for (const key of REMOVED_CLAIM_WRITES) {
      expect(matrixByKey.has(key)).toBe(false);
      expect(operations.some((o) => o.operationId === key)).toBe(false);
    }
    expect(apiSpec).toMatch(/\| G-1 \|[^\n]*\| decided \(owner approved, D-086\) \|/u);
  });

  it('copies the matrix annotations onto each operation (x-noetelia-*)', () => {
    for (const { operation, operationId } of operations) {
      const entry = matrixOf(operationId);
      const label = operationId;
      expect([label, operation['x-noetelia-scopes']]).toEqual([label, entry.scopes]);
      expect([label, operation['x-noetelia-principals']]).toEqual([label, entry.principals]);
      expect([label, operation['x-noetelia-precondition']]).toEqual([label, entry.precondition]);
      expect([label, operation['x-noetelia-idempotency']]).toEqual([label, entry.idempotency]);
      expect([label, operation['x-noetelia-safeguards']]).toEqual([label, entry.safeguards]);
      expect([label, operation['x-noetelia-payload']]).toEqual([label, entry.payload]);
      expect([label, operation['x-noetelia-conditional-scopes']]).toEqual([
        label,
        entry.conditional_scopes,
      ]);
      expect(operation['x-noetelia-max-body-bytes'] !== undefined).toBe(
        entry.payload === 'binary' && entry.key === 'media.upload',
      );
    }
  });

  it('puts only the three operational paths outside the version prefix', () => {
    const unversioned = operations
      .filter((entry) => asRecord(entry.pathItem, 'path item')['servers'] !== undefined)
      .map((entry) => entry.path)
      .sort();
    expect(unversioned).toEqual([...conventions.api.unversioned_paths].sort());
    expect(doc['servers']).toEqual([
      { url: conventions.api.base_path, description: expect.any(String) as unknown },
    ]);
    for (const { path } of operations) expect(path.startsWith('/api/v1')).toBe(false);
  });

  it('declares the credential schemes and leaves unauthenticated operations open', () => {
    const schemes = asRecord(components['securitySchemes'], 'securitySchemes');
    expect(asRecord(schemes['bearer'], 'bearer')['scheme']).toBe('bearer');
    expect(asRecord(schemes['sessionCookie'], 'cookie')['in']).toBe('cookie');
    for (const { operation, operationId } of operations) {
      const entry = matrixOf(operationId);
      const security = operation['security'] as Record<string, unknown>[];
      const names = security.flatMap((requirement) => Object.keys(requirement)).sort();
      if (entry.authentication === 'none') expect([operationId, names]).toEqual([operationId, []]);
      else if (entry.principals.every((principal) => principal === 'session')) {
        expect([operationId, names]).toEqual([operationId, ['sessionCookie']]);
      } else expect([operationId, names]).toEqual([operationId, ['bearer', 'sessionCookie']]);
    }
  });
});

describe('request headers and parameters follow the matrix (§2, §8.3, §9)', () => {
  it('requires If-Match exactly on conditional operations and Idempotency-Key exactly on key-supported ones', () => {
    for (const { operation, operationId } of operations) {
      const entry = matrixOf(operationId);
      const params = parametersOf(doc, operation);
      const headers = params.filter((p) => p.location === 'header').map((p) => p.name);
      expect([operationId, headers.includes('If-Match')]).toEqual([
        operationId,
        entry.precondition === 'if-match',
      ]);
      expect([operationId, headers.includes('Idempotency-Key')]).toEqual([
        operationId,
        entry.idempotency === 'key-supported',
      ]);
      const ifMatch = params.find((p) => p.name === 'If-Match');
      if (ifMatch !== undefined) expect(ifMatch.required).toBe(true);
    }
  });

  it('asks cookie-session writes for the CSRF header and nothing else', () => {
    for (const { operation, operationId, method } of operations) {
      const entry = matrixOf(operationId);
      const hasCsrf = parametersOf(doc, operation).some((p) => p.name === 'X-CSRF-Token');
      const expected =
        method !== 'get' &&
        entry.authentication === 'required' &&
        entry.principals.includes('session');
      expect([operationId, hasCsrf]).toEqual([operationId, expected]);
    }
  });

  it('identifies entities by lowercase UUIDv7 path parameters', () => {
    for (const { operation, operationId } of operations) {
      for (const param of parametersOf(doc, operation).filter((p) => p.location === 'path')) {
        expect([operationId, param.name, param.required]).toEqual([operationId, param.name, true]);
        expect(asRecord(param.schema, 'schema')['$ref']).toBe('#/components/schemas/Id');
      }
    }
  });

  it('gives every collection the page parameters and an explicit order', () => {
    const lists = operations.filter(
      ({ operationId }) => operationId.endsWith('.list') || operationId === 'search.query',
    );
    expect(lists.length).toBeGreaterThanOrEqual(12);
    const limit = asRecord(asRecord(components['parameters'], 'parameters')['Limit'], 'Limit');
    expect(asRecord(limit['schema'], 'Limit schema')).toMatchObject({
      minimum: conventions.pagination.limit.min,
      maximum: conventions.pagination.limit.max,
      default: conventions.pagination.limit.default,
    });
    for (const { operation, operationId } of lists) {
      const refs = parametersOf(doc, operation).map((p) => p.reference);
      expect([operationId, refs.includes('#/components/parameters/Limit')]).toEqual([
        operationId,
        true,
      ]);
      expect([operationId, refs.includes('#/components/parameters/Cursor')]).toEqual([
        operationId,
        true,
      ]);
      expect([operationId, /order/iu.test(String(operation['description']))]).toEqual([
        operationId,
        true,
      ]);
      const ok = asRecord(asRecord(operation['responses'], 'responses')['200'], '200');
      const schema = asRecord(
        asRecord(asRecord(ok['content'], 'content')['application/json'], 'json')['schema'],
        'schema',
      );
      expect([operationId, String(schema['$ref']).endsWith('Page')]).toEqual([operationId, true]);
    }
  });

  it('declares the revision token, the validators and the creation headers on the right responses', () => {
    for (const { operation, operationId, method } of operations) {
      const entry = matrixOf(operationId);
      const responses = asRecord(operation['responses'], 'responses');
      if (entry.idempotency === 'key-supported') {
        const created = asRecord(responses['201'], '201');
        expect([operationId, Object.keys(asRecord(created['headers'], 'headers')).sort()]).toEqual([
          operationId,
          ['ETag', 'Idempotent-Replayed', 'Location', 'X-Request-Id'],
        ]);
      }
      if (
        entry.key.endsWith('.get') &&
        entry.group === 'knowledge' &&
        entry.key !== 'revision.get'
      ) {
        expect([operationId, Object.keys(responses).includes('304')]).toEqual([operationId, true]);
        expect(parametersOf(doc, operation).some((p) => p.name === 'If-None-Match')).toBe(true);
      }
      if (method === 'patch') {
        const body = asRecord(asRecord(operation['requestBody'], 'body')['content'], 'content');
        expect([operationId, Object.keys(body)]).toEqual([
          operationId,
          ['application/merge-patch+json'],
        ]);
      }
    }
  });
});

describe('every operation documents the errors it can produce (§3.4, §8.2)', () => {
  const registryStatuses = new Set(conventions.error_registry.map((entry) => String(entry.status)));
  const knownErrorComponents = new Set(Object.keys(asRecord(components['responses'], 'responses')));

  it('uses only registry statuses and shared error responses', () => {
    for (const { operation, operationId } of operations) {
      const responses = asRecord(operation['responses'], 'responses');
      for (const [status, response] of Object.entries(responses)) {
        if (/^[23]/u.test(status)) continue;
        expect([operationId, status, registryStatuses.has(status)]).toEqual([
          operationId,
          status,
          true,
        ]);
        const reference = asRecord(response, 'response')['$ref'];
        expect(typeof reference).toBe('string');
        expect(knownErrorComponents.has(String(reference).split('/').pop() ?? '')).toBe(true);
      }
    }
  });

  it('documents 400, 401, 403, 404, 412, 413, 415, 428 and 500 where they apply', () => {
    for (const { operation, operationId, method } of operations) {
      const entry = matrixOf(operationId);
      const codes = statusCodes(operation);
      const params = parametersOf(doc, operation);
      const hasInput = params.length > 0 || operation['requestBody'] !== undefined;
      const has = (code: string): [string, string, boolean] => [
        operationId,
        code,
        codes.includes(code),
      ];
      expect(has('500')).toEqual([operationId, '500', true]);
      if (entry.authentication === 'required') {
        expect(has('401')).toEqual([operationId, '401', true]);
        expect(has('403')).toEqual([operationId, '403', true]);
      }
      if (hasInput || operation['requestBody'] !== undefined)
        expect(has('400')).toEqual([operationId, '400', true]);
      if (params.some((p) => p.location === 'path') && entry.group === 'knowledge') {
        expect(has('404')).toEqual([operationId, '404', true]);
      }
      if (entry.precondition === 'if-match') {
        expect(has('412')).toEqual([operationId, '412', true]);
        expect(has('428')).toEqual([operationId, '428', true]);
      }
      if (operation['requestBody'] !== undefined) {
        expect(has('413')).toEqual([operationId, '413', true]);
        expect(has('415')).toEqual([operationId, '415', true]);
      }
      if (entry.idempotency === 'key-supported')
        expect(has('409')).toEqual([operationId, '409', true]);
      if (method === 'delete' && entry.group === 'knowledge' && entry.key !== 'trash.purge')
        expect(has('409')).toEqual([operationId, '409', true]);
    }
  });

  it('documents the media failure modes the UI must distinguish (UN-EDIT-10, UN-MEDIA-03)', () => {
    const upload = asRecord(
      operations.find((o) => o.operationId === 'media.upload')?.operation,
      'media.upload',
    );
    const codes = statusCodes(upload);
    for (const status of ['400', '408', '409', '413', '415', '429', '503'])
      expect(codes).toContain(status);
    const responses = asRecord(components['responses'], 'responses');
    const withExample = (name: string): string[] => {
      const content = asRecord(asRecord(responses[name], name)['content'], 'content');
      return Object.keys(
        asRecord(asRecord(content['application/problem+json'], 'problem')['examples'], 'examples'),
      );
    };
    expect(withExample('UploadTimeout')).toContain('upload_timeout');
    expect(withExample('Conflict')).toContain('upload_expired');
    expect(withExample('UnsupportedMediaType')).toContain('unsupported');
  });
});

describe('request and response schemas', () => {
  it('closes every JSON request schema (unknown members are validation errors, §2)', () => {
    for (const { operation, operationId } of operations) {
      const body = operation['requestBody'];
      if (body === undefined) continue;
      const content = asRecord(asRecord(body, 'body')['content'], 'content');
      for (const [mediaType, media] of Object.entries(content)) {
        if (!mediaType.includes('json')) continue;
        const schema = asRecord(deref(doc, asRecord(media, 'media')['schema']), 'schema');
        expect([operationId, mediaType, schema['additionalProperties']]).toEqual([
          operationId,
          mediaType,
          false,
        ]);
      }
    }
  });

  it('exposes no rendered HTML (card v0.2-4/5): no member is named html', () => {
    const offenders = collectPropertyNames(componentSchemas).filter((name) => /html/iu.test(name));
    expect(offenders).toEqual([]);
  });

  it('shows each page response as the shared envelope with a documented empty state', () => {
    const page = asRecord(componentSchemas['SearchPage'], 'SearchPage');
    expect(JSON.stringify(page)).toContain('page.schema.json#/$defs/Page');
    const examples = asRecord(components['examples'], 'examples');
    for (const name of [
      'FolderPageEmpty',
      'ArticlePageEmpty',
      'TrashPageEmpty',
      'SearchPageEmpty',
    ]) {
      const value = asRecord(asRecord(examples[name], name)['value'], 'value');
      expect(value['items']).toEqual([]);
      expect(value['next_cursor']).toBeNull();
    }
  });

  it('validates every example of the document against the schema it illustrates', () => {
    const validators = createOpenApiValidators(doc);
    const checked: string[] = [];
    const checkMedia = (where: string, media: unknown): void => {
      const record = asRecord(media, where);
      const examples = record['examples'];
      if (examples === undefined) return;
      const validate = validators.compile(record['schema']);
      for (const [name, example] of Object.entries(asRecord(examples, where))) {
        const value = asRecord(deref(doc, example), name)['value'];
        const valid = validate(value);
        expect([where, name, valid ? undefined : JSON.stringify(validate.errors)]).toEqual([
          where,
          name,
          undefined,
        ]);
        checked.push(`${where}/${name}`);
      }
    };
    for (const { operation, operationId } of operations) {
      for (const [status, response] of Object.entries(
        asRecord(operation['responses'], 'responses'),
      )) {
        const resolved = asRecord(deref(doc, response), `${operationId} ${status}`);
        const content = resolved['content'];
        if (content === undefined) continue;
        for (const [mediaType, media] of Object.entries(asRecord(content, 'content'))) {
          checkMedia(`${operationId} ${status} ${mediaType}`, media);
        }
      }
    }
    for (const [name, response] of Object.entries(asRecord(components['responses'], 'responses'))) {
      const content = asRecord(response, name)['content'];
      if (content === undefined) continue;
      for (const [mediaType, media] of Object.entries(asRecord(content, 'content'))) {
        checkMedia(`components ${name} ${mediaType}`, media);
      }
    }
    expect(checked.length).toBeGreaterThanOrEqual(20);
  });

  it('keeps every error example consistent with the code registry', () => {
    const registry = new Map(conventions.error_registry.map((entry) => [entry.code, entry]));
    let checked = 0;
    for (const [name, example] of Object.entries(asRecord(components['examples'], 'examples'))) {
      const body = asRecord(asRecord(example, name)['value'], name);
      if (typeof body['type'] !== 'string' || !body['type'].startsWith('urn:noetelia:error:'))
        continue;
      const entry = registry.get(String(body['code']));
      expect([name, entry === undefined]).toEqual([name, false]);
      expect([name, body['type']]).toEqual([name, `urn:noetelia:error:${String(body['code'])}`]);
      expect([name, body['status'], body['category'], body['retryable'], body['title']]).toEqual([
        name,
        entry?.status,
        entry?.category,
        entry?.retryable,
        entry?.title,
      ]);
      checked += 1;
    }
    expect(checked).toBeGreaterThanOrEqual(14);
  });

  it('rejects an invalid example (the example check is not vacuous)', () => {
    const validators = createOpenApiValidators(doc);
    const validate = validators.compile({ $ref: '#/components/schemas/Problem' });
    expect(validate({ type: 'urn:noetelia:error:not_found', status: 404 })).toBe(false);
    const stale = validators.compile({ $ref: '#/components/schemas/Problem' });
    expect(
      stale({
        type: 'urn:noetelia:error:stale_revision',
        title: 'x',
        status: 412,
        category: 'conflict',
        code: 'stale_revision',
        retryable: false,
        request_id: 'req_9f3a1c7e2b',
      }),
    ).toBe(false);
  });
});

describe('media operations follow SEC-P5 (media-policy.json, §8.5.1)', () => {
  it('declares the upload types and per-type byte limits of the policy', () => {
    const upload = asRecord(
      operations.find((o) => o.operationId === 'media.upload')?.operation,
      'media.upload',
    );
    const content = asRecord(asRecord(upload['requestBody'], 'body')['content'], 'content');
    expect(Object.keys(content).sort()).toEqual(mediaPolicy.types.map((t) => t.type).sort());
    for (const type of mediaPolicy.types) {
      expect(asRecord(content[type.type], type.type)['x-noetelia-max-body-bytes']).toBe(
        type.max_upload_bytes,
      );
    }
    expect(upload['x-noetelia-max-body-bytes']).toBe(
      Math.max(...mediaPolicy.types.map((t) => t.max_upload_bytes)),
    );
  });

  it('serves the stored types with the private-serving headers', () => {
    const read = asRecord(
      operations.find((o) => o.operationId === 'media.read')?.operation,
      'media.read',
    );
    const ok = asRecord(asRecord(read['responses'], 'responses')['200'], '200');
    expect(Object.keys(asRecord(ok['content'], 'content')).sort()).toEqual(
      mediaPolicy.types.map((t) => t.stored_type).sort(),
    );
    expect(Object.keys(asRecord(ok['headers'], 'headers')).sort()).toEqual(
      [
        'Cache-Control',
        'Content-Disposition',
        'Content-Security-Policy',
        'Cross-Origin-Resource-Policy',
        'ETag',
        'Referrer-Policy',
        'X-Content-Type-Options',
        'X-Request-Id',
      ].sort(),
    );
  });
});

describe('the domain item codes are registered (§8.4, §14.3)', () => {
  const registered = asRecord(doc['x-noetelia-item-codes'], 'x-noetelia-item-codes');
  const known = new Set<string>([
    ...conventions.validation_item_codes,
    ...Object.keys(registered),
    ...parserCodes(),
  ]);

  it('gives each registered code a status of 400 or 409 and mentions it in §14.3', () => {
    expect(Object.keys(registered).length).toBeGreaterThanOrEqual(12);
    for (const [code, entry] of Object.entries(registered)) {
      expect(code).toMatch(/^[a-z][a-z0-9_]{0,63}$/u);
      expect([400, 409]).toContain(asRecord(entry, code)['status']);
      expect(apiSpec).toContain(`\`${code}\``);
    }
  });

  it('uses only registered item codes in the examples', () => {
    const used: string[] = [];
    for (const value of Object.values(asRecord(components['examples'], 'examples'))) {
      const body = asRecord(asRecord(value, 'example')['value'], 'value');
      const errors = body['errors'];
      if (!Array.isArray(errors)) continue;
      for (const item of errors) used.push(String(asRecord(item, 'item')['code']));
    }
    expect(used.length).toBeGreaterThanOrEqual(7);
    expect(used.filter((code) => !known.has(code))).toEqual([]);
  });
});

describe('docs/API_SPECIFICATION.md §14.2 equals the routes of v1.yaml', () => {
  it('lists every operation with its method, path and success status, and nothing else', () => {
    const start = apiSpec.indexOf('### 14.2');
    const end = apiSpec.indexOf('### 14.3');
    expect(start).toBeGreaterThan(0);
    const table = apiSpec
      .slice(start, end)
      .split('\n')
      .flatMap((line) => {
        const match = /^\| `([a-z.]+)` \| `([A-Z]+) ([^`]+)` \| ([0-9/]+) \|$/u.exec(line);
        return match === null
          ? []
          : [`${match[1] ?? ''} ${match[2] ?? ''} ${match[3] ?? ''} ${match[4] ?? ''}`];
      });
    const actual = operations.map(({ operationId, method, path, pathItem, operation }) => {
      const prefix = pathItem['servers'] === undefined ? conventions.api.base_path : '';
      const success = Object.keys(asRecord(operation['responses'], 'responses'))
        .filter((status) => status.startsWith('2'))
        .join('/');
      return `${operationId} ${method.toUpperCase()} ${prefix}${path} ${success}`;
    });
    expect([...table].sort()).toEqual([...actual].sort());
  });
});

describe('the UI checklist of card v0.2-3 is answered row by row (gap ledger, §14)', () => {
  const dataNeeds = readText(join(repoRoot, 'docs', 'design', 'knowledge-ui', 'DATA_NEEDS.md'));
  const ledgerStart = apiSpec.indexOf('## 14.');
  const ledger = ledgerStart < 0 ? '' : apiSpec.slice(ledgerStart);
  const needIds = [...dataNeeds.matchAll(/^\| (UN-[A-Z]+-\d+) /gmu)].map((match) => match[1] ?? '');

  it('has a ledger section', () => {
    expect(ledgerStart).toBeGreaterThan(0);
    expect(needIds.length).toBeGreaterThanOrEqual(60);
  });

  it('lists every UN-* row with a status', () => {
    const missing = needIds.filter(
      (id) =>
        !new RegExp(`\\| ${id} \\|[^\\n]*\\| (resolved|decided|deferred|open) \\|`, 'u').test(
          ledger,
        ),
    );
    expect(missing).toEqual([]);
  });

  it('keeps every GAP row of the checklist from being silently dropped', () => {
    const gapRows = [...dataNeeds.matchAll(/^\| (UN-[A-Z]+-\d+) [^\n]*\*\*GAP/gmu)].map(
      (match) => match[1] ?? '',
    );
    expect(gapRows.length).toBeGreaterThanOrEqual(25);
    for (const id of gapRows) expect(ledger).toContain(id);
  });
});

const componentExamples = asRecord(components['examples'], 'examples');
const componentParameters = asRecord(components['parameters'], 'parameters');
const itemCodes = asRecord(doc['x-noetelia-item-codes'], 'x-noetelia-item-codes');

function schemaOf(name: string): JsonRecord {
  return asRecord(componentSchemas[name], name);
}

function exampleValue(name: string): JsonRecord {
  return asRecord(asRecord(componentExamples[name], name)['value'], `${name}.value`);
}

function operationOf(key: string): JsonRecord {
  return asRecord(operations.find((o) => o.operationId === key)?.operation, key);
}

function headerNames(key: string): string[] {
  return parametersOf(doc, operationOf(key))
    .filter((p) => p.location === 'header')
    .map((p) => p.name);
}

describe('section writes and the article revision (review H1, UX R1; D-013, P-1)', () => {
  it('states the rule normatively in §14.3', () => {
    expect(apiSpec).toContain(
      'Every write that changes a section changes the revision of every affected article',
    );
    expect(apiSpec).toMatch(/moved from one article to another[^*]*changes \*\*both\*\* articles/u);
    expect(apiSpec).toContain('true `412 stale_revision`');
  });

  it('returns the new article token(s) from every section write', () => {
    const refs = asRecord(schemaOf('AffectedArticles'), 'AffectedArticles');
    expect(refs['maxItems']).toBe(2);
    expect(refs['minItems']).toBe(1);
    const ref = schemaOf('ArticleRevisionRef');
    expect(ref['required']).toEqual(['article_id', 'revision', 'previous_revision']);
    for (const name of ['Section', 'TrashItem', 'RestoreResult']) {
      const properties = asRecord(schemaOf(name)['properties'], `${name}.properties`);
      expect([name, JSON.stringify(properties['affected_articles'])]).toEqual([
        name,
        JSON.stringify({ $ref: '#/components/schemas/AffectedArticles' }),
      ]);
    }
    expect(JSON.stringify(schemaOf('Revision'))).toContain('#/components/schemas/AffectedArticles');
  });

  it('documents the rule on the section operations and shows an example of each write', () => {
    for (const key of ['section.create', 'section.update', 'section.delete']) {
      const text = String(operationOf(key)['description']);
      expect([key, text.includes('affected_articles')]).toEqual([key, true]);
      expect([key, text.includes('Article revisions')]).toEqual([key, true]);
    }
    expect(String(operationOf('article.update')['description'])).toContain(
      'real `412 stale_revision`',
    );
    expect(JSON.stringify(schemaOf('Article'))).toContain('every write to one of its sections');
  });

  it('has examples whose affected_articles name the article of the write (and both on a move)', () => {
    const created = exampleValue('SectionCreated');
    const createdRefs = created['affected_articles'] as { article_id: string }[];
    expect(createdRefs.map((r) => r.article_id)).toEqual([created['article_id']]);

    const moved = exampleValue('SectionMoved');
    const movedRefs = moved['affected_articles'] as { article_id: string; revision: string }[];
    expect(movedRefs).toHaveLength(2);
    expect(new Set(movedRefs.map((r) => r.article_id)).size).toBe(2);
    expect(movedRefs.map((r) => r.article_id)).toContain(moved['article_id']);

    const deleted = exampleValue('SectionDeleted');
    const deletedRefs = deleted['affected_articles'] as { article_id: string }[];
    const parent = asRecord(deleted['parent'], 'parent');
    expect(deletedRefs.map((r) => r.article_id)).toEqual([parent['id']]);
  });

  it('validates the new response members: a malformed affected_articles is rejected', () => {
    const validators = createOpenApiValidators(doc);
    const validate = validators.compile({ $ref: '#/components/schemas/Section' });
    const good = clone(exampleValue('SectionCreated'));
    expect(validate(good)).toBe(true);
    const tooMany = clone(good);
    tooMany['affected_articles'] = [
      { article_id: 'a', revision: 'r1' },
      { article_id: 'b', revision: 'r2' },
      { article_id: 'c', revision: 'r3' },
    ];
    expect(validate(tooMany)).toBe(false);
    const unknownMember = clone(good);
    unknownMember['affected_articles'] = [
      { article_id: '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c9d', revision: 'r1', extra: 1 },
    ];
    expect(validate(unknownMember)).toBe(false);
  });
});

describe('change class and the confirmation token (review M1, M2, M3; D-6, D-051, D-055)', () => {
  const tokenOperations = [
    'article.update',
    'section.update',
    'source.update',
    'revision.revert',
    ...operations
      .map((o) => o.operationId)
      .filter((key) => key.endsWith('.delete') && key !== 'trash.purge'),
  ];

  it('carries the token only in the X-Confirmation-Token header, never in the URL or a body', () => {
    expect(componentParameters['ConfirmationTokenQuery']).toBeUndefined();
    expect(tokenOperations.length).toBe(10);
    for (const key of tokenOperations)
      expect([key, headerNames(key).includes('X-Confirmation-Token')]).toEqual([key, true]);
    for (const [name, schema] of Object.entries(componentSchemas)) {
      const properties = asRecord(asRecord(schema, name)['properties'] ?? {}, `${name}.properties`);
      expect([name, 'confirmation_token' in properties && !name.includes('DryRunResult')]).toEqual([
        name,
        false,
      ]);
    }
  });

  it('keeps the free-text delete reason out of the URL: X-Delete-Reason header on deletes', () => {
    const deletes = tokenOperations.filter((key) => key.endsWith('.delete'));
    expect(deletes.length).toBe(6);
    for (const key of deletes)
      expect([key, headerNames(key).includes('X-Delete-Reason')]).toEqual([key, true]);
  });

  it('has no query parameter that carries a token, secret or free-text reason (ASVS V14.2.1)', () => {
    const offenders: string[] = [];
    for (const { operation, operationId } of operations) {
      for (const parameter of parametersOf(doc, operation)) {
        if (
          parameter.location === 'query' &&
          /token|password|secret|reason|credential/iu.test(parameter.name)
        )
          offenders.push(`${operationId}:${parameter.name}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('registers confirmation_invalid (409) with the reasons expired, void and mismatch', () => {
    const entry = asRecord(itemCodes['confirmation_invalid'], 'confirmation_invalid');
    expect(entry['status']).toBe(409);
    const description = String(entry['description']);
    for (const reason of ['expired', 'void', 'mismatch']) expect(description).toContain(reason);
    const example = exampleValue('ErrorConfirmationInvalid');
    const item = asRecord((example['errors'] as unknown[])[0], 'item');
    expect(item['code']).toBe('confirmation_invalid');
    expect(['expired', 'void', 'mismatch']).toContain(
      asRecord(item['details'], 'details')['reason'],
    );
    const conflict = JSON.stringify(asRecord(components['responses'], 'responses')['Conflict']);
    expect(conflict).toContain('ErrorConfirmationInvalid');
  });

  it('defines the match: operation, target, If-Match revision, session, request fingerprint, age', () => {
    const start = apiSpec.indexOf('**Confirmation token (match rule');
    expect(start).toBeGreaterThan(0);
    const rule = apiSpec.slice(start, apiSpec.indexOf('\n', start));
    for (const part of [
      'same operation key',
      'same target ID',
      '`If-Match` revision',
      'same authenticated session',
      'request fingerprint',
      'change_class',
      'at most 10 minutes',
      '`expired`',
      '`void`',
      '`mismatch`',
    ])
      expect([part, rule.includes(part)]).toEqual([part, true]);
    expect(String(asRecord(componentParameters['DryRun'], 'DryRun')['description'])).toContain(
      '`412 stale_revision`',
    );
    expect(apiSpec).toContain('a dry run whose `If-Match` is stale answers `412 stale_revision`');
  });

  it('states the superseded rule uniformly on every content write', () => {
    for (const name of ['ArticleUpdate', 'SectionUpdate', 'SourceUpdate', 'RevertRequest']) {
      const text = String(schemaOf(name)['description']);
      expect([name, text.includes('superseded') && text.includes('X-Confirmation-Token')]).toEqual([
        name,
        true,
      ]);
    }
    for (const key of ['article.update', 'source.update', 'revision.revert']) {
      expect([key, String(operationOf(key)['description']).includes('superseded')]).toEqual([
        key,
        true,
      ]);
    }
    expect(String(schemaOf('ChangeClass')['description'])).toContain('change_class_not_applicable');
  });

  it('refuses superseded on section.create with a named 400 item', () => {
    const entry = asRecord(itemCodes['change_class_not_applicable'], 'change_class_not_applicable');
    expect(entry['status']).toBe(400);
    expect(String(schemaOf('SectionCreate')['description'])).toContain(
      'change_class_not_applicable',
    );
    expect(String(operationOf('section.create')['description'])).toContain(
      'change_class_not_applicable',
    );
    const item = asRecord(
      (exampleValue('ErrorChangeClassNotApplicable')['errors'] as unknown[])[0],
      'item',
    );
    expect([item['location'], item['path'], item['code']]).toEqual([
      'body',
      '/change_class',
      'change_class_not_applicable',
    ]);
    expect(JSON.stringify(asRecord(components['responses'], 'responses')['BadRequest'])).toContain(
      'ErrorChangeClassNotApplicable',
    );
  });
});

describe('purge disclosure (review M4; MEDIA_STORAGE.md §6.3 item 4, D-085)', () => {
  it('answers 200 with an impact or a result and no empty 204', () => {
    const codes = statusCodes(operationOf('trash.purge'));
    expect(codes).toContain('200');
    expect(codes).not.toContain('204');
    const schema = JSON.stringify(
      asRecord(
        asRecord(
          asRecord(asRecord(operationOf('trash.purge')['responses'], 'r')['200'], '200')['content'],
          'content',
        )['application/json'],
        'json',
      )['schema'],
    );
    expect(schema).toContain('PurgeImpact');
    expect(schema).toContain('PurgeResult');
  });

  it('discloses withdrawn and retained media, the withdrawal time and the earliest unlink time', () => {
    const counts = schemaOf('PurgeCounts');
    expect(counts['required']).toEqual(
      expect.arrayContaining(['media_withdrawn', 'media_retained']),
    );
    expect(schemaOf('PurgeImpact')['required']).toEqual(
      expect.arrayContaining(['media_withdrawal', 'gc_grace_seconds', 'earliest_unlink_at']),
    );
    expect(schemaOf('PurgeResult')['required']).toEqual(
      expect.arrayContaining([
        'purged_at',
        'counts',
        'media_withdrawn_at',
        'gc_grace_seconds',
        'earliest_unlink_at',
      ]),
    );
    const validators = createOpenApiValidators(doc);
    const result = validators.compile({ $ref: '#/components/schemas/PurgeResult' });
    expect(result(exampleValue('PurgeResultExample'))).toBe(true);
    const withoutRetained = clone(exampleValue('PurgeResultExample'));
    delete asRecord(withoutRetained['counts'], 'counts')['media_retained'];
    expect(result(withoutRetained)).toBe(false);
    const impact = validators.compile({ $ref: '#/components/schemas/PurgeImpact' });
    expect(impact(exampleValue('PurgeImpactExample'))).toBe(true);
    expect(apiSpec).toContain('`PurgeResult`');
  });
});

describe('document grammar errors are named and located (review M5, UX R3; P-1)', () => {
  const grammar = [
    'first_heading_level',
    'heading_level_jump',
    'tldr_too_long',
    'section_ids_mismatch',
    'duplicate_section_id',
    'empty_heading',
    'heading_too_long',
  ];

  it('registers each code as a 400 with its own NDG rule', () => {
    const rules = grammar.map((code) => {
      const entry = asRecord(itemCodes[code], code);
      expect([code, entry['status']]).toEqual([code, 400]);
      expect(String(entry['rule'])).toMatch(/^NDG-E\d{3}$/u);
      return String(entry['rule']);
    });
    expect(new Set(rules).size).toBe(grammar.length);
    for (const code of grammar)
      expect([code, JSON.stringify(schemaOf('DocumentInput')).includes(code)]).toEqual([
        code,
        true,
      ]);
  });

  it('states the first-heading rule and the shared parser in §14.3', () => {
    expect(apiSpec).toContain('**the first heading is level 1**');
    expect(apiSpec).toContain('implemented **once**, in `packages/content`');
    expect(apiSpec).toContain('identical');
  });

  it('shows located grammar errors that the error schema accepts', () => {
    const validators = createOpenApiValidators(doc);
    const validate = validators.compile({ $ref: '#/components/schemas/Problem' });
    const example = exampleValue('ErrorDocumentGrammar');
    expect(validate(example)).toBe(true);
    const items = example['errors'] as JsonRecord[];
    expect(items.map((item) => item['code'])).toEqual([
      'first_heading_level',
      'heading_level_jump',
      'section_ids_mismatch',
    ]);
    for (const item of items) {
      const code = String(item['code']);
      expect([code, item['rule']]).toEqual([code, asRecord(itemCodes[code], code)['rule']]);
    }
    expect(items[0]?.['span']).toBeDefined();
    expect(items[2]?.['span']).toBeUndefined();
  });
});

describe('claim removal by editing the body needs a confirmation (review N1; D-014, G-1, P-2)', () => {
  /** The operations through which a claim can disappear (claims have no write operation, G-1). */
  const claimRemovingOperations = ['section.update', 'article.update', 'revision.revert'];

  it('states the rule on every write that can remove a claim', () => {
    for (const key of claimRemovingOperations) {
      const text = String(operationOf(key)['description']);
      expect([key, text.includes('dependents_require_confirmation')]).toEqual([key, true]);
      expect([key, text.includes('details.claim_ids')]).toEqual([key, true]);
      expect([key, text.includes('Claim removal')]).toEqual([key, true]);
      expect([key, headerNames(key).includes('X-Confirmation-Token')]).toEqual([key, true]);
    }
  });

  it('answers the 409 conflict response with an example that lists the claims and their dependents', () => {
    for (const key of claimRemovingOperations) {
      expect([key, statusCodes(operationOf(key)).includes('409')]).toEqual([key, true]);
    }
    const example = exampleValue('ErrorClaimDependents');
    const items = example['errors'] as JsonRecord[];
    expect(items).toHaveLength(1);
    const item = asRecord(items[0], 'item');
    expect(item['code']).toBe('dependents_require_confirmation');
    const details = asRecord(item['details'], 'details');
    expect(details['claim_ids']).toHaveLength(1);
    const dependents = details['dependents'] as JsonRecord[];
    expect(dependents.map((d) => d['kind']).sort()).toEqual(['citation', 'relationship']);
    for (const dependent of dependents) expect(dependent['entity_type']).toBe('claim');
    const conflictResponse = asRecord(
      asRecord(components['responses'], 'responses')['Conflict'],
      'Conflict',
    );
    const conflict = asRecord(
      asRecord(conflictResponse['content'], 'content')['application/problem+json'],
      'problem',
    );
    expect(Object.keys(asRecord(conflict['examples'], 'examples'))).toContain('claim_dependents');
    const validators = createOpenApiValidators(doc);
    expect(validators.compile({ $ref: '#/components/schemas/Problem' })(example)).toBe(true);
    for (const dependent of dependents) {
      expect(validators.compile({ $ref: '#/components/schemas/DependentSummary' })(dependent)).toBe(
        true,
      );
    }
  });

  it('says what happens to the relationships and when no confirmation is needed', () => {
    const start = apiSpec.indexOf('- **Claim removal (D-014, G-1; proposal P-2).**');
    expect(start).toBeGreaterThan(0);
    const text = apiSpec.slice(start, apiSpec.indexOf('\n', start));
    for (const phrase of [
      '`disputes` or `supports` relationship',
      'soft-deleted with it',
      '`trash.restore`',
      '`details.claim_ids`',
      '`section.update`',
      'document save of `article.update`',
      '`revision.revert`',
      'A claim without dependents is removed without confirmation',
    ])
      expect([phrase, text.includes(phrase)]).toEqual([phrase, true]);
    expect(apiSpec).toMatch(
      /\| P-2 \|[^\n]*\| decided \(proposal; owner and UX approve with the PR\) \|/u,
    );
  });

  it('lists the claim removal among the cases of the token header and the item code', () => {
    expect(
      String(asRecord(componentParameters['ConfirmationTokenHeader'], 'h')['description']),
    ).toContain('removes a claim with dependents');
    const entry = asRecord(itemCodes['dependents_require_confirmation'], 'dependents');
    expect(String(entry['description'])).toContain('details.claim_ids');
    expect(String(schemaOf('Claim')['description'])).not.toContain('gap G-1');
  });
});

describe('the owner decisions D-6 and G-1 are recorded as D-086 (review N2)', () => {
  const log = readText(join(repoRoot, 'docs', 'DECISION_LOG.md'));
  const start = log.indexOf('### D-086 ·');

  it('has an entry in the format of D-085 with Decision, Does not waive and Affects', () => {
    expect(start).toBeGreaterThan(0);
    const entry = log.slice(start);
    for (const part of ['- **Decision:**', '- **Does not waive:**', '- **Affects:**'])
      expect([part, entry.includes(part)]).toEqual([part, true]);
    for (const part of ['D-6', 'G-1', 'X-Confirmation-Token', 'X-Delete-Reason', '`claim.delete`'])
      expect([part, entry.includes(part)]).toEqual([part, true]);
  });

  it('is referenced from §14.4 and from the changelog', () => {
    const table = apiSpec.slice(apiSpec.indexOf('### 14.4'), apiSpec.indexOf('### 14.5'));
    expect(table).toMatch(/\| D-6 \|[^\n]*D-086[^\n]*\|/u);
    expect(table).toMatch(/\| G-1 \|[^\n]*D-086[^\n]*\|/u);
    expect(readText(join(specRoot, 'CHANGELOG.md'))).toContain('D-086');
  });

  it('leaves no stale statement that D-6 or G-1 is open', () => {
    expect(apiSpec).not.toContain('wire form is not specified yet');
    expect(apiSpec).not.toContain('(D-6, open)');
  });
});

describe('the article token cannot hide a foreign edit (UX R4)', () => {
  interface Ref {
    article_id: string;
    revision: string;
    previous_revision: string;
  }

  /** The adoption rule of API_SPECIFICATION.md §14.3 as a client implements it. */
  function adopt(baseline: string, ref: Ref): { adopt: boolean; baseline: string } {
    return ref.previous_revision === baseline
      ? { adopt: true, baseline: ref.revision }
      : { adopt: false, baseline };
  }

  const refsOf = (name: string): Ref[] => (exampleValue(name)['affected_articles'] ?? []) as Ref[];

  it('requires previous_revision on every entry and rejects an entry without it', () => {
    const validators = createOpenApiValidators(doc);
    const validate = validators.compile({ $ref: '#/components/schemas/ArticleRevisionRef' });
    const good = clone(refsOf('SectionCreated')[0]) as unknown as JsonRecord;
    expect(validate(good)).toBe(true);
    const without = clone(good);
    delete without['previous_revision'];
    expect(validate(without)).toBe(false);
    expect(String(schemaOf('ArticleRevisionRef')['description'])).toContain(
      'only if `previous_revision` equals the baseline token',
    );
  });

  it('has examples whose previous_revision differs from the revision and chains across writes', () => {
    for (const name of ['SectionCreated', 'SectionMoved', 'SectionDeleted'])
      for (const ref of refsOf(name))
        expect([name, ref.previous_revision === ref.revision]).toEqual([name, false]);
    const [created] = refsOf('SectionCreated');
    const moved = refsOf('SectionMoved');
    const [deleted] = refsOf('SectionDeleted');
    const movedSource = moved.find((r) => r.article_id === created?.article_id);
    expect(movedSource?.previous_revision).toBe(created?.revision);
    expect(deleted?.previous_revision).toBe(movedSource?.revision);
  });

  it('adopts the token of the own consecutive writes and refuses one that hides a foreign edit', () => {
    const [created] = refsOf('SectionCreated');
    const moved = refsOf('SectionMoved').find((r) => r.article_id === created?.article_id);
    const [deleted] = refsOf('SectionDeleted');
    if (created === undefined || moved === undefined || deleted === undefined)
      throw new Error('examples missing');
    // The P-1 flow: create, move away, delete; every response continues the chain.
    let baseline = created.previous_revision;
    for (const ref of [created, moved, deleted]) {
      const step = adopt(baseline, ref);
      expect(step.adopt).toBe(true);
      baseline = step.baseline;
    }
    expect(baseline).toBe(deleted.revision);
    // Another session changed the article first: the response token includes its edit.
    const foreign = adopt(created.previous_revision, moved);
    expect(foreign).toEqual({ adopt: false, baseline: created.previous_revision });
  });

  it('states the adoption rule on the schema, the operations and in §14.3, including replays', () => {
    for (const key of ['section.create', 'section.update', 'section.delete']) {
      expect([key, String(operationOf(key)['description']).includes('previous_revision')]).toEqual([
        key,
        true,
      ]);
    }
    expect(String(schemaOf('AffectedArticles')['description'])).toContain('previous_revision');
    expect(apiSpec).toContain('**Adoption rule:**');
    expect(apiSpec).toContain('**only if `previous_revision` equals the baseline token it holds**');
    expect(apiSpec).toContain('the client does **not** adopt the token, it re-reads the article');
    expect(apiSpec).toContain('A replay of an idempotent `section.create`');
    expect(String(operationOf('section.create')['description'])).toContain('Idempotent-Replayed');
  });
});

describe('limits are counted in code points and the delete reason fits when encoded (UX N-2, N-3, N-4)', () => {
  it('sizes X-Delete-Reason for 500 code points of 4 UTF-8 bytes, percent-encoded', () => {
    const header = asRecord(componentParameters['DeleteReasonHeader'], 'DeleteReasonHeader');
    const schema = asRecord(header['schema'], 'schema');
    expect(schema['maxLength']).toBe(500 * 4 * 3);
    expect(String(header['description'])).toContain('Unicode code points');
    expect(apiSpec).toContain('at most 6000 encoded octets');
    expect(apiSpec).not.toContain('2048 octets');
    // 500 emoji, UTF-8 encoded and percent-encoded, still fit.
    const encoded = encodeURIComponent('😀'.repeat(500));
    expect(encoded.length).toBeLessThanOrEqual(Number(schema['maxLength']));
    expect(new RegExp(String(schema['pattern']), 'u').test(encoded)).toBe(true);
  });

  it('counts the TL;DR and heading limits in Unicode code points', () => {
    expect(
      String(
        itemCodes['tldr_too_long'] && asRecord(itemCodes['tldr_too_long'], 't')['description'],
      ),
    ).toContain('Unicode code points');
    expect(String(asRecord(itemCodes['heading_too_long'], 'h')['description'])).toContain(
      'Unicode code points',
    );
    expect(String(schemaOf('DocumentInput')['description'])).toContain('Unicode code points');
    expect(apiSpec).toContain('at most 4000 characters counted in Unicode code points');
    expect(apiSpec).toContain('1 to 200 characters counted in Unicode code points');
  });

  it('explains when a void confirmation is possible although a stale revision answers 412 first', () => {
    expect(String(asRecord(itemCodes['confirmation_invalid'], 'c')['description'])).toContain(
      'does not change its revision',
    );
    expect(apiSpec).toContain(
      'a changed revision is `412` before the token is examined, so a `void` is rare',
    );
  });
});

describe('the confirmation fingerprint and the purge result invariants (review L2, L3)', () => {
  it('states that headers, including X-Delete-Reason, are outside the fingerprint', () => {
    expect(apiSpec).toContain('headers are not part of the fingerprint');
    expect(apiSpec).toContain('`X-Delete-Reason` is recorded with the trash entry');
    expect(
      String(asRecord(componentParameters['ConfirmationTokenHeader'], 'h')['description']),
    ).toContain('`X-Delete-Reason` are excluded');
  });

  it('enforces in the schema that the purge instants are null exactly when no media was withdrawn', () => {
    const validators = createOpenApiValidators(doc);
    const result = validators.compile({ $ref: '#/components/schemas/PurgeResult' });
    const withMedia = exampleValue('PurgeResultExample');
    expect(result(withMedia)).toBe(true);

    const noMedia = clone(withMedia);
    asRecord(noMedia['counts'], 'counts')['media_withdrawn'] = 0;
    noMedia['media_withdrawn_at'] = null;
    noMedia['earliest_unlink_at'] = null;
    expect(result(noMedia)).toBe(true);

    const nullDespiteMedia = clone(withMedia);
    nullDespiteMedia['media_withdrawn_at'] = null;
    expect(result(nullDespiteMedia)).toBe(false);
    const earliestNullDespiteMedia = clone(withMedia);
    earliestNullDespiteMedia['earliest_unlink_at'] = null;
    expect(result(earliestNullDespiteMedia)).toBe(false);

    const instantDespiteNoMedia = clone(noMedia);
    instantDespiteNoMedia['media_withdrawn_at'] = withMedia['purged_at'];
    expect(result(instantDespiteNoMedia)).toBe(false);
    const earliestDespiteNoMedia = clone(noMedia);
    earliestDespiteNoMedia['earliest_unlink_at'] = withMedia['earliest_unlink_at'];
    expect(result(earliestDespiteNoMedia)).toBe(false);
  });

  it('keeps the equalities the schema cannot express true in the example', () => {
    const example = exampleValue('PurgeResultExample');
    expect(example['media_withdrawn_at']).toBe(example['purged_at']);
    const withdrawn = Date.parse(String(example['media_withdrawn_at']));
    const graceMs = Number(example['gc_grace_seconds']) * 1000;
    expect(Date.parse(String(example['earliest_unlink_at']))).toBe(withdrawn + graceMs);
    expect(String(schemaOf('PurgeResult')['description'])).toContain('exactly when');
  });
});

function collectPropertyNames(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap((entry: unknown) => collectPropertyNames(entry));
  if (!isRecord(schema)) return [];
  const names: string[] = [];
  for (const [key, child] of Object.entries(schema)) {
    if (key === 'properties' && isRecord(child)) names.push(...Object.keys(child));
    names.push(...collectPropertyNames(child));
  }
  return names;
}

/** The located-error codes of the Markdown dialect (they are also item codes of body validation). */
function parserCodes(): string[] {
  const schema = asRecord(
    readJson(join(specRoot, 'schemas', 'content', 'validation-error.schema.json')),
    'validation-error.schema.json',
  );
  const codes = asRecord(asRecord(schema['$defs'], '$defs')['code'], 'code')['enum'];
  return Array.isArray(codes) ? codes.map(String) : [];
}
