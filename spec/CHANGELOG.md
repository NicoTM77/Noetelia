# Changelog — Noetelia contract artifacts (`spec/`)

Contract changes are recorded here (D-059). The layout is created; no contracts have been published yet.

## Unreleased

- REST scope matrix: new operation `auth.link.redeem` (unauthenticated, throttled): exchanges the
  single-use CLI setup/recovery link for the owner password and a first session (D-036, FR-AUTH-006;
  card v0.1-8). Pending owner approval; not breaking, v1 is not frozen before v0.5.0 (D-068).
- Directory layout per `spec/README.md` (D-059).
- Noetelia Markdown dialect 1.0, normalized AST and provenance (BR-24, D-079; spec card v0.1-6), pending
  owner approval: grammar, directive registry (`claim`, `cite`, `image`, `audio`, `video`, `callout`,
  `details`), normalized AST, located-error catalogue `NMD-E001…E038` and two validation layers
  (`markdown/noetelia-markdown-1.md`); citation data, locator syntax, span anchoring, section provenance
  coverage formula and pinned source revisions (`markdown/provenance-1.md`); tag-name/alias normalization
  and collision rules (`markdown/names-1.md`). Adds `schemas/content/` (8 schemas), `markdown/fixtures/`
  (valid → AST, invalid → errors) and `markdown/vectors/` (coverage, source pins, names). Layout
  extension of D-059: the vectors live beside the fixtures in `markdown/vectors/`. The schemas are
  hand-authored references until the TypeBox generation of D-059 reaches content; the generated schemas
  must reproduce them or amend them with a changelog entry. Not breaking: nothing has been released and
  v1 is not frozen before v0.5.0 (D-068).
- Review round 1 of the Markdown/AST card (still unreleased): total check order for errors inside one
  construct (§7.2: constructs, per-directive order, attribute walk in source order, recovery, 100-error
  cap); URL scheme stored lower-cased, allowed URL characters aligned between prose and AST schema,
  autolinks and link destinations never `raw_html` (§4.5, §4.8); `***`/`___` below paragraph text are
  thematic breaks, only `=`/`-` underlines are setext (§3.3); literal fence/math content wins over
  colon fences (§3.8); locator check order (`provenance-1.md` §2.3); per-code closed `details` in
  `validation-error.schema.json`; character and single-line rules enforced by `ast.schema.json`; new
  fixtures (`directive-precedence`, `errors-truncated`, `unterminated-fence-in-container`,
  `directive-syntax-in-code`, `links-normalization`, `table-citations`) and extended ones; Cf/bidi note in
  `names-1.md`.
- Review round 2 of the Markdown/AST card (still unreleased): the Markdown conformance suite and its
  reference evaluators run in `packages/contract-tests` (`markdown-contract.test.ts`,
  `markdown-reference.ts`), as `docs/ARCHITECTURE.md` §3 states; the fixtures and vectors stay in
  `markdown/` (documented in `README.md`); new fixture `invalid/invalid-character-in-url` and a CRLF/CR
  normalization check for every fixture input (§2.2).
- REST wire conventions (BR-19, REST part; spec card v0.1-5), pending owner approval: error body and
  code registry shared with the MCP categories, `ETag`/`If-Match`, `Idempotency-Key`, cursor
  pagination, request limits, authentication-error behaviour, versioning/deprecation policy,
  OpenAPI 3.1.2 dialect and the v0.1.0–v0.2.0 operation/scope matrix. Adds `schemas/rest/`,
  `openapi/rest-conventions.json`, `openapi/scope-matrix.json` and `vectors/rest/`.
  Includes rule R7 (agent principals are not offered operations that carry the D-051/D-055 write
  safeguards until their REST wire form exists: every delete, content updates, `section.create`,
  `claim.create`, `revision.revert`) and the binary media exception (`media.upload`/`media.read`).
  Not breaking: no contract has been released yet and v1 is not frozen before v0.5.0 (D-068).
