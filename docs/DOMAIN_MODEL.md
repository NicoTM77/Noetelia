# Domain model

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Conceptual entities, aggregate boundaries, invariants, lifecycle and authoritative ownership.

**Requirements in scope:** FR-KB-*, FR-SRC-*, FR-ORG-*, FR-OBJ-*, FR-EX-*, FR-ENG-*, FR-MAINT-*, FR-REV-*

**Blocking questions:** The cited decisions are settled; remaining contract mechanics listed under Open points are not implementation-complete merely because the conceptual model is drafted.

## 1. Contexts and ownership

Noetelia is a modular monolith with framework-independent domain and learning packages (D-040/ADR-0004). The contexts below describe ownership of rules and data, not separate services.

| Context | Authoritative responsibility |
|---|---|
| Identity and access | Explicit single `User`; authenticated principals (interactive web session, device, agent token), scopes, revocation. D-035…D-038. |
| Knowledge | Articles, stable sections, claims, objectives, exercises, folders, tags, relationships, learning paths, media references. D-012…D-019. |
| Provenance | CSL-JSON sources, citations/locators, claim support, conflict and verification evidence. D-014…D-016/D-050. |
| Learning | Immutable learning events, lifecycle/activation, scheduler policy, derived projections and evidence. D-020…D-031. |
| Maintenance and revision | Content change classification, snapshots, verification and feedback queue, trash/restore/merge/purge. D-050…D-053. |
| Synchronization | Commit-ordered change stream, tombstones, idempotent event ingestion, server reconciliation. D-032/D-033. |

## 2. Entity catalogue and relationships

- **User and principal.** One explicit user exists in v1. A principal identifies the actor/client and is attributable in revisions and audit. No registration, user management, roles or collaborative ownership in v1 (D-037). Agent/device permissions are scoped; `admin` is interactive-owner-only (D-038).
- **Article.** First-class synthesized knowledge with title, description, TL;DR and content language. It has a stable UUID, one home folder, optional cross-listings, ordered section tree, citations, claims, attached objectives and relationships (FR-KB-001…008; D-012/D-017).
- **Section.** First-class nested component with stable ID, article, optional parent, order, title, summary and body. Reordering/moving does not change identity; objectives and citations may target sections (D-013; FR-KB-009).
- **Claim.** Optional explicitly marked factual assertion embedded in section content, with stable identity and provenance/volatility/verification links. It can be supported by multiple sources and associated with objectives (D-014; FR-SRC-005/006).
- **Source and citation.** A source is original material with CSL-JSON metadata; a citation connects a claim, section position, objective or exercise to one or more sources, with kind `quote`/`paraphrase`/`synthesis`, stance `supports`/`contradicts`/`qualifies`/`background`, structured locator and optional note. A quote requires its verbatim passage. Inline citations attach to the enclosing claim, otherwise the section; AST position identifies the supported text. Sources are not synthesized articles (D-014/D-015; FR-SRC-001…009).
- **Media.** A separately stored attachment referenced by content, with content-addressed identity and policy/visibility metadata; references do not imply permission to redistribute (D-016).
- **Learning objective.** Fundamental retained-knowledge unit, attached to any number of articles/sections/claims; it has importance, conceptual complexity and optional structured answer model. It has multiple exercise representations but one scheduling state per user for unaided recall. Unlinked objectives require a home folder; linked objectives derive folder membership from linked articles/sections (D-017/D-021/D-029/D-037; FR-OBJ-*).
- **Exercise representation.** Typed, versioned way to assess an objective; authored or deterministically generated virtual representation. Each declares evidence dimension and may have explanation/remediation links. Exercise performance is evidence about the objective, not separate knowledge progress (D-021/D-028/D-029).
- **Folder and tag.** Folder is hierarchical; each article has exactly one home folder and optional cross-listings. Paths have an optional home folder; sources are global and not foldered. Tags are flat, case-insensitively unique, renamable and mergeable. Articles, sections, objectives, sources and paths are taggable; exercises inherit from their objective. Objective tag matching includes tags on linked sections/articles, not folder ancestry. Creating a tag is explicit; unknown names are errors with deterministic similar-tag suggestions (D-017/D-018).
- **Relationship.** Typed edge between articles, sections and objectives, with claims participating only in `disputes`/`supports`. Core types include `prerequisite_of` with essential/helpful strength, `follow_up`, `related`, `specializes`, `part_of`, `example_of`, `contrasts_with`, `references`, `disputes` (claims). `related` and `contrasts_with` are symmetric; other listed types are directed. `follow_up` is a soft recommendation, not an inverse prerequisite. Edges record creator, optional note and citation; custom types are display/filter only and clients may ignore them. Backlinks derived from internal links are a distinct mentions layer, not explicit relationships (D-018).
- **Learning path.** Ordered items (article, section, objective) with curated sequence, prerequisite context and progress/completion criteria; may be curated or derived, and a derived path may be saved as editable curated path (D-031; FR-PATH-*).
- **Learning event and projection.** Events are immutable evidence; scheduler state, mastery estimates, per-dimension evidence, aggregates and reading progress are derived. Each objective has one FSRS-6 state (D-020/D-021).
- **Revision, verification, feedback and tombstone.** Revision is immutable full snapshot for revisioned entity types. Verification is a time-bound record about factual validity, not mastery. Feedback flag records a user-reported issue. Tombstone communicates deletion to offline clients (D-048/D-050…D-053).

## 3. Aggregate boundaries and invariants

Commands pass through shared application services for web, REST and MCP; no interface bypasses invariants (CON-009, NFR-INT-001). Transactions are the consistency boundary for a single aggregate operation and its audit/change events.

1. **Article aggregate:** article and ordered section hierarchy maintain stable identities. Section body references to claims, citations, links and media resolve to valid entities. A write with expected revision mismatch conflicts rather than overwrites; concurrent edits of different sections must not conflict merely because they share an article (D-013; NFR-INT-003; D-054).
2. **Provenance:** citation kind is explicit; locator is attached to citation; one statement may have many citations. Conflicting sources/interpretations coexist and do not silently replace each other. Missing provenance is represented visibly, not fabricated (FR-SRC-003…009; NFR-TRACE-001).
3. **Objective aggregate:** objective owns lifecycle, one scheduler projection, and evidence history; exercise representations have their own versions but all compatible evidence contributes to the same objective. Importance, conceptual complexity, personal difficulty and estimated retention/mastery are distinct (FR-OBJ-004…007; D-021/D-027).
4. **Lifecycle:** per-user objective states are dormant (default), active and suspended; server-terminal retired denotes obsolete content, and deleted is a separate deletion disposition. Active has scheduler phases new/learning/review/relearning. Dormant is unscheduled until activated under rule 5; suspended preserves history and is excluded; retired is excluded from scheduling but remains in statistics; deleted is excluded from statistics but history persists except purge (D-024/D-033/D-037/D-053).
5. **Activation:** completing a linked section activates dormant objectives linked directly or via claims; multi-article objectives use OR (one completed linked section suffices). Objectives without article links require explicit activation. Objectives added after content is completed are not activated automatically by default; offer one-click activation. Explicit activation is allowed at objective, section, article, folder, tag or path scope. Daily new-objective introduction defaults to 20, configurable; ordering by path/article then importance (D-024).
6. **Reading state:** per section `not_started`, `in_progress`, `completed`; opening sets in-progress, completion is explicit. Article state derives from its sections. Reading state is independent of mastery. Resetting reading state does not deactivate objectives. Latest occurrence-time reading update wins on sync (D-024/D-033).
7. **Scheduling and evidence:** FSRS-6 pinned; policy is deterministic, versioned and replayable. Review event references exact content revisions. Server replay is authoritative; duplicate event IDs do not apply twice. Practice-only events do not change schedule. Maximum one scheduling attempt per objective per session except learning/relearning steps (D-020/D-025/D-032).
8. **Mastery language:** estimates are not cognitive claims. Report current recall probability, durability, and per-dimension evidence; show “not assessed” where a dimension lacks representations. Understanding uses application evidence only. Aggregates report coverage and retention separately, not one blended score (D-027).
9. **Prerequisite graph:** reject self-loops and duplicate typed edge; essential prerequisite, `specializes` and `part_of` must remain acyclic. Helpful cycles permitted; traversal condenses strongly connected components deterministically. Satisfied objective is level ≥ Familiar and not at risk; article/section satisfaction requires completed reading and ≥80% active linked objectives Familiar, or reading completion if none. Curated path order may conflict with edges but must be flagged. Missing prerequisite is a placeholder topic; agent fills only on user request (D-031).
10. **Verification:** most-specific explicit volatility overrides parent; linked objectives derive from linked content, displaying most volatile linked value. Overdue is neutral and never invalidates knowledge or penalizes learning. Content with sources is verified at creation; without sources is unverified and queued (D-050).
11. **Material change:** every content write has class editorial/refined/superseded; latter two need reason. Editorial must not alter answer model/correct answer. For active objectives, `refined` makes affected objectives due immediately; `superseded` resets projected state to new while preserving pre-change history. Dormant/suspended states remain unchanged and carry a changed marker until seen. Split/replacement retires original and activates replacements as new if original was active. Affected objectives are transactionally derived and change effects replayable (D-030/D-051).
12. **Delete/merge:** soft delete is reversible and retains relationships; dependent reassignment is explicit. Merge keeps both histories and computes target state from union replay; reversible. Purge permanently removes content, revisions, related events and orphan media, leaving ID-only sync tombstone; admin only (D-053/D-038).
13. **Sync:** content changes have commit-ordered cursors; tombstones are delivered; learning events are idempotent and durably acknowledged. No maximum offline period. Reading/activation registers resolve by latest occurrence time, but server-terminal states such as retired cannot be overridden by client events (D-032/D-033).
14. **Feedback:** append-only feedback flags can be created by clients offline and synced; open flags are visible in maintenance queue and resolution is attributable (D-033; FR-MAINT-010).

## 4. Authoritative data ownership

| Data | Authority |
|---|---|
| Global knowledge content, sources, citations, objectives/exercise definitions, organization and relationships | PostgreSQL-backed application; web/MCP writes in API v1. Mobile read-only for knowledge. D-033/D-037. |
| Learning history | Append-only event log; client-originated events accepted idempotently; server replay/projection authoritative. D-020/D-032. |
| Reading/activation state | Timestamped client events/registers reconciled by latest occurrence time, subject to server-terminal state. D-024/D-033. |
| Verification, revisions, audit | Server records with acting principal; append-only histories where specified. D-048/D-050/D-052. |
| Sync position | Commit-ordered server change log; each device maintains its own cursor/selection. D-032/D-033. |

## 5. Required distinctions

Do not conflate original **sources** with synthesized **articles**, article **sections** with factual **claims**, claims with **learning objectives**, objectives with **exercise representations**, event history with projected mastery, or retention with factual validity. An objective's estimated retention reflects scheduler evidence; verification status reflects whether facts have been checked against sources. Reading completion does not prove mastery, and overdue verification does not imply incorrectness (B§17; FR-LIFE-005; FR-ENG-005; FR-MAINT-006; D-027/D-050).


> **[Approved, D-079]** Directed claim→claim `supports` is a core relationship type (presentational only), distinct from the citation stance `supports`.

## Open points for owner review

- **[Proposed]** The context/aggregate groupings are conceptual boundaries for consistent implementation, not separate deployed services; exact transaction decomposition can be refined during architecture implementation.
- **[Open]** D-018 permits claim `supports` edges but omits `supports` from its enumerated core-type list; confirm its catalogue status in the relationship contract without substituting `followed_by`/`related_to` for the approved `follow_up`/`related` names.
- D-022’s detailed outcome-to-grade mapping is owned by `LEARNING_ENGINE.md`/`EXERCISE_ENGINE.md`; this document intentionally references rather than duplicates its exact table.
