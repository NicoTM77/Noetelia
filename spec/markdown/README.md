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

`<name>.md` is the input (UTF-8, `LF`, no BOM). A parser MUST return the same expected result for the
`CRLF` form and the lone-`CR` form of every input (§2.2 of `noetelia-markdown-1.md`: normalization precedes
parsing; locations count the normalized source); the contract tests derive both forms from the stored
`LF` input, so no fixture file contains `CR`. `<name>.expected.json` validates against
`content/v1/fixture-case.schema.json`:

* `profile`, `dialect_version`, optional `context` (layer-2 snapshot, `validation-context.schema.json`);
* `result` — `{"ok": true, "ast": …}` for fixtures in `valid/`, `{"ok": false, "errors": […], "errors_truncated": false}`
  for fixtures in `invalid/` (`errors-truncated` is the one fixture with `errors_truncated: true`: 100
  errors listed, more found, `noetelia-markdown-1.md` §7.2).

A parser conforms if it returns, for every fixture, a **deep-equal** result: for errors the list of
`code`, `rule`, `location` and `details` in the stated order (`message` and `hint` are informative and are
not compared). Layer 2 runs only for fixtures that carry a `context`. Coverage and source-pin vectors name
valid fixtures by id and are evaluated on their expected ASTs.

Fixtures that pin the rules where two conforming readings could otherwise differ:
`invalid/directive-precedence` (the check order of one directive with several defects, §7.2),
`invalid/unterminated-fence-in-container` and `valid/directive-syntax-in-code` (literal content wins, §3.8),
`valid/thematic-break` and `invalid/heading-not-allowed` (setext underline versus thematic break, §3.3),
`valid/links-normalization`, `invalid/invalid-url` and `invalid/url-scheme-not-allowed` (scheme case,
allowed URL characters, bracketed destinations, autolinks, §4.5/§4.8), `invalid/invalid-locator` (order
inside a locator, `provenance-1.md` §2.3), `valid/table-citations` (anchors inside table cells).
Decision D-081 is pinned by `valid/empty-constructs` (omitted empty constructs, `noetelia-markdown-1.md`
§6.1), `invalid/citation-after-omitted-sibling` (`provenance-1.md` §3.3), `valid/inline-nesting-limit` and
`invalid/limit-inline-nesting-depth` (16 valid inline levels, the 17th rejected, §4.9) and
`valid/empty-math` (`$$` around nothing, §3.5).

The expected values are **hand-maintained references** (`docs/TESTING_STRATEGY.md` §2, D-059): they are never
produced by running an implementation and accepting its output. Changing one requires reviewing the owning
rule and recording the change in `../CHANGELOG.md`; after the v0.5.0 freeze a change that alters an existing
result is a breaking change (new dialect major).

## What is checked, and where

`packages/contract-tests/src/markdown-contract.test.ts` (run `pnpm --filter @noetelia/contract-tests test`):

* every schema compiles under strict Ajv (JSON Schema 2020-12); every fixture and vector validates against
  its schema;
* the valid fixtures contain every AST node type, every enumerated value and every optional shape; the
  invalid fixtures contain every error class (`code` ↔ `rule` pairing is enforced by the schema);
* every expected AST satisfies the rules JSON Schema cannot express (id uniqueness, anchors, citation
  targets, table shape, text-node merging, label content); the checker is mutation-tested;
* every expected error location agrees with the input (line/column ↔ code-point offset), spans have the
  documented shape, errors are sorted, layer-2 errors need a context and never mix with layer-1 errors;
* the `details` of every error are closed and checked per code by `validation-error.schema.json`
  (required keys, enumerations, value domains; codes without details forbid them); the AST schema enforces
  the character rules (no `Cc` except `TAB`/`LF`), the single-line fields and the stored lower-case URL
  scheme; negative tests prove that both reject what they should;
* the `CRLF` and `CR` forms of every fixture input normalize to the stored input (§2.2);
* the reference evaluators in `markdown-reference.ts` reproduce every coverage, source-pin and name vector;
* the prose lists every error class with its rule identifier and every AST node type.

The parser itself (card 9, `packages/content`) must pass the same fixtures. The reference evaluators are
test code in `packages/contract-tests` (the test-only workspace of `docs/ARCHITECTURE.md` §3); the
fixtures and vectors stay under `spec/markdown/` because the dialect specification owns them
(D-059 layout extension, `../README.md`).
