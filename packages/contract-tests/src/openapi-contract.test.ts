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

/**
 * Matrix operations the v0.2.0 contract deliberately does not bind to a route. Each one is an open
 * row of the gap ledger (docs/API_SPECIFICATION.md §14, gap G-1) and blocks the merge of the final
 * contract PR until the owner decides.
 */
const UNBOUND_OPEN_GAPS = ['claim.create', 'claim.update', 'claim.delete'];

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
  it('binds every matrix operation exactly once, except the documented open gaps', () => {
    const ids = operations.map((entry) => entry.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const unknown = ids.filter((id) => !matrixByKey.has(id));
    expect(unknown).toEqual([]);
    const unbound = matrix.operations.map((o) => o.key).filter((key) => !ids.includes(key));
    expect(unbound.sort()).toEqual([...UNBOUND_OPEN_GAPS].sort());
  });

  it('keeps every unbound operation listed as an open row of the gap ledger', () => {
    for (const key of UNBOUND_OPEN_GAPS) expect(apiSpec).toContain(`\`${key}\``);
    expect(apiSpec).toMatch(/G-1[^\n]*open/u);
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
