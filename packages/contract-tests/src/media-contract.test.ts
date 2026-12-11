// Contract tests of the media storage specification (card v0.2-2): the machine-readable policy
// (spec/openapi/media-policy.json), its consistency with the REST conventions and the owning
// documents, the lifecycle conformance vectors, and an exhaustive exploration of the upload,
// reference, purge, collection and recovery protocol (media-reference.ts) including mutants.

import { join } from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';

import { TRANSITIONS, buildScenario, explore, runSchedule } from './media-reference.ts';
import type { RowState, ScenarioSpec, Timings, Variant } from './media-reference.ts';
import { jsonFiles, readJson, readText, repoRoot, specRoot } from './spec-files.ts';

interface PolicyType {
  type: string;
  kind: string;
  stored_type: string;
  disposition: string;
  max_upload_bytes: number;
  decoded: Record<string, number>;
}

interface Outcome {
  id: string;
  operation: string;
  status: number;
  code?: string;
  retryable: boolean;
  item?: string;
  reason?: string;
  limit?: string;
}

interface Policy {
  upload_byte_ceiling: number;
  types: PolicyType[];
  renditions: { widths: number[] };
  timings: Record<string, number>;
  concurrency: Record<string, number>;
  storage: { free_space_reserve_bytes: number };
  states: string[];
  transitions: { from: string; to: string; by: string; guard: string }[];
  audit: { actions: string[]; metadata_keys: string[]; never_recorded: string[] };
  response_headers: {
    every_media_response: Record<string, string>;
    attachment_types: Record<string, string>;
  };
  outcomes: Outcome[];
}

interface RegistryEntry {
  code: string;
  status: number;
  category: string;
  retryable: boolean;
}

interface Conventions {
  media: { allowed_types: string[]; upload_limits_file: string };
  error_registry: RegistryEntry[];
}

interface LifecycleCase {
  id: string;
  seed?: ScenarioSpec['seed'];
  actors: ScenarioSpec['actors'];
  schedule: string[];
  recover_at_end: boolean;
  expected: {
    results: Record<string, string>;
    rows: { id: number; state: RowState }[];
    files: string[];
    violations: string[];
  };
}

interface LifecycleFile {
  cases: LifecycleCase[];
}

const policy = readJson<Policy>(join(specRoot, 'openapi', 'media-policy.json'));
const conventions = readJson<Conventions>(join(specRoot, 'openapi', 'rest-conventions.json'));
const lifecycle = readJson<LifecycleFile>(join(specRoot, 'vectors', 'media', 'lifecycle.json'));
const mediaDoc = readText(join(repoRoot, 'docs', 'MEDIA_STORAGE.md'));
const apiSpec = readText(join(repoRoot, 'docs', 'API_SPECIFICATION.md'));

const timings: Timings = {
  pendingTtl: policy.timings['pending_ttl_seconds'] ?? 0,
  sweepMargin: policy.timings['sweep_margin_seconds'] ?? 0,
  claimLease: policy.timings['claim_lease_seconds'] ?? 0,
  grace: policy.timings['gc_grace_seconds'] ?? 0,
};

const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
for (const file of jsonFiles(join(specRoot, 'schemas', 'media')))
  ajv.addSchema(readJson<object>(file));
function validator(id: string): (value: unknown) => boolean {
  const validate = ajv.getSchema(id);
  if (validate === undefined) throw new Error(`schema not registered: ${id}`);
  return (value) => validate(value) === true;
}

describe('media policy artifact', () => {
  it('validates against its JSON Schema (2020-12) and rejects mutated copies', () => {
    const valid = validator('media/v1/media-policy.schema.json');
    expect(valid(policy)).toBe(true);
    const mutated = structuredClone(policy) as unknown as Record<string, unknown>;
    delete mutated['timings'];
    expect(valid(mutated)).toBe(false);
    const wrongState = structuredClone(policy);
    wrongState.states = ['pending', 'live'];
    expect(valid(wrongState)).toBe(false);
  });

  it('allows exactly the types of the REST media exception, each with a unique entry', () => {
    const types = policy.types.map((entry) => entry.type);
    expect(new Set(types).size).toBe(types.length);
    expect([...types].sort()).toEqual([...conventions.media.allowed_types].sort());
    expect(conventions.media.upload_limits_file).toBe('spec/openapi/media-policy.json');
  });

  it('keeps every per-type limit within the configurable ceiling and PDFs download-only', () => {
    for (const entry of policy.types) {
      expect(entry.max_upload_bytes, entry.type).toBeLessThanOrEqual(policy.upload_byte_ceiling);
      expect(entry.stored_type, entry.type).toBe(entry.type);
      expect(entry.disposition === 'attachment', entry.type).toBe(entry.kind === 'document');
    }
    const pdf = policy.types.find((entry) => entry.type === 'application/pdf');
    expect(pdf?.disposition).toBe('attachment');
  });

  it('bounds decoded resources of every type that is decoded or parsed', () => {
    for (const entry of policy.types) {
      if (entry.kind === 'raster') {
        expect(entry.decoded['max_pixels'], entry.type).toBeDefined();
        expect(entry.decoded['max_side'], entry.type).toBeDefined();
      }
      if (entry.kind === 'vector') {
        expect(entry.decoded['max_elements'], entry.type).toBeDefined();
        expect(entry.decoded['max_depth'], entry.type).toBeDefined();
      }
      if (entry.kind === 'video' || entry.kind === 'audio') {
        expect(entry.decoded['max_duration_seconds'], entry.type).toBeDefined();
        expect(entry.decoded['max_boxes'], entry.type).toBeDefined();
      }
    }
    const raster = policy.types.filter((entry) => entry.kind === 'raster');
    for (const entry of raster) {
      // A decoded 8-bit RGBA frame must fit comfortably in the 4 GB reference budget (D-066).
      expect((entry.decoded['max_pixels'] ?? 0) * 4, entry.type).toBeLessThanOrEqual(
        256 * 1024 * 1024,
      );
    }
  });

  it('orders the timings so that a live upload can never be swept or expire mid-request', () => {
    const t = policy.timings;
    const get = (key: string): number => t[key] ?? Number.NaN;
    expect(get('upload_request_deadline_seconds')).toBeLessThan(get('pending_ttl_seconds'));
    expect(get('upload_idle_timeout_seconds')).toBeLessThan(get('upload_request_deadline_seconds'));
    expect(get('processing_budget_seconds')).toBeLessThan(get('upload_request_deadline_seconds'));
    expect(get('sweep_margin_seconds')).toBeGreaterThan(0);
    expect(get('gc_grace_seconds')).toBe(7 * 24 * 60 * 60);
    expect(get('gc_grace_min_seconds')).toBeLessThanOrEqual(get('gc_grace_seconds'));
    expect(get('claim_lease_seconds')).toBeGreaterThan(get('processing_budget_seconds'));
    // A replayed upload (Idempotency-Key, 24 h) must never name a copy that was already collected.
    expect(get('gc_grace_min_seconds')).toBeGreaterThanOrEqual(
      (conventions as unknown as { idempotency: { retention_seconds: number } }).idempotency
        .retention_seconds,
    );
  });

  it('has at least one processing slot and in-flight limits that fit the reference hardware', () => {
    expect(policy.concurrency['processing_slots']).toBe(1);
    expect(policy.concurrency['max_in_flight_uploads_per_principal'] ?? 0).toBeLessThanOrEqual(
      policy.concurrency['max_in_flight_uploads_total'] ?? 0,
    );
  });

  it('lists the lifecycle transitions that the reference model implements, and nothing else', () => {
    const fromPolicy = policy.transitions.map((entry) => `${entry.from}>${entry.to}`).sort();
    const fromModel = TRANSITIONS.map(([from, to]) => `${from}>${to}`).sort();
    expect(fromPolicy).toEqual(fromModel);
    for (const entry of policy.transitions) {
      if (entry.from !== 'none') expect(policy.states).toContain(entry.from);
      if (entry.to !== 'deleted') expect(policy.states).toContain(entry.to);
    }
    // Nothing leaves retiring except by deletion: a claimed copy is never revived.
    expect(
      policy.transitions.filter((entry) => entry.from === 'retiring').map((entry) => entry.to),
    ).toEqual(['deleted']);
  });

  it('keeps audit metadata scalar and content-free', () => {
    for (const key of policy.audit.metadata_keys) {
      expect(key).not.toMatch(/hash|path|name|alt|caption|text|url|excerpt|exif/);
    }
    for (const action of policy.audit.actions) expect(mediaDoc, action).toContain(`\`${action}\``);
  });

  it('sends the same protective headers on every media response', () => {
    const headers = policy.response_headers.every_media_response;
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Content-Security-Policy']).toMatch(/^sandbox;/);
    expect(headers['Cache-Control']).toBe('private, no-cache');
    for (const name of Object.keys(headers)) expect(mediaDoc, name).toContain(name);
  });
});

describe('media outcomes agree with the REST error registry', () => {
  const registry = new Map(conventions.error_registry.map((entry) => [entry.code, entry]));

  it('registers every new code with the status, category and retryability of the outcome table', () => {
    for (const outcome of policy.outcomes) {
      if (outcome.code === undefined) continue;
      const entry = registry.get(outcome.code);
      expect(entry, outcome.id).toBeDefined();
      expect(entry?.status, outcome.id).toBe(outcome.status);
      expect(entry?.retryable, outcome.id).toBe(outcome.retryable);
    }
    expect(registry.get('attachment_unavailable')).toMatchObject({
      status: 409,
      category: 'conflict',
      retryable: false,
    });
    expect(registry.get('upload_expired')).toMatchObject({
      status: 409,
      category: 'conflict',
      retryable: true,
    });
    expect(registry.get('upload_timeout')).toMatchObject({
      status: 408,
      category: 'transient',
      retryable: true,
    });
    expect(registry.get('media_file_missing')).toMatchObject({
      status: 500,
      category: 'transient',
      retryable: false,
    });
  });

  it('has unique outcome ids and describes each one in the documents', () => {
    const ids = policy.outcomes.map((outcome) => outcome.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(mediaDoc, id).toContain(`\`${id}\``);
  });

  it('never marks a content problem retryable and every retryable outcome carries a way forward', () => {
    for (const outcome of policy.outcomes) {
      if (outcome.status === 413 || outcome.status === 415 || outcome.code === 'invalid_request')
        expect(outcome.retryable, outcome.id).toBe(false);
    }
    const retryable = policy.outcomes
      .filter((outcome) => outcome.retryable)
      .map((outcome) => outcome.code);
    expect(new Set(retryable)).toEqual(
      new Set(['upload_timeout', 'upload_expired', 'rate_limited', 'unavailable']),
    );
  });

  it('documents the new codes and members in API_SPECIFICATION.md', () => {
    for (const code of [
      'attachment_unavailable',
      'upload_expired',
      'upload_timeout',
      'media_file_missing',
    ])
      expect(apiSpec, code).toContain(`\`${code}\``);
    expect(apiSpec).toContain('MEDIA_STORAGE.md');
  });
});

describe('the documents state the constants of the policy', () => {
  it('names every per-type upload limit and decoded bound', () => {
    for (const entry of policy.types) {
      expect(mediaDoc, entry.type).toContain(`\`${entry.type}\``);
      expect(mediaDoc, `${entry.type} limit`).toContain(String(entry.max_upload_bytes));
      for (const [name, value] of Object.entries(entry.decoded)) {
        expect(mediaDoc, `${entry.type} ${name}`).toContain(name);
        expect(mediaDoc, `${entry.type} ${name}=${String(value)}`).toContain(String(value));
      }
    }
    expect(mediaDoc).toContain(String(policy.upload_byte_ceiling));
    expect(mediaDoc).toContain(String(policy.storage.free_space_reserve_bytes));
  });

  it('names every timing and concurrency constant', () => {
    for (const [name, value] of Object.entries({ ...policy.timings, ...policy.concurrency })) {
      expect(mediaDoc, name).toContain(name);
      expect(mediaDoc, `${name}=${String(value)}`).toContain(String(value));
    }
    for (const width of policy.renditions.widths) expect(mediaDoc).toContain(String(width));
  });

  it('keeps unresolved items explicit: owner decisions are listed, nothing is silently decided', () => {
    expect(mediaDoc).toMatch(/Status:\*\* Draft — owner approval required/);
    expect(mediaDoc).toMatch(/O-1/);
    expect(mediaDoc).toMatch(/O-2/);
  });
});

describe('lifecycle conformance vectors (reference model)', () => {
  it('validate against their schema', () => {
    const valid = validator('media/v1/media-lifecycle-vectors.schema.json');
    expect(valid(readJson(join(specRoot, 'vectors', 'media', 'lifecycle.json')))).toBe(true);
    expect(
      valid({ family: 'media-lifecycle', vector_format: '1', spec_refs: ['x'], cases: [] }),
    ).toBe(false);
  });

  it('have unique ids', () => {
    const ids = lifecycle.cases.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  for (const vector of lifecycle.cases) {
    it(vector.id, () => {
      const outcome = runSchedule(
        buildScenario(
          { ...(vector.seed ? { seed: vector.seed } : {}), actors: vector.actors },
          'spec',
        ),
        vector.schedule,
        'spec',
        timings,
        { recoverAtEnd: vector.recover_at_end },
      );
      expect(outcome.violations).toEqual(vector.expected.violations);
      expect(outcome.results).toEqual(vector.expected.results);
      expect(outcome.rows).toEqual(vector.expected.rows);
      expect(outcome.files).toEqual(vector.expected.files);
    });
  }

  it('refuse a schedule that steps an actor that is finished or crashed', () => {
    const scenario = buildScenario(
      { actors: [{ name: 'p', kind: 'purger', target: 1 }], seed: [{ hash: 'H', references: 1 }] },
      'spec',
    );
    expect(() =>
      runSchedule(scenario, ['p', 'p'], 'spec', timings, { recoverAtEnd: false }),
    ).toThrow(/not enabled/);
  });
});

// ------------------------------------------------------------------------- exhaustive exploration

const aged = 700_000;

interface Exploration {
  name: string;
  spec: ScenarioSpec;
  minimumStates: number;
}

const explorations: Exploration[] = [
  {
    name: 'two same-hash uploads, a recovery pass and the expiry clock, crashes anywhere',
    spec: {
      actors: [
        { name: 'u1', kind: 'uploader', hash: 'H', crashable: true },
        { name: 'u2', kind: 'uploader', hash: 'H', crashable: true },
        { name: 'r', kind: 'recovery', crashable: true },
        { name: 'c', kind: 'clock', jumps_seconds: [1801, 300] },
      ],
    },
    minimumStates: 5000,
  },
  {
    name: 'a re-upload of an old unreferenced copy racing its collection, crashes anywhere',
    spec: {
      seed: [{ hash: 'H', unreferenced_for_seconds: aged }],
      actors: [
        { name: 'gc', kind: 'gc', crashable: true },
        { name: 'u1', kind: 'uploader', hash: 'H', crashable: true },
        { name: 'r', kind: 'recovery' },
      ],
    },
    minimumStates: 300,
  },
  {
    name: 'a content write racing the collection of an old unreferenced copy',
    spec: {
      seed: [{ hash: 'H', unreferenced_for_seconds: aged }],
      actors: [
        { name: 'gc', kind: 'gc', crashable: true },
        { name: 'rf', kind: 'referencer', target: 1 },
        { name: 'u1', kind: 'uploader', hash: 'H' },
      ],
    },
    minimumStates: 150,
  },
  {
    name: 'a purge, a content write that references the copy, a re-upload and collection after the grace period',
    spec: {
      seed: [{ hash: 'H', references: 1 }],
      actors: [
        { name: 'p', kind: 'purger', target: 1 },
        { name: 'rf', kind: 'referencer', target: 1 },
        { name: 'u1', kind: 'uploader', hash: 'H' },
        { name: 'c', kind: 'clock', jumps_seconds: [604_801] },
        { name: 'gc', kind: 'gc', crashable: true },
      ],
    },
    minimumStates: 500,
  },
];

describe('exhaustive exploration of the upload / reference / purge / collection protocol', () => {
  for (const scenario of explorations) {
    it(`holds every safety property in all interleavings: ${scenario.name}`, () => {
      const result = explore(buildScenario(scenario.spec, 'spec'), 'spec', timings);
      expect(result.failure, JSON.stringify(result.failure)).toBeUndefined();
      expect(result.states).toBeGreaterThanOrEqual(scenario.minimumStates);
      expect(result.terminals).toBeGreaterThan(0);
    }, 120_000);
  }

  // Each mutant weakens one rule of the protocol; the exploration must find a schedule that breaks
  // a safety property, which shows that the properties and the scenarios are not vacuous.
  const mutants: { variant: Variant; scenario: number; expected: RegExp }[] = [
    { variant: 'hash-addressed', scenario: 1, expected: /lost its bytes/ },
    { variant: 'publish-ignores-expiry', scenario: 0, expected: /expired upload \d+ published/ },
    {
      variant: 'adopt-unchecked',
      scenario: 1,
      expected: /adopted a (retiring|pending|withdrawn) copy/,
    },
    { variant: 'ref-no-touch', scenario: 2, expected: /marked unreferenced|not a live copy/ },
  ];

  for (const mutant of mutants) {
    it(`finds a violating schedule for the mutant "${mutant.variant}"`, () => {
      const scenario = explorations[mutant.scenario];
      if (scenario === undefined) throw new Error('unknown scenario');
      const result = explore(buildScenario(scenario.spec, mutant.variant), mutant.variant, timings);
      expect(result.failure, 'the mutant must be caught').toBeDefined();
      expect(result.failure?.violations.join('; ')).toMatch(mutant.expected);
      expect(result.failure?.trace.length).toBeGreaterThan(0);
    }, 120_000);
  }
});
