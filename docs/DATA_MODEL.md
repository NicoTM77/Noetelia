# Data model

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** PostgreSQL logical schema, identifiers, constraints, revisions, event storage, projections, sync change log, audit, jobs and migrations.

**Requirements in scope:** NFR-INT-*, NFR-PERF-*, FR-MOB-008…012, FR-REV-*

**Blocking questions:** The approved decisions below are settled; open storage/contract mechanics under Open points must be resolved before the affected implementation is accepted.

## 1. Foundations

**[Approved, D-042; ADR-0004]** PostgreSQL 18 is the database. Use UUIDv7 primary keys for persisted domain entities and events. Kysely/node-postgres is the access layer. Foreign keys, uniqueness, check constraints and transactions enforce integrity wherever practical. This is a logical schema, not a physical migration script.

Global knowledge content is not owned by a user; v1 has exactly one explicit user. Per-user learning records and settings reference that user. Principals (interactive sessions, devices and agent tokens) are distinct authenticated actors; authored revisions and audit records identify the principal (D-037, D-035, D-048). Apply row ownership checks in application services as well as constraints.

Use `timestamptz` for instants, UTC at API boundaries, and explicit local scheduling/day-boundary settings where required by the learning policy. UUIDv7 does not replace transaction ordering or the sync cursor.

## 2. Logical tables

**[Proposed]** The table/column layout and storage mechanics below are logical mappings of the cited approved semantics, not an approved physical schema; implementation may choose consistent SQL naming. Primary identifiers use UUIDv7 (D-042); composite join keys and commit-order sequence fields are not additional domain entity IDs.

| Area | Tables and essential columns |
|---|---|
| Identity | `app_user(id, created_at, …)`; `principal(id, user_id, kind, display_name, revoked_at, …)`; credential/session/device tables keyed to principal. Agent token secrets are hashed; other credential storage follows the security contract. Enforce exactly one user in v1, not merely one active account. D-034…D-038. **Implemented (v0.1.0, migrations `0002_identity`, `0003_audit_log`):** `app_user(id, username, password_hash, password_changed_at, created_at)` with a unique index on a constant expression (at most one row) and a NULL hash until the owner has redeemed the setup link; `principal(id, user_id, kind session|device|agent, display_name, created_at, revoked_at)`; `session(id, principal_id, token_hash, csrf_token, created_at, last_seen_at, expires_at, revoked_at, revoked_reason, source_address, user_agent)` storing only the SHA-256 digest of the cookie value; `login_link(id, user_id, purpose setup|recovery, token_hash, created_at, expires_at, used_at, superseded_at)` storing only a digest; `login_throttle(scope account|source, key_hash, failures, locked_until, last_failure_at)` keyed by digests. |
| Knowledge | `article(id, title, description, tldr, language, home_folder_id, …)`; `section(id, article_id, parent_section_id, position, title, summary, body_markdown, dialect_version, …)`; stable `claim(id, section_id, …)` metadata linked to the claim directive in the canonical section body. Article/section/claim volatility overrides and section language override are explicit fields. Do not introduce a second authoritative claim body or derive section IDs from headings. D-012…D-014/D-043/D-050. |
| Sources | `source(id, csl_json, source_type, private_copy_media_id, notes, …)`; source link-check history; `citation(id, target_type, target_id, ast_position, citation_kind, stance, verbatim_passage, note, …)`; `citation_source(citation_id, source_id, locator_json, …)` supports one or more sources per citation. Quote kind requires the verbatim passage; an inline citation attaches to its enclosing claim, otherwise its section, with the supported span identified in the AST. CSL/variable locator data use JSONB; source links remain relational. **[Specified: BR-24]** The `claim`, `citation` and `citation_source` rows are derived from the body's AST in the revision transaction and share the directive `id`s; `ast_position` is `{pointer, start, end}`; `locator_json` follows `spec/schemas/content/citation.schema.json` (`spec/markdown/provenance-1.md` §1–3). D-014…D-016. |
| Media | `media(id, content_hash, media_type, byte_size, storage_key, visibility, …)` and explicit entity-media links. File bytes live in persistent content-addressed storage, not PostgreSQL; never expose private source copies as export assets. D-016/D-049. |
| Organization | `folder(id, parent_id, title, …)`; mandatory `article.home_folder_id` and separate cross-listing joins; `tag(id, canonical_name, …)` with case-insensitive uniqueness; tag aliases and explicit assignments; objective tag matches derived from linked sections/articles, not folder ancestry. `relationship(id, source_type/id, target_type/id, type_id, strength, creator_principal_id, note, citation_id, …)`; `relationship_type`; `learning_path(id, home_folder_id?, …)` and ordered `learning_path_item(path_id, position, entity_type/id, …)`. Unlinked objectives require a home folder; sources are global and not foldered. D-017/D-018/D-031/D-054. |
| Learning definitions | `learning_objective(id, wording, answer_model_json, importance, complexity, volatility_override, home_folder_id?, …)`; normalized objective-entity links; `exercise(id, objective_id, type, schema_version, definition_json, evidence_dimension, …)` for authored representations. Per-user activation/suspension belongs to learning state, not the global definition. Deterministically generated representations remain virtual; their versioned identity/seed must remain reproducible in events. D-021/D-028/D-029/D-037. |
| Learning state | `learning_event(id, user_id, objective_id, event_type, occurred_at, received_at, client_id, objective_revision_id, exercise_revision_id, section_revision_id, scheduler_version, payload_json, …)`; `objective_projection(user_id, objective_id, …)` includes per-user activation/suspension and memory state; derived statistics. Events are immutable; projections are rebuildable. Server-terminal retirement/deletion overrides client register changes. D-020/D-032/D-033/D-037. |
| Reading and settings | Reading-state event/register per user and section; activation/suspension events; user learning settings and versioned scheduler parameter sets; saved session configurations with per-record version/deletion marker; per-device sync selection. D-024/D-033. |
| Maintenance | `verification_record(unit_type, unit_id, principal_id, checked_at, result, note, …)` with normalized sources consulted; `feedback_flag(id, user_id, target_type/id, flag_type, note, created_at, resolved_at, …)`. D-033/D-050. |
| Revision and deletion | Full snapshot revision tables or a common revision envelope plus typed snapshot payloads; `content_tombstone(entity_type, entity_id, deleted_at, principal_id, reason, purged_at, …)`; merge/replacement relations. D-051…D-053. |
| Sync and audit | Commit-ordered `change_log(sequence, entity_type, entity_id, operation, entity_version, payload/reference, committed_at)`; append-only `audit_log(id, principal_id, action, entity_type/id, occurred_at, revision_id, metadata)`; ID-only tombstones survive purge. D-032/D-048/D-053. |
| Jobs | PostgreSQL-backed durable job queue table(s) with state, attempts, availability, lease and error metadata. Queue implementation is pg-boss (D-076; `TECHNOLOGY_EVALUATION.md` §7), which owns the tables in its own `pgboss` schema and migrates them itself; no Redis. D-042. |

## 3. Keys, constraints and indexes

- Stable entity IDs never change on edits, reordering or moves, including section moves across articles. Stable section UUIDs preserve links; ordering is explicit and mutable. An article version manifests its current section versions (D-013; FR-KB-009).
- Enforce unique event UUIDs, case-insensitively unique tags, unique normalized aliases, unique relationship `(source,target,type)`, unique tag assignment, unique path position, and exactly one mandatory home folder per article. Section parents belong to the same article and form a tree; validate cross-article moves transactionally. Reject relationship self-loops. Enforce required parent and target foreign keys unless deletion/purge semantics require a retained tombstone reference. The concrete integrity mechanism for polymorphic references remains an implementation proposal.
- Enforce enumerations and bounded values (importance, lifecycle, evidence dimension, verification result, citation kind/stance, change class) with check constraints or reference tables. Enforce acyclicity for essential prerequisites, `specializes`, and `part_of` in the shared application transaction; reject with cycle path. Helpful prerequisite cycles are permitted and condensed for traversal (D-031).
- Index foreign keys and common filters. Add B-tree indexes for `(user_id, objective_id, occurred_at)`, event occurrence ordering, revision lookups, folder ancestry, tag/entity joins, path order, verification due dates, unresolved feedback, and change-log cursor. Add unique index on event ID and content hash where appropriate.
- **[Approved, D-043]** PostgreSQL FTS indexes cover article, section, claim, objective, exercise, tag, source and path text. Index normalized AST plaintext (exclude Markdown syntax and math source; code unstemmed), with German/English language configuration plus `simple` vector; queries search both. `pg_trgm` supports title/tag typo suggestions and tag similarity. Search is cursor-paginated through one application service.

## 4. JSONB limits

JSONB is for genuinely variable, versioned structures only: exercise definitions, structured answer models where polymorphic, CSL-JSON, citation locators where locator shapes vary, and event-specific payloads. Each such value carries a schema/type version and is validated against the corresponding `spec/schemas/` contract. Do not put primary relationships, ownership, lifecycle, query-critical fields, revisions, or audit/event identity solely inside JSONB. D-042/D-059.

## 5. Revisions and change classes

**[Approved, D-052]** Full snapshots preserve prior content and citations for articles, sections, objectives, exercises, sources, learning paths, relationships and claim metadata. A revision records entity/version, change class, reason where required, timestamp, principal/client and complete snapshot; diffs are derived for display. Revisions are retained indefinitely except explicit purge. Tags, folder rename/merge/move, settings, credentials and devices are audit-only. Learning history is the event log, not revision snapshots.

Every content write declares `editorial`, `refined` or `superseded`; the latter two require reason. `editorial` is rejected if the objective answer model or exercise correct answer changes; suspicious numerical changes produce warnings. `superseded` requires dry-run then confirmed write. In one transaction write snapshots, affected `content_changed` events and projection effects. Revert creates a restoring revision and voids associated content-change events; projection replay excludes those effects while intervening reviews still count (D-030/D-051). **[Proposed]** Represent voiding with an append-only invalidation record referencing the original event, rather than rewriting the immutable event payload; exact storage is open.

**[Specified: BR-24]** Every section (and objective/exercise) revision snapshot that contains citations also stores `source_pins` (JSONB, `spec/schemas/content/source-pins.schema.json`): for each distinct cited source, the id of the source revision in force when the revision was written, sorted by `source_id`. The current revision renders with current source revisions; historical rendering uses the pins, falling back to the current source revision (flagged) if a pinned revision was purged (`spec/markdown/provenance-1.md` §5).

Review events reference exact objective, exercise and section revisions studied. Thus changed content never rewrites historical evidence (D-032/D-052; FR-MOB-010).

## 6. Learning event store and projections

The append-only event log is authoritative; raw events are retained indefinitely except explicit purge (D-053). Client-submitted events have client-generated UUIDv7 IDs; server-generated `content_changed` events also have stable IDs and attributable origin. Persist user references and applicable objective/session/section/feedback targets, occurred and received times, originating principal/device, event/schema version and validated payload. Review events additionally preserve exact studied revisions, scheduler model/parameter/policy versions, grade/evidence, representation identity, generator version/seed where virtual, response time, guessed/practice-only flags and whether scheduling applies. Target fields are event-type-specific, not mandatory objective/exercise references for every event. Store invalid/rejected sync attempts at the client until corrected; accepted and accepted-not-applied events remain durable and inspectable. D-020/D-029/D-032/D-033/D-051/D-067.

Server replay is authoritative. Rebuild per-objective FSRS-6 state and statistics deterministically from the ordered event history, content-change events, user settings and pinned policy version. Late events order by occurrence time per objective subject to plausibility checks; `received_at` remains audit evidence. Duplicate UUID submissions return duplicate acknowledgement and never apply twice. Practice-only events do not change scheduler state. At most one scheduling-relevant attempt per objective per session, except learning/relearning steps (D-025).

Projections include scheduling state, activation/lifecycle, per-dimension/per-representation evidence, estimated mastery/retention, reading state and aggregate coverage. Projections are disposable and must be reproducible. Learning events for deleted or retired entities remain stored; server may acknowledge them as accepted-not-applied with reason. D-027/D-030/D-033.

## 7. Commit-ordered sync and tombstones

**[Approved, D-032; ADR-0003]** Pull uses a commit-ordered change log and opaque/cursor sequence, not timestamps or UUID ordering. A cursor advances only past durably committed rows. Pull is repeat-safe, paginated, selection-aware, includes tombstones, and offers a full-resync fallback. Push is idempotent and acknowledged only after durable commit; mobile pushes before pulling and then receives server-recomputed projections. No maximum offline period.

Every committed sync-visible change and its change-log row are atomic. A plain database sequence does not establish commit order; the writer must serialize publication or provide equivalent ordering (ADR-0003). Soft deletion records trash metadata and emits tombstone; restore emits a restoring change. Purge removes content, revisions, related learning events and orphaned media, but leaves an ID-only tombstone for sync (D-053). Unbounded offline study does not imply an immortal cursor; retention/compaction and safe resync behavior remain open in `OFFLINE_SYNC_PROTOCOL.md`.

## 8. Deletion and merge persistence

All content soft-deletes into trash with timestamp, principal and reason, retaining relationships for full restore. Dependents require confirmation and explicit reassignment where applicable. Objectives distinguish retired (obsolete; history included in statistics) from deleted (mistake/duplicate; history excluded). Merge preserves both event histories and points duplicate to target; target projection is replay of the union. Unmerge is reversible. Purge is admin-only interactive owner action; never available to agents/devices (D-038/D-053).

## 9. Audit and privacy

Audit is a separate append-only table retained indefinitely, recording principal, operation, entity, timestamp and revision reference (D-048). **Implemented (v0.1.0, `0003_audit_log`):** `audit_log(id, occurred_at, principal_id → principal, action, entity_type, entity_id, revision_id, metadata jsonb object)`; no foreign key on `entity_id`/`revision_id`, so a purge never cascades into the audit; triggers reject UPDATE, DELETE and TRUNCATE; `metadata` holds identifiers, counts and reasons only (D-076; SECURITY.md §7). Operational logs are not an audit substitute and must redact credentials, cookies and content excerpts. Database user scoping and centralized authorization apply to every REST/MCP/web operation (D-037/D-038; CON-009).

## 10. Volumes and performance envelope

Design and load-test at **5,000 articles, 50,000 sections, 30,000 objectives, 100,000 exercises, 20,000 sources, 50 GB media, up to 1,000 reviews/day (~4 million events/10 years), one user, five devices and five agent tokens**. Target hardware is two CPU cores and 4 GB RAM for application plus PostgreSQL; PDF export is on-demand, one job at a time; amd64 and arm64. D-066.

p95 server targets at design volume: article load and answer submission <200 ms; search <300 ms; session start <1 s; typical one-day sync delta <2 s; initial content download without media <60 s on LAN. Media downloads occur separately/on demand (NFR-PERF-001…003; D-066).

## 11. Migration policy

Migrations are forward-only, versioned and committed in Git, applied transactionally at application startup. CI tests both an empty database and upgrade from the previous release schema/data. A PostgreSQL major upgrade has its own documented, tested procedure; do not treat it as an ordinary application migration (D-042; NFR-DEP-006; NFR-UPG-001). Preserve compatible readers for versioned schemas while API v1 is supported; breaking contract changes require major schema/API versioning and changelog updates (D-059).

**Implemented foundation (v0.1.0, `apps/server/src/db/`).** Kysely's `Migrator` runs a static, ordered list of `NNNN_slug` migrations (`migrations/`), each exporting only `up`. At startup all pending migrations run in **one transaction** under a database-wide advisory lock, so concurrent starters are safe and a failing migration rolls the whole run back; the process then exits without opening the HTTP listener. A database whose history contains a migration unknown to the build (newer than the code) is rejected the same way. The baseline `0001_baseline` is infrastructure only: the `pg_trgm` extension and `system_metadata(key, value, created_at)` holding a generated UUIDv7 `instance_id`. Domain and authentication tables arrive with the features that own them. Released migrations are never edited; a new release adds a new file. The “previous release” upgrade test becomes a fixture-based test once a release exists; until then `migrate.integration.test.ts` upgrades a populated schema with a later migration.


> **[Approved, D-076]** Trash auto-emptying is an owner-configured admin policy (default off), executed by a system job with per-run audit; agents cannot change or trigger it. The audit log stores IDs/metadata only, never content; entries survive purges with references marked `purged`; each purge is audited (principal, timestamp, counts, reason). Job-queue library is selected at v0.1.0 against fixed criteria.

## Open points for owner review

- **[Proposed]** The table/column names and division between common revision envelope and typed snapshot tables are logical design proposals; implementation should settle exact names without changing semantics.
- **[Proposed]** Specify constrained polymorphic target links and virtual-representation event references without requiring a stored exercise row; retain the approved targets and multi-source semantics. (Citation-to-source joins with locator data and historical source-revision references are **[Specified: BR-24]**: `spec/markdown/provenance-1.md`.)
- **[Proposed]** Use append-only invalidation records for reverted content-change effects. Define merge/unmerge replay routing and equal-time event ordering with the learning/sync contracts before implementation acceptance; do not alter original event payloads.
- **[Proposed]** Retain tombstones indefinitely unless an owner-approved compaction strategy can prove safety for unbounded offline clients.
- ~~Job-queue library remains undecided~~ — resolved: pg-boss (D-076).
