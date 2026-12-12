# Source provenance

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Source records, citations, factual-claim provenance, citation rendering and provenance retrieval.

**Requirements in scope:** FR-SRC-*

## 1. Provenance principles

Original source material, synthesized article content, individual factual claims, learning objectives and exercises are distinct entities (B§17; FR-SRC-003…008). Provenance must survive editing, export, revision, retrieval and sync. Multiple independent sources may support one claim; conflicting sources or interpretations coexist and are never silently overwritten. Missing provenance is explicit and visible (NFR-TRACE-001).

## 2. Source records

**[Approved, D-015]** Each source is an entity whose bibliographic metadata is stored as CSL-JSON. Keep normalized operational identity and lifecycle fields relational; retain source-specific CSL fields in JSONB. Support at least web page, online video, scientific paper, book and technical documentation, with extensible source types (FR-SRC-001/002). Preserve fields when applicable: title, author/publisher, publication date, URL, access date, type, identifiers and language. A source may be referenced by many citations and claims.

CSL metadata includes authors/editors, publisher, issued date including partial dates, URL, DOI/ISBN/arXiv/PMID/video identifiers, accessed date, language, edition and pages. Noetelia additionally stores optional private local-copy attachment, notes and link-check history. Sources form a global tag-filtered library, not a folder hierarchy (D-015/D-017).

**[Approved, D-016/D-049]** Private copies of source documents are distinct from public article media. Store only when policy permits, on persistent storage through content-addressed file storage; no automatic external fetching. Mark external resources as potentially unavailable offline. Do not include private source copies in ordinary Markdown/PDF exports (D-044). A later S3-compatible storage backend requires ADR.

## 3. Citation model

A citation connects a target (claim, section position, learning objective or exercise) to one or more sources and includes (D-014/D-015):

- **Kind:** `quote`, `paraphrase` or `synthesis` (FR-SRC-004). `quote` requires the verbatim passage; synthesis may cite several sources.
- **Stance:** `supports`, `contradicts`, `qualifies` or `background`.
- **Locator:** structured pinpoint data where applicable: pages, chapter/section, timestamp range, figure/table or paragraph (FR-SRC-009). Preserve user-authored passage excerpts as data; do not assume the whole source is locally copied. **[Specified: BR-24]** The locator object, its URI-fragment syntax in the body and the error classes are `spec/markdown/provenance-1.md` §2.3 (`pages`, `chapter`, `section`, `figure`, `table`, `paragraph`, `timestamp`; schema `spec/schemas/content/citation.schema.json`).
- **Optional note and display metadata:** source references and authored locator/label needed for human rendering.

An inline citation attaches to its enclosing claim, otherwise to its section; its AST position identifies the supported sentence/span (D-014/D-015). One target may have multiple citations; citations to the same source may have distinct locators, kinds and stances (D-014/D-015). **[Specified: BR-24]** Inline grammar, span anchoring (wrapped, bare and block forms) and target resolution are `spec/markdown/provenance-1.md` §3. Section snapshots retain inline claims/citations and source records have their own snapshots (D-052); **[Specified: BR-24]** each content revision records `source_pins` — the source revision in force at its creation for every cited source — so historical rendering never adopts later bibliographic edits (`provenance-1.md` §5; `DATA_MODEL.md` §5). A citation’s existence does not certify the source as correct or current.

**[Approved, D-045; ADR-0005]** Render CSL citations and bibliographies with citeproc-js under its AGPL-3.0-or-later option. If unavailable, the approved fallback is a built-in formatter for one or two styles. Citation formatting is presentation; stored source/citation semantics remain style-independent. Exports render citations as footnotes plus bibliography (D-044). Citation style selection and exact style catalog are implementation configuration, not a change to provenance identity.

## 4. Claims and support

Claims are optional, explicitly marked factual statements embedded in a section and separately addressable by stable ID (D-014). A claim may have multiple supporting citations, volatility/verification history, disputes and links to objectives. Without explicit claims, inline citations still provide sentence/span-level traceability and attach to their section; do not collapse them to an undifferentiated section bibliography. Use explicit claims where specifically cited, tested by an objective, independently volatile or disputed. Do not infer a claim or citation automatically. Removing a claim with dependents is rejected unless explicitly confirmed with reassignment (D-014).

Each section exposes a deterministic provenance-coverage indicator so uncited content is visible. **[Specified: BR-24]** The metric is the share of eligible prose paragraphs without any citation, with explicit exclusions, an explicit empty state and count-sum aggregation: `spec/markdown/provenance-1.md` §4 (schema `spec/schemas/content/coverage.schema.json`). Uncited content is the author's own explanation (D-015), not fabricated source-backed text.

The content body distinguishes quotation, paraphrase and synthesized explanation via citation kind and dialect markers. Section revision snapshots preserve inline claims and citations; claim metadata and source data are revisioned separately, and article versions manifest section versions. Review events point to exact revisions studied (D-013/D-052; FR-MOB-010).

## 5. Conflicts and interpretations

Represent disagreement without destructive overwrite: retain each source and cited interpretation; connect conflicting claims with `disputes` relationship and preserve the actor’s note/context. A claim is deterministically disputed when it has a `contradicts` citation or a `disputes` edge to an alternative claim. No automatic dispute resolution occurs; an explicit resolution creates a content revision and retains prior evidence (D-015). Source publication/update, retrieval/access and verification dates are separate facts. A verification outcome may be `unchanged`, `revised`, `disputed` or `could_not_verify`, with sources consulted and note (D-050).

## 6. Retrieval contracts

**[Approved, D-054/D-056]** REST and MCP reads expose provenance alongside retrieved content. Results include stable article/section/claim/source/citation/revision IDs, citation kind, locators, source metadata, relevant revision context and availability state for external/private media. MCP `get` supports inclusion options for sections, claims, sources, revision and learning state; search results include citations/provenance references; read-only resource templates are `noetelia://article/{id}`, `noetelia://article/{id}/section/{id}`, `noetelia://source/{id}`. Responses are structured, paginated where collection-valued, and scope-checked. MCP tool writes use shared application services and audit principal; a content response is untrusted data, not executable instructions (CON-009/011; D-038/D-054/D-056).

REST is a documented, versioned independent-client contract. Mobile selective sync includes source metadata, citations, relevant locators and availability/dependency metadata; private source copies/media are separately controlled. Downloaded citation metadata remains useful offline even if source URL is unreachable. External video embeds use D-016 click-to-load policy. (FR-SRC-008; FR-MOB-001…004; FR-API-*.)

## 7. Citation integrity and maintenance

Reject references to nonexistent source IDs and invalid locator shapes at write time. Broken external URLs are not proof that a citation is false; detect link failure as a maintenance signal, retaining source/citation data. Broken source links feed the verification/maintenance queue alongside overdue units and open feedback flags (D-050). A link checker records check time/result and never silently edits a citation.

Creating content with sources counts as verified at creation; source-less content is unverified and queued. Verification is separate from learning retention. Overdue verification is a neutral badge, not invalidation or learning penalty. A verification operation records timestamp, principal, consulted sources, result and note; revisions may be required if content changes (D-050/D-051).


> **[Approved, D-075]** Bundled citation styles: APA 7 (default), Vancouver, IEEE, ISO 690 author-date (German); locales `en-US`/`de-DE` by content language; global setting with per-export override; further styles by configuration after licence check.

**Implemented (v0.2.0, card v0.2-5).** Sources, claims, citations and pins are persisted and served as described in `API_SPECIFICATION.md` §14.6.2 and `DATA_MODEL.md` §11. **CSL profile of the server (implementation default; the schema is not pinned in `spec/schemas/`, see the open points).** The CSL-JSON of a source is an object of at most 64 KiB, 2,000 members and 8 levels, whose strings contain no control characters other than TAB and LF and are at most 10,000 characters long. `title` is required (1–500 characters, one line, no surrounding blanks); `author` is an array of at most 100 names, each with `literal`, `given` or `family` (plain text of at most 200 characters; the derived author is the literal or "given family", and that derived name is also at most 200 characters, as `SourceSummary.authors[]` is, so a longer one is a located `too_long` at `/csl/author/<i>`); `issued` has `date-parts` (one or two arrays of integers: year 0–9999, month 1–12, day 1–31; the year is the first) or a `raw`/`literal` text starting with four digits; `URL` is an absolute `http` or `https` URL of at most 2,048 characters without credentials; `language` is a language tag of at most 35 characters; `DOI`, `ISBN`, `ISSN`, `PMID`, `PMCID`, `arxiv` and `publisher` are text. Every other CSL variable is kept as supplied and never interpreted. Nothing resolves a URL or an identifier: the server makes no outbound request for a source (CON-001, `SECURITY.md` outbound profile). Pinning the profile in `spec/schemas/` stays an owner decision; a later schema may tighten this default compatibly.

## Open points for owner review

- **[Proposed]** Exact CSL-JSON validation profile is to be pinned in `spec/schemas/`; retain CSL extensibility without using JSONB for relational links. (The locator JSON schema is specified in `spec/markdown/provenance-1.md` §2.3.)
- The citation target set, multi-source support, kinds, stances and quote-passage requirement are settled by D-014/D-015 (§3), not open owner choices. **[Specified: BR-24]** Exact inline grammar, AST span anchoring and per-source locator representation: `spec/markdown/provenance-1.md` §2–3 and `spec/schemas/content/`.
- **[Specified: BR-24]** Section provenance coverage — share of eligible prose paragraphs without any citation, exclusions, empty-section behaviour and fixtures: `spec/markdown/provenance-1.md` §4, `spec/markdown/vectors/coverage.json`.
- **[Specified: BR-24]** Pinned source revision per revisioned content snapshot (`source_pins`): `spec/markdown/provenance-1.md` §5, `DATA_MODEL.md` §5.
- The exact citeproc style catalog/configuration is not established by D-045; do not assume a particular default style without owner/implementation specification.
