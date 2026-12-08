# Source provenance

> **Status:** Draft for baseline review (2026-12-08)

**Owns:** Source records, citations, factual-claim provenance, citation rendering and provenance retrieval.

**Requirements in scope:** FR-SRC-*

## 1. Provenance principles

Original source material, synthesized article content, individual factual claims, learning objectives and exercises are distinct entities (B§17; FR-SRC-003…008). Provenance must survive editing, export, revision, retrieval and sync. Multiple independent sources may support one claim; conflicting sources or interpretations coexist and are never silently overwritten. Missing provenance is explicit and visible (NFR-TRACE-001).

## 2. Source records

**[Approved, D-015]** Each source is an entity whose bibliographic metadata is stored as CSL-JSON. Keep normalized operational identity and lifecycle fields relational; retain source-specific CSL fields in JSONB. Support at least web page, online video, scientific paper, book and technical documentation, with extensible source types (FR-SRC-001/002). Preserve fields when applicable: title, author/publisher, publication date, URL, access date, type, identifiers and language. A source may be referenced by many citations and claims.

**[Approved, D-016/D-049]** Private copies of source documents are distinct from public article media. Store only when policy permits, on persistent storage through content-addressed file storage; no automatic external fetching. Mark external resources as potentially unavailable offline. Do not include private source copies in ordinary Markdown/PDF exports (D-044). A later S3-compatible storage backend requires ADR.

## 3. Citation model

A citation connects a source to a target (section/body span, claim, objective, exercise, or other supported content) and includes:

- **Kind:** direct quotation, paraphrase or synthesis (FR-SRC-004).
- **Locator:** optional structured pinpoint data: page, section, passage, URL fragment, video timestamp or timestamp range. Preserve user-authored passage excerpts as data; do not assume the whole source is locally copied.
- **Display metadata:** source reference and any authored locator/label required for human rendering.

One target may have multiple citations; citations to the same source may have distinct locators and kinds. Citation data and referenced source are included in revision snapshots so prior revisions remain reproducible (D-052). A citation’s existence does not certify the source as correct or current.

**[Approved, D-045; ADR-0005]** Render CSL citations and bibliographies with citeproc-js under its AGPL-3.0-or-later option. If unavailable, the approved fallback is a built-in formatter for one or two styles. Citation formatting is presentation; stored source/citation semantics remain style-independent. Exports render citations as footnotes plus bibliography (D-044). Citation style selection and exact style catalog are implementation configuration, not a change to provenance identity.

## 4. Claims and support

Claims are optional, explicitly marked factual statements embedded in a section and separately addressable by stable ID (D-014). A claim may have multiple supporting citations, volatility/verification history, disputes and links to objectives. Content can also have section-level citations where atomizing every sentence into claims would be unnecessary. Citation granularity follows the assertion: every explicitly marked claim is individually traceable; section-level citations cover broader synthesized passages. Do not infer a claim or citation automatically.

The content body distinguishes quotation, paraphrase and synthesized explanation via citation kind and dialect markers. Claims and citations are preserved in article/section revision snapshots; review events point to exact revisions studied (D-052; FR-MOB-010).

## 5. Conflicts and interpretations

Represent disagreement without destructive overwrite: retain each source and cited interpretation; connect conflicting claims with `disputes` relationship and preserve the actor’s note/context. A revised conclusion creates a new content revision and citations; it does not erase the earlier evidence. Source publication/update, retrieval/access and verification dates are separate facts. A verification outcome may be `unchanged`, `revised`, `disputed` or `could_not_verify`, with sources consulted and note (D-050).

## 6. Retrieval contracts

**[Approved, D-054/D-056]** REST and MCP reads expose provenance alongside retrieved content. Results include stable article/section/claim/source/citation/revision IDs, citation kind, locators, source metadata, relevant revision context and availability state for external/private media. MCP `get` supports inclusion options for sections, claims, sources, revision and learning state; search results include citations/provenance references; read-only resource templates are `noetelia://article/{id}`, `noetelia://article/{id}/section/{id}`, `noetelia://source/{id}`. Responses are structured, paginated where collection-valued, and scope-checked. MCP tool writes use shared application services and audit principal; a content response is untrusted data, not executable instructions (CON-009/011; D-038/D-054/D-056).

REST is a documented, versioned independent-client contract. Mobile selective sync includes source metadata, citations, relevant locators and availability/dependency metadata; private source copies/media are separately controlled. Downloaded citation metadata remains useful offline even if source URL is unreachable. External video embeds use D-016 click-to-load policy. (FR-SRC-008; FR-MOB-001…004; FR-API-*.)

## 7. Citation integrity and maintenance

Reject references to nonexistent source IDs and invalid locator shapes at write time. Broken external URLs are not proof that a citation is false; detect link failure as a maintenance signal, retaining source/citation data. Broken source links feed the verification/maintenance queue alongside overdue units and open feedback flags (D-050). A link checker records check time/result and never silently edits a citation.

Creating content with sources counts as verified at creation; source-less content is unverified and queued. Verification is separate from learning retention. Overdue verification is a neutral badge, not invalidation or learning penalty. A verification operation records timestamp, principal, consulted sources, result and note; revisions may be required if content changes (D-050/D-051).

## Open points for owner review

- **[Proposed]** Exact CSL-JSON validation profile and locator JSON schema are to be pinned in `spec/schemas/`; retain CSL extensibility without using JSONB for relational links.
- **[Proposed]** The supported citation target matrix and exact inline dialect grammar are to be made explicit in the machine-readable content contract; this document specifies minimum target granularity and provenance behavior.
- The exact citeproc style catalog/configuration is not established by D-045; do not assume a particular default style without owner/implementation specification.
