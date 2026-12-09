# @noetelia/content

Parser for **Noetelia Markdown, dialect 1.0** (`spec/markdown/noetelia-markdown-1.md`,
`spec/markdown/provenance-1.md`; ADR-0001, D-012). It turns a source into the normalized JSON AST
(`spec/schemas/content/ast.schema.json`) or into located validation errors (`NMD-E001…E038`).

The package is framework-independent, has no runtime dependencies, does no I/O and runs unchanged
in the server and in the browser (CON-001: no AI; NFR-EXT-002).

## API

```ts
import { parse } from '@noetelia/content';

const result = parse(source, {
  profile: 'body', // or 'summary' (default 'body')
  dialectVersion: '1.0', // the version the source declares; only 1.x with x <= 0 is supported
  context, // optional ValidationContext: enables layer 2 (reference checks)
  maxSourceLength: 1_048_576, // UTF-16 units; larger sources throw SourceTooLargeError
});

if (result.ok) result.ast; // { type: 'document', dialect_version, profile, children }
else result.errors; // sorted, at most 100; result.errors_truncated tells whether more existed
```

- Output is a pure function of the arguments: same input, same output, no shared state.
- Line endings (LF, CRLF, CR) and a leading BOM are normalized first; error positions are line,
  column and offset in **code points** of the normalized source (§2.2, §7.1).
- Layer 1 (syntax, attributes, structure, provenance) always runs. Layer 2 (`unknown_reference`,
  `media_kind_mismatch`, `video_provider_not_allowed`, `id_conflict`) runs only when layer 1 found
  no error and a `context` was given. The AST never contains layer-2 data.
- `message` and `hint` of an error are informative; `code`, `rule`, `location` and `details` are
  the contract.

## Hostile input (NFR-SEC-005)

The parser never executes or interprets input beyond the grammar, and bounds its work:

| Threat                                 | Behaviour                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| Source larger than `maxSourceLength`   | `SourceTooLargeError` is thrown before any parsing                             |
| Deep nesting (quotes, lists, emphasis) | at most 16 levels (§2.5), then one `limit_exceeded` error; no recursion blow-up |
| Quadratic-time constructs              | link, bracket, emphasis and math scans are indexed, budgeted or amortized (link deactivation is a watermark; the emphasis pass starts at the opener's delimiter): linear in size |
| Many errors                            | the list is cut at 100 and flagged with `errors_truncated`                     |
| HTML, scripts, `javascript:` and `data:` URLs, images, titles | rejected with located errors; entities decode to text only |

Decoded text, code and math are plain strings: consumers must escape them when rendering (§8).

## Notes on the AST

- Constructs that have no content after parsing — `*[](u)*`, a link with an empty label, an empty
  quote or an empty directive container — are omitted from the AST without an error; an empty
  `claim`/`details` label is still `missing_label` (decision D-081 (a),
  `noetelia-markdown-1.md` §6.1).
- Source text of rejected constructs is skipped, not guessed at: errors inside one construct follow
  the total order of §7.2, which the `directive-precedence` fixture pins.
- A block citation supports its immediately preceding _source_ sibling (provenance §3.3). If that
  sibling produced no node (dropped as empty), the citation reports `citation_missing_anchor`; it
  never falls back to an earlier block.
- An autolink inside link text deactivates the enclosing `[` openers (CommonMark's inner-most-link
  rule), so the output never nests links (§4.5, §6).

## Owner-approved parser policies (D-081)

Three rules the dialect specification was silent on were approved by the owner on 2026-12-09 and are
recorded in `docs/DECISION_LOG.md` (D-081), in the specification and in fixtures:

1. **Empty constructs are omitted** — `noetelia-markdown-1.md` §6.1, `provenance-1.md` §3.3;
   fixtures `valid/empty-constructs`, `invalid/citation-after-omitted-sibling`.
2. **Inline nesting is bounded at 16 levels** (`limit_exceeded`, `nesting_depth`; counted per inline
   content, separately from the container depth) — §2.5, §4.9, §7.2, §7.4; fixtures
   `valid/inline-nesting-limit`, `invalid/limit-inline-nesting-depth`.
3. **`$$` around nothing is literal paragraph text** — §3.5; fixture `valid/empty-math`.

## Tests

`pnpm --filter @noetelia/content test` runs, with the real fixtures and schemas of `spec/`:

- `conformance.test.ts` — every fixture (`valid/` and `invalid/`) in LF, CRLF and CR forms with
  deep-equal results, and every result validated against the JSON Schemas (Ajv 2020, strict);
- `parser.test.ts` — behaviour of the CommonMark baseline and the dialect rules beyond the fixtures;
- `hostile.test.ts` — nesting, size, time bounds and HTML/script injection;
- `robustness.test.ts` — seeded property/fuzz tests: random and mutated sources never throw and keep
  the invariants (determinism, line-ending independence, schema-valid output, the §6 rules that
  JSON Schema cannot express — checked by `ast-rules.ts`, a port of the contract-tests checker —
  sorted and correctly located errors).

Ajv is a devDependency used only by the tests.
