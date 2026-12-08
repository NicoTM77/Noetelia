# Changelog — Noetelia contract artifacts (`spec/`)

Contract changes are recorded here (D-059). The layout is created; no contracts have been published yet.

## Unreleased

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
