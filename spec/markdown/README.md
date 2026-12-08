# `spec/markdown/` — Noetelia Markdown dialect, fixtures and vectors

> **Status:** **[Specified: BR-24]** (card v0.1-6, D-079); binding when the owner approves the
> specification PR. Licence: Apache-2.0 (D-011).

| File | Content |
|---|---|
| [`noetelia-markdown-1.md`](noetelia-markdown-1.md) | Dialect 1.0: grammar, directive registry, normalized AST, validation layers, located-error catalogue |
| [`provenance-1.md`](provenance-1.md) | Citation data and locators, anchoring, section coverage formula, pinned source revisions |
| [`names-1.md`](names-1.md) | Tag-name and alias normalization and collision rules |
| `fixtures/valid/<name>.md` + `<name>.expected.json` | input → expected normalized AST |
| `fixtures/invalid/<name>.md` + `<name>.expected.json` | input → expected located errors |
| `vectors/coverage.json`, `vectors/source-pins.json`, `vectors/names.json` | reference vectors for the rules of the three documents |

Schemas: [`../schemas/content/`](../schemas/content/) (`ast`, `citation`, `validation-error`,
`validation-context`, `fixture-case`, `coverage`, `source-pins`, `vectors`; JSON Schema 2020-12, relative
`$id` `content/v1/…` until the URI base is decided, D-059).

## Fixture format

`<name>.md` is the input (UTF-8, `LF`, no BOM). `<name>.expected.json` validates against
`content/v1/fixture-case.schema.json`:

* `profile`, `dialect_version`, optional `context` (layer-2 snapshot, `validation-context.schema.json`);
* `result` — `{"ok": true, "ast": …}` for fixtures in `valid/`, `{"ok": false, "errors": […], "errors_truncated": false}`
  for fixtures in `invalid/`.

A parser conforms if it returns, for every fixture, a **deep-equal** result: for errors the list of
`code`, `rule`, `location` and `details` in the stated order (`message` and `hint` are informative and are
not compared). Layer 2 runs only for fixtures that carry a `context`. Coverage and source-pin vectors name
valid fixtures by id and are evaluated on their expected ASTs.

The expected values are **hand-maintained references** (`docs/TESTING_STRATEGY.md` §2, D-059): they are never
produced by running an implementation and accepting its output. Changing one requires reviewing the owning
rule and recording the change in `../CHANGELOG.md`; after the v0.5.0 freeze a change that alters an existing
result is a breaking change (new dialect major).

## What is checked, and where

`packages/content/src/spec-conformance/spec.test.ts` (run `pnpm --filter @noetelia/content test`):

* every schema compiles under strict Ajv (JSON Schema 2020-12); every fixture and vector validates against
  its schema;
* the valid fixtures contain every AST node type, every enumerated value and every optional shape; the
  invalid fixtures contain every error class (`code` ↔ `rule` pairing is enforced by the schema);
* every expected AST satisfies the rules JSON Schema cannot express (id uniqueness, anchors, citation
  targets, table shape, text-node merging, label content); the checker is mutation-tested;
* every expected error location agrees with the input (line/column ↔ code-point offset), spans have the
  documented shape, errors are sorted, layer-2 errors need a context and never mix with layer-1 errors;
* the reference evaluators in `reference.ts` reproduce every coverage, source-pin and name vector;
* the prose lists every error class with its rule identifier and every AST node type.

The parser itself (card 9, `packages/content`) must pass the same fixtures; the reference evaluators
are test code and are excluded from the package build.
