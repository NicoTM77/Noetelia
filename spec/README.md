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
  fixture and vector schemas). Executed by the reference tests in `packages/content/src/spec-conformance/`.
  Pending owner approval of the specification PR.

## Licence

Everything in this directory is licensed under the **Apache License 2.0** (see `LICENSE`,
SPDX: `Apache-2.0`), unlike the rest of the repository (AGPL-3.0-or-later). This allows any
client, including proprietary or app-store-distributed applications, to embed these artifacts.
Do not add third-party material here that cannot be distributed under Apache-2.0 (D-007, D-011).
