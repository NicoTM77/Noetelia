# Noetelia contract artifacts

This directory will hold the machine-readable contracts that independent clients (in particular
the separate native mobile companion) implement against: OpenAPI documents, JSON Schemas for
content, exercises, learning events and session configurations, and language-independent test
vectors. Layout (D-059): `openapi/`, `schemas/{content,exercises,events,sync}/`, `markdown/`,
`vectors/{fsrs,grading,scheduling,sync}/`, `mcp/`, `CHANGELOG.md`. OpenAPI and JSON Schemas are
planned to be generated from TypeBox definitions, committed and drift-checked in CI; fixtures
and vectors are hand-maintained reference artifacts. No generated contracts or conformance
runs are delivered by this planning-only Markdown pass. Specifications in prose live in
[`../docs/`](../docs/README.md).

**REST conventions (BR-19, spec card v0.1-5).** The layout above is extended by three REST-convention locations, owned by [`API_SPECIFICATION.md`](../docs/API_SPECIFICATION.md) §§2–11: `schemas/rest/` (JSON Schema 2020-12: common scalars, error body, page envelope, scope matrix, conventions file, vector envelope), `openapi/rest-conventions.json` and `openapi/scope-matrix.json` (hand-maintained constants and the operation/scope matrix), and `vectors/rest/` (conformance vectors: errors, authentication, preconditions, idempotency, pagination, limits, scope decisions). They are validated by `packages/contract-tests` (`pnpm --filter @noetelia/contract-tests test`). Their `$id`s are relative and versioned (`rest/v1/…`) until the URI base is decided. The OpenAPI dialect is OpenAPI 3.1.2 with the JSON Schema 2020-12 dialect.

D-059 defines JSON Schema 2020-12, stable versioned `$id` values (URI base still open),
individual exercise/event type versions, CI breaking-change detection against the last
release, and retention of old majors while API v1 is supported. Contract changes go in the
planned `CHANGELOG.md`. The separate mobile project pins a released spec version and runs the
same vectors; it must not need Noetelia implementation internals. The v0.5.0 milestone freezes
v1 contracts (D-065); exercise schemas cover all eleven types at the first exercise-engine
milestone even though implementations ship in waves (D-028).

Planning owners: [`API_SPECIFICATION.md`](../docs/API_SPECIFICATION.md),
[`MOBILE_INTEGRATION_REQUIREMENTS.md`](../docs/MOBILE_INTEGRATION_REQUIREMENTS.md),
[`OFFLINE_SYNC_PROTOCOL.md`](../docs/OFFLINE_SYNC_PROTOCOL.md),
[`TESTING_STRATEGY.md`](../docs/TESTING_STRATEGY.md).

## Delivered contracts

- **Noetelia Markdown 1.0 and provenance (BR-24)** — [`markdown/`](markdown/README.md) (dialect
  specification, citation/coverage/source-pin rules, tag-alias rules, fixtures, vectors) and
  [`schemas/content/`](schemas/content/) (AST, citation, validation error/context, coverage, source pins,
  fixture and vector schemas). Executed by `packages/contract-tests/src/markdown-contract.test.ts`
  (`pnpm --filter @noetelia/contract-tests test`). Layout note: unlike the REST vectors in `vectors/rest/`,
  the Markdown fixtures and vectors live beside the dialect specification in `markdown/`
  (`markdown/fixtures/`, `markdown/vectors/`), because the specification owns the input → AST fixtures
  (D-059 lists `markdown/` as the fixture location). Pending owner approval of the specification PR.
- **REST wire conventions (BR-19, REST part)** — see the REST conventions paragraph above
  (`schemas/rest/`, `openapi/`, `vectors/rest/`); executed by `packages/contract-tests`.

- **Media storage and purge safeguards (SEC-P5, spec card v0.2-2)** — `openapi/media-policy.json`
  (per-type upload and decoded limits, timings, state machine, audit keys, headers, outcomes),
  `schemas/media/` (policy and vector schemas) and `vectors/media/lifecycle.json` (race and crash
  schedules), owned by [`MEDIA_STORAGE.md`](../docs/MEDIA_STORAGE.md). Executed by
  `packages/contract-tests/src/media-contract.test.ts` against the reference model
  `media-reference.ts`. The owner decided the open points O-1…O-9 on 2026-12-11 (D-085); the
  specification PR still needs the owner's code-owner approval.

- **v0.2.0 knowledge REST contract (spec card v0.2-14, draft)** — `openapi/v1.yaml`, the OpenAPI
  3.1.2 document of the operations of v0.1.0 and v0.2.0, bound to `openapi/scope-matrix.json` and
  checked by `packages/contract-tests` (`openapi-contract.test.ts`: OpenAPI 3.1 meta-schema,
  matrix equality, documented errors and empty states, examples validated against the schemas).
  The gap ledger that answers the UI checklist of card v0.2-3 is `API_SPECIFICATION.md` §14.
  Pending UX sign-off, the independent review and the owner's code-owner approval.

## Licence

Everything in this directory is licensed under the **Apache License 2.0** (see `LICENSE`,
SPDX: `Apache-2.0`), unlike the rest of the repository (AGPL-3.0-or-later). This allows any
client, including proprietary or app-store-distributed applications, to embed these artifacts.
Do not add third-party material here that cannot be distributed under Apache-2.0 (D-007, D-011).
