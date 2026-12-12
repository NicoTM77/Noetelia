# Knowledge management

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Article content, sections, media, organization, relationships, graph, learning paths, search and export.

**Requirements in scope:** FR-KB-*, FR-ORG-*, FR-GRAPH-*, FR-PATH-*, FR-SRCH-*, FR-EXP-*

## 1. Canonical content format

**[Approved, D-012; ADR-0001]** Canonical editable article content is Noetelia Markdown: a documented Markdown dialect parsed into a normalized AST. The same shared parser/renderer serves browser and server (D-040). Content is not stored as arbitrary rendered HTML. Dialect syntax supports common Markdown plus structured directives for claims, citations, internal links, and media. **[Specified: BR-24]** The exact grammar, directive registry, normalized AST and located-error catalogue are `spec/markdown/noetelia-markdown-1.md` (dialect version `1.0`); the AST JSON Schema is `spec/schemas/content/ast.schema.json`; fixtures are under `spec/markdown/fixtures/` (D-059, D-079). Headings are not part of a section body (sections are entities, D-013); the whole-article heading↔section mapping belongs to the API/MCP contracts.

Portable export produces CommonMark/GFM; optional lossless export preserves Noetelia directives (D-044). Raw HTML in authored content is disabled; unknown directives/attributes are validation errors. The server validates every write, records the dialect version and serves canonical source plus normalized versioned AST; native reading clients render the AST, not content HTML (D-012; ADR-0001). Browser preview shares the parser, while generated renderer/export HTML must remain safe and embeds controlled (NFR-SEC-005).

## 2. Articles, sections and stable references

An article has stable UUID, title, description, article-level TL;DR, content language, one home folder, optional cross-listings, ordered section tree, revision history and attached knowledge links. Sections are first-class entities with stable UUID, parent/position, title, optional summary, body and own version. A section can contain nested subsections, claims, citations, internal links and media references. Reordering/moving sections, including across articles, does not change IDs; IDs are never derived from titles or position. An article version is the manifest of its current section versions. Model depth is unlimited; UI guidance recommends at most three levels (D-013; FR-KB-001…009).

Support progressive reading: article TL;DR, section summaries and detailed body are distinct fields/rendering levels (FR-KB-007). A section can be targeted by objectives, citations and reading state. Article reading state derives from section states; completion is explicit, opening sets in progress; learning/mastery is independent (D-024).

### Editing

**[Approved, D-019]** Initial web editing is a source editor for Noetelia Markdown with live AST preview using reading-mode renderer; inline server validation; assistive pickers for links, citations/sources, claims, media and directives; section outline with hidden stable IDs. WYSIWYG is not initial release; any later WYSIWYG must be ADR-approved and losslessly round-trip the dialect. Web/MCP writes use optimistic concurrency; MCP requires `expected_revision`, while the REST representation is owned by `API_SPECIFICATION.md`. Stale writes return conflict rather than silently overwrite content (NFR-INT-003; D-054).

Whole-article saves map headings back to hidden existing section IDs and create sections for new headings. MCP offers section-level operations and whole-article replacement with the same mapping. Deleting a section or claim with dependents requires explicit confirmation and reassignment; removal must not silently break objective links, citations, verification or relationships. Concurrent edits of different sections do not conflict (D-013/D-014).

**Implemented (v0.2.0, card v0.2-4).** `POST /articles` (optionally with the first document, whose headings become sections with fresh stable IDs), `POST /articles/{id}/sections`, and the reads `article.list|get`, `section.list|get` (including `include=document`) are live under `/api/v1`. The document grammar (`NDG-E001…E007`), the section-ID mapping and the composer are implemented once in `packages/content` (`parseDocument`, `composeDocument`, `checkSectionIds`) and consumed by the server; the coverage and reference extraction rules of `provenance-1.md` §4 and `noetelia-markdown-1.md` live there too (`coverageOf`, `extractReferences`). Every save validates each text in two layers (syntax and structure first, with no database; then references against live entities: unknown or trashed link targets, unknown media, media kind and external-video host; a live copy of a type no directive embeds, such as a PDF, is `media_kind_mismatch` for every media directive, because it is attachment-only) and stores the canonical source with the normalized AST; nothing is rendered or fetched. `article.update`, `section.update|delete|move`, trash and revision operations arrive with cards v0.2-6 … v0.2-9, and use the same writer (`saveSectionChange` already implements edits and moves with stable IDs and per-revision references). The section tree is capped at six levels and 500 sections per article in this implementation (a refused write is `domain_rule`); the depth cap exists because the document view maps depth to ATX heading levels (1–6) and is a deliberate narrowing of D-013's unlimited model depth that the owner can lift with a change to that mapping.

## 3. Claims, links and media

Claims are optional, explicitly marked factual statements in section bodies with stable IDs. Claim markers connect authored text to separate claim metadata; editing prose does not create claims implicitly. Claim provenance, verification, volatility, and objective links are governed by `SOURCE_PROVENANCE.md` and `KNOWLEDGE_MAINTENANCE.md` (D-014).

**Implemented (v0.2.0, card v0.2-5).** `claim.list|get` and `source.list|get|create` are live under `/api/v1` (the details and what remains with later cards: `API_SPECIFICATION.md` §14.6.2). The claim and citation directives of a section body are parsed once (`extractProvenance` in `packages/content`) and persisted in the revision transaction as derived rows; a section revision stores the source revisions it cites (`source_pins`), so a historical revision keeps citing the bibliographic data of its own time. No source is fetched, resolved or previewed, and nothing is rendered: claim text is plain text and every provenance field is data.

Internal `noetelia:` references support articles, sections, objectives, sources and paths (FR-KB-005). Resolve IDs, never titles; broken references are detectable and reportable. Citation syntax and rendering rules are specified in `SOURCE_PROVENANCE.md`.

**[Approved, D-016/D-049]** Media files are stored on a persistent volume via a storage abstraction, content-addressed by digest; an S3-compatible backend requires a later ADR. Validate type/size, store and serve as non-executable content. A media reference records whether local/offline-available or external. External video embeds use a click-to-load facade and provider allow-list; opening a third-party resource is an explicit user action. Do not fetch or mirror external media automatically. Private source copies are not ordinary article media and are excluded from export (D-044).

The content-sniffed allow-list is PNG, JPEG, WebP, GIF, strictly sanitized non-executable SVG with a generated PNG rendition, MP4 (H.264/AAC), and M4A audio; PDF is private source copy only, downloaded rather than rendered inline. Strip image EXIF/GPS and similar metadata and generate responsive renditions. Non-decorative images require alt text; retain caption, attribution/licence note and source-citation link where source-derived. External video uses privacy-enhanced domains with no third-party request before interaction and an offline placeholder. Local source copies are uploads only, never a built-in downloader; legal permissibility is the user's responsibility (D-016).

## 4. Folders and tags

**[Approved, D-017]** Folders are arbitrarily nested. Every article has exactly one home folder; optional cross-listings provide placement in multiple contexts without duplicating article content or learning progress. The home folder determines breadcrumbs, default navigation and export placement. Folder scope includes descendants and both home/cross-listed items by default, with a home-only option. Cross-listings are marked; aggregates over overlapping scopes count each entity once. Linked objectives derive membership from linked articles/sections; unlinked objectives require their own home folder. Sources are a global tag-filtered library, not foldered; paths have an optional home folder.

**[Approved, D-018]** Tags are flat, case-insensitively unique, renamable and mergeable. Taggable entities are articles, sections, objectives, sources and paths; exercises inherit from their objective rather than carrying independent tags. An objective matches tag X if it or any linked section/article carries X; folder ancestry does not confer tags. Tag creation is explicit; using an unknown tag name returns an error with deterministic similar-tag suggestions. Organization supports aliases (D-054); alias resolution maps to the canonical target. **[Specified: BR-24]** Alias syntax, name/key normalization and collision rules are `spec/markdown/names-1.md` (tags are the only entity with aliases; one shared namespace for tag names and aliases). Tags and folder rename/merge/move are audit-logged, not revision-snapshotted (D-048/D-052).

## 5. Typed relationships and graph

Explicit typed relationships link articles, sections and objectives; claims participate only in `disputes`/`supports`. Core types: `prerequisite_of` (strength `essential` or `helpful`), `follow_up`, `related`, `specializes`, `part_of`, `example_of`, `contrasts_with`, `references`, `disputes` (claims). `related` and `contrasts_with` are symmetric; the others are directed. `follow_up` is a soft recommendation, not the inverse of prerequisite. Each edge records creator, optional note and optional citation, plus prerequisite strength where applicable. User-defined types are display/filter only and carry no algorithmic meaning; clients may ignore them. Internal links produce derived backlinks/mentions displayed as a separate graph layer, not stored as explicit semantic edges (D-018).

Relationship invariants (D-031): unique per ordered source/target/type; no self-loops. `essential` prerequisite, `specializes` and `part_of` must be acyclic; reject write with cycle and suggested alternative relationship. `helpful` prerequisite cycles are allowed; algorithms condense strongly connected components and order deterministically. Cycle tests operate on linked entities, not containment hierarchy.

**[Approved, D-046]** Graph retrieval is bounded. Request includes start node, depth (default 1–2), filters (type, folder/tag, mastery, entity type) and node limit (default 150); expand incrementally. Never load/render entire graph by default. Views include node-centered exploration, prerequisite tree with gaps/unsatisfied prerequisites, learning-path view and optional backlink layer. Web visualization uses Cytoscape.js; provide equivalent structured list/tree view with same filters for accessibility. Graph nodes may show evidence-based mastery/progress; do not imply cognitive certainty (D-027).

## 6. Learning paths

A path is an ordered, revisioned collection of articles, sections and objectives, with prerequisites, progress and completion criteria (FR-PATH-001). Curated paths are authored and maintained through web/MCP. Prerequisite-derived “study first” traversal walks backward from target over essential prerequisites, default depth 3 (configurable), skips satisfied prerequisites, and orders deterministically by topological order then article order, importance and ID. A satisfied objective is mastery level ≥ Familiar and not at risk; a section/article requires completed reading and at least 80% of active objectives Familiar (or completed reading when none). Satisfied-but-at-risk prerequisites are offered as refresh. Missing prerequisites are placeholder topics (title and note, no content), shown as gaps and fillable only on user request. Curated path order can conflict with prerequisite edges but must be flagged (D-031).

## 7. Search and retrieval

**[Approved, D-043]** Use PostgreSQL full-text search; no separate search engine absent a later ADR based on measured latency/ranking need. Index normalized AST plaintext (not Markdown syntax; math source excluded; code unstemmed). Content language is German or English, with article default and optional section override. Index each text using language-specific configuration and `simple`; query both. Search fields: article titles/content, section summaries/body, claims, objectives, exercises, tags, sources and learning paths. Weight title > TL;DR/summaries/objectives > body > exercises/sources/metadata; return highlighted snippets. Support phrases, exclusion and OR syntax. `pg_trgm` provides title/tag typo suggestions and tag similarity.

Filters include folder and descendants/cross-listings, tags with inheritance, reading state, mastery level, importance, volatility, verification, relationship neighbourhood and entity type. One shared application search service powers web, REST and MCP; use cursor pagination. Mobile sync exposes structured content, extracted search text and language; client tokenization rules are documented, while rank differences are acceptable and documented (FR-SRCH-001…005; D-043).

## 8. Export

**[Approved, D-044]** Export selected articles as Markdown, PDF, printable flashcards, worksheets with optional separate answer sheets, and paths as Markdown/PDF. Selection supports articles/topics/folders/tags as appropriate (FR-EXP-*).

Markdown export is portable CommonMark/GFM: citations become footnotes plus bibliography; internal links become relative links when co-exported or title text otherwise; claim markers become plain text; math remains `$…$`. Deliver Markdown bundle as ZIP with media; optional lossless dialect variant preserves directives. PDF renders server-side HTML from shared AST renderer, KaTeX server-side, then headless Chromium/Playwright print CSS. Export job disables JavaScript, blocks network except export-local resources, excludes private source copies, and applies time/memory limits. Runs through background job queue.


> **[Approved, D-075]** Bundled citation styles: APA 7 (default), Vancouver, IEEE, ISO 690 author-date (German); locales `en-US`/`de-DE` by content language; global setting with per-export override; further styles by configuration after licence check.


> **[Approved, D-079]** Directed claim→claim `supports` is a core relationship type (presentational only), distinct from the citation stance `supports`.

## Open points for owner review

- **[Specified: BR-24]** Exact Noetelia Markdown grammar, directive syntax and AST field names: `spec/markdown/noetelia-markdown-1.md` and `spec/schemas/content/` (this document keeps the required semantics).
- The taggable-entity matrix and objective tag matching are settled by D-018 (§4), not open owner choices. **[Specified: BR-24]** Alias syntax, normalization and collision handling: `spec/markdown/names-1.md`, without changing those semantics.
- **[Open]** D-018 allows claim `supports` edges but does not enumerate `supports` in its core-type list; confirm catalogue status in the relationship schema. Do not rename approved core types while resolving this omission.
