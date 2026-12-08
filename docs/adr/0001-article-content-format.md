# ADR-0001: Article content format — constrained "Noetelia Markdown" with normalized AST

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision log:** D-012
- **Requirements:** FR-KB-003…005, FR-KB-009/010, FR-SRC-004/009, FR-EXP-001, FR-MOB-006, NFR-SEC-005, NFR-EXT-002

## Context

Article content must support formulas, code, tables, media, citations and internal links;
be portable for many years; produce readable revision diffs; be writable reliably by an external
agent via MCP and editable by the owner; and be rendered equivalently by the web app and an
independent offline SwiftUI client. Most content is expected to be authored by Axiom.

## Decision

1. **Canonical stored form:** section bodies are stored as source text in a constrained, versioned
   Markdown dialect ("Noetelia Markdown"):
   - CommonMark + GFM tables + fenced code blocks (language tag) + inline `$…$` and display
     `$$…$$` math (TeX syntax);
   - generic directives (CommonMark directive syntax: `:name[…]{…}`, `::name{…}`, `:::name`) for
     Noetelia semantics, e.g. claims, citations, quotations, media/video, callouts/detail blocks;
   - internal links as standard links with `noetelia:` URIs referencing stable entity IDs;
   - **raw HTML is disabled**; unknown directives or attributes are validation errors.
2. **Validation:** the server parses and validates every write against the dialect version in
   effect; invalid content is rejected with structured, located error messages (line/column,
   rule, hint). Referential integrity of internal links and citations is checked.
3. **Normalized AST:** the server derives a normalized JSON AST with a published JSON Schema
   (under `spec/`), versioned together with the dialect. Clients render the AST; they never parse
   Markdown and never render HTML from content.
4. **Versioning:** each stored body records its dialect version; dialect changes ship with
   migrations of stored source. The exact element/directive catalogue is specified in
   `KNOWLEDGE_MANAGEMENT.md` (content format specification).

## Alternatives considered

| Option | Why not chosen |
|---|---|
| ProseMirror/TipTap JSON as canonical | Schema coupled to one editor library; verbose nested JSON is error-prone for agents; unreadable diffs; Markdown export becomes a conversion. |
| Djot | Cleaner syntax, but small ecosystem and lower agent familiarity. Runner-up. |
| Sanitized HTML | Permanent sanitization risk; weak semantics; poor portability. |
| MDX | Executable content; incompatible with NFR-SEC-005. |
| Unconstrained Markdown | Ambiguous extensions, raw HTML, no stable structure for mobile rendering. |

## Consequences

- Positive: agent-friendly authoring; readable diffs; near-free Markdown export; single parser on
  the server; mobile renders a documented AST without a Markdown dependency; safe by construction
  (no HTML).
- Negative: Noetelia owns a dialect specification and AST schema that must be maintained and
  versioned; a WYSIWYG editor (if ever added) must round-trip this dialect.
- Follow-up: exact directive catalogue/AST schema in `KNOWLEDGE_MANAGEMENT.md` and `spec/`;
  shared TypeScript browser/server parser boundary is approved in D-040 / ADR-0004. Editor UX
  is resolved by D-019/D-041 (source editor, live AST preview, CodeMirror 6); exact parser
  dependencies and grammar remain specification/implementation details, not a reopened format choice.
