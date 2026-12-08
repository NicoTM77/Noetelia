# Functional requirements

> **Status:** Draft. All requirements below are **[Established]** (derived from the brief) unless
> marked **[Approved]** (decision cited) or **[Proposed]**. Priority: MUST/SHOULD/MAY — a SHOULD is not a licence to defer (see
> `README.md` §2). Acceptance criteria are refined in the owning specification documents;
> resolved choices cite their `D-*` authority; genuinely open details stay explicitly open.
> Release phasing follows D-065 and `IMPLEMENTATION_ROADMAP.md`; priority alone does not set timing.
> **Conventions:** `Src` = brief section. `Spec` = owning design document.

## Areas

`KB` articles & content · `SRC` sources & provenance · `ORG` folders, tags, relationships ·
`GRAPH` knowledge graph · `PATH` learning paths · `OBJ` learning objectives · `EX` exercises ·
`EVAL` answer evaluation · `ENG` learning engine · `LIFE` learning lifecycle · `SES` sessions ·
`REM` remediation · `DASH` dashboard · `MAINT` validity & verification · `REV` revisions ·
`SRCH` search · `EXP` export · `WEB` web application · `API` REST API · `MCP` MCP server ·
`MOB` mobile backend obligations · `AUTH` authentication & authorization

---

## KB — Articles and content (Src B§5.1; Spec `KNOWLEDGE_MANAGEMENT.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-KB-001 | MUST | Articles are first-class entities with title, description and an article-level TL;DR summary. |
| FR-KB-002 | MUST | Articles contain hierarchically nested sections and subsections; each section can carry a section-level summary and detailed explanation. |
| FR-KB-003 | MUST | Content uses constrained, versioned Noetelia Markdown with canonical source and a normalized JSON AST; clients render the AST, raw HTML is disabled (D-012 / ADR-0001). It supports mathematical formulas, code blocks with syntax highlighting, tables, images and diagrams, video links and embedded media, and external references. |
| FR-KB-004 | MUST | Content supports inline source citations (see `SRC`). |
| FR-KB-005 | MUST | Content supports internal links to other knowledge entities (articles, sections, objectives, sources, paths). |
| FR-KB-006 | MUST | Learning objectives and exercises can be attached to articles. |
| FR-KB-007 | MUST | Articles support progressive levels of detail; the reader can switch between condensed summaries (TL;DR, section summaries) and comprehensive explanations. |
| FR-KB-008 | MUST | Learning objectives can be linked to specific article sections so the application can direct the user to the relevant explanation after an unsuccessful review. |
| FR-KB-009 | MUST | Articles and sections have stable identifiers that survive edits, reordering and moves, so links, objective associations, citations, sync references and reading state remain valid. (Derived from "stable references", B§5.1.) |
| FR-KB-010 | MUST | The storage/editing format supports long-term portability, structured content, revision management and faithful rendering by a future native mobile client. Format selected: D-012 / ADR-0001. |

## SRC — Sources and provenance (Src B§5.2; Spec `SOURCE_PROVENANCE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-SRC-001 | MUST | Sources are entities with metadata, where applicable: title, author or publisher, publication date, URL, access date, source type, relevant passages, video timestamps, page or section references, verification history. |
| FR-SRC-002 | MUST | Source types include at least YouTube/online video, scientific paper, website, book and technical documentation; the set is extensible. |
| FR-SRC-003 | MUST | The relationship between synthesized information and its original sources is preserved. |
| FR-SRC-004 | MUST | The model distinguishes direct quotation, paraphrased information and synthesized explanation. |
| FR-SRC-005 | MUST | Individual factual claims are traceable to supporting sources at an appropriately granular level (optional explicit claims plus inline span/section citations: D-014). |
| FR-SRC-006 | MUST | Multiple independent sources can support the same information. |
| FR-SRC-007 | MUST | Conflicting sources and differing interpretations can be represented without silently overwriting existing knowledge. |
| FR-SRC-008 | MUST | Retrieval via MCP (and API) can include the supporting citations and provenance of the retrieved knowledge. |
| FR-SRC-009 | MUST | Citations can carry precise locators: page/section, passage, video timestamp (range). |

## ORG — Folders, tags, relationships (Src B§5.3; Spec `KNOWLEDGE_MANAGEMENT.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-ORG-001 | MUST | Hierarchical, arbitrarily nested folders (disciplines, topics, subtopics). |
| FR-ORG-002 | MUST | Navigation and filtering by folder including all descendants. |
| FR-ORG-003 | MUST | Tags for cross-disciplinary classification; multiple tags per relevant entity (taggable entities and inheritance: D-018). |
| FR-ORG-004 | MUST | Filtering and learning-session selection by tags. |
| FR-ORG-005 | MUST | Explicit typed relationships between articles, sections, learning objectives and other appropriate entities. |
| FR-ORG-006 | MUST | Relationship types include prerequisite, follow-up topic, related concept, references; additional meaningful semantic types can be added. |
| FR-ORG-007 | MUST | The same knowledge is reusable in multiple contexts without duplicating content or learning progress. |

## GRAPH — Knowledge graph (Src B§5.4; Spec `KNOWLEDGE_MANAGEMENT.md`, `UX_REQUIREMENTS.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-GRAPH-001 | MUST | Interactive graph exploration centred on a selected article or concept. |
| FR-GRAPH-002 | MUST | Displays prerequisites and follow-up topics. |
| FR-GRAPH-003 | MUST | Explores related articles and learning objectives. |
| FR-GRAPH-004 | MUST | Filters by relationship type, topic and other relevant criteria. |
| FR-GRAPH-005 | MUST | Visualizes learning progress or estimated mastery on nodes. |
| FR-GRAPH-006 | MUST | Navigates directly to associated content. |
| FR-GRAPH-007 | MUST | Does not default to rendering every entity and relationship; exploration is bounded (e.g. neighbourhood depth, filters) and incrementally expandable. |

## PATH — Learning paths (Src B§5.5; Spec `KNOWLEDGE_MANAGEMENT.md`, `LEARNING_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-PATH-001 | MUST | Curated learning paths containing articles, article sections and learning objectives in a recommended sequence, with prerequisites, progress indicators and completion criteria. |
| FR-PATH-002 | MUST | Paths derived from prerequisite relationships. |
| FR-PATH-003 | MUST | Axiom can create and maintain curated paths through MCP. |
| FR-PATH-004 | MUST | Deterministic identification of relevant prerequisites and suggestion of material to study before an advanced topic. |
| FR-PATH-005 | MUST | Existing mastery is considered when deciding whether prerequisites need revisiting. |
| FR-PATH-006 | MUST | Defined behaviour for prerequisite cycles, missing prerequisites and conflicting relationships (D-031). |

## OBJ — Learning objectives (Src B§6.1–6.2; Spec `LEARNING_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-OBJ-001 | MUST | The learning objective is the fundamental unit of learning: a piece of knowledge, concept, relationship or understanding to retain. |
| FR-OBJ-002 | MUST | One objective can have multiple exercise representations. |
| FR-OBJ-003 | MUST | One objective can be associated with multiple articles and/or sections. |
| FR-OBJ-004 | MUST | Learning progress is primarily associated with the objective; exercise-specific performance is retained where useful. |
| FR-OBJ-005 | MUST | Importance classification: *must remember*, *should remember*, *nice to know* — pedagogical importance, not difficulty. |
| FR-OBJ-006 | MUST | Importance, inherent conceptual complexity, personal difficulty (derived from performance) and estimated retention/mastery are distinct attributes. |
| FR-OBJ-007 | MUST | Importance influences session prioritization and target retention (D-023: defaults 0.93/0.90/0.85 by importance; no per-objective override). |
| FR-OBJ-008 | MUST | Axiom can assign initial importance (and complexity) values; the user can modify them. |

## EX — Exercises and representations (Src B§6.3, §6.5; Spec `EXERCISE_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-EX-001 | MUST | Extensible exercise engine: new exercise types can be added without changing the learning-objective model. |
| FR-EX-010 | MUST | Type: classical flashcard — recall mentally, reveal, self-assess. |
| FR-EX-011 | MUST | Type: single-choice. |
| FR-EX-012 | MUST | Type: multiple-selection. |
| FR-EX-013 | MUST | Type: numerical slider with configurable range and increment. |
| FR-EX-014 | MUST | Type: numerical input (exact or approximate). |
| FR-EX-015 | MUST | Type: ordering. |
| FR-EX-016 | MUST | Type: matching. |
| FR-EX-017 | MUST | Type: image hotspot (identify an area or object in an image). [Approved phasing: wave 3, 1.x immediately after 1.0; D-028/D-065] |
| FR-EX-018 | MUST | Type: categorization. |
| FR-EX-019 | MUST | Type: selection-based fill-in-the-blank (no typing). |
| FR-EX-020 | MUST | Type: interactive scenario — predefined, potentially branching decision exercises. [Approved phasing: wave 3, 1.x immediately after 1.0; D-028/D-065] |
| FR-EX-021 | MUST | Exercise definitions are structured, versioned and documented (machine-readable schema) so web and native mobile clients can implement them equivalently. |
| FR-EX-022 | MUST | An implementation order for the exercise types is defined without dropping any type from the product requirements (D-028/D-065: wave 1 in v0.4.0, wave 2 in v0.6.0; wave 3 after 1.0). Schemas for all eleven types are specified at the first exercise-engine milestone. |
| FR-EX-030 | MUST | Exercises can provide explanations and references to relevant learning material. |
| FR-EX-040 | MUST | The same objective can be tested through different compatible formats, all contributing evidence to the same objective. |
| FR-EX-041 | MUST | Some representations can be generated deterministically from structured exercise data; others are explicitly authored by the user or Axiom. Not every exercise must be convertible into every format (D-029: seeded, versioned virtual representations; text distractors are authored or from `contrasts_with`, never generated). |
| FR-EX-042 | MUST | The learning engine varies compatible representations and accounts for their different educational value when assessing progress. |
| FR-EX-043 | MUST | The user can inspect the available representations for an objective and performance per representation. |

## EVAL — Answer interaction and evaluation (Src B§6.4; Spec `EXERCISE_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-EVAL-001 | MUST | Learning sessions never require free-text answer input; numerical input is the only typed-answer exception. |
| FR-EVAL-002 | MUST | Terminology, definitions and open-ended conceptual questions use self-assessment or another non-typing format. |
| FR-EVAL-003 | MUST | Numerical exercises support exact values, absolute tolerances, relative tolerances, acceptable ranges, configurable units, and slider minimum/maximum/increment. |
| FR-EVAL-004 | MUST | Evaluation is deterministic and specified language-independently so the mobile client can implement it offline with identical results (validated by test vectors). |
| FR-EVAL-005 | MUST | After answering, exercises can show explanations and references to learning material. |

## ENG — Learning engine and spaced repetition (Src B§7.1–7.2; Spec `LEARNING_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-ENG-001 | MUST | Adaptive spaced repetition designed for lifelong retention rather than short-term exam preparation. |
| FR-ENG-002 | MUST | Scheduling uses pinned FSRS-6 with an append-only authoritative review log retained indefinitely except owner purge (D-053/D-067), recomputable projections and Noetelia-owned deterministic policy/test vectors (D-020 / ADR-0002); model upgrades require an ADR plus replay. User-triggered parameter optimization follows D-026 after the initial release (D-065). |
| FR-ENG-003 | MUST | Scheduling considers, where appropriate: review history, intervals, successful/unsuccessful recall, personal difficulty, estimated retention, importance, exercise representation, learning and relearning phases. |
| FR-ENG-004 | MUST | Recognition, recall and understanding are distinguished; recognizing an answer among alternatives is not treated as equivalent to independent recall (D-021/D-022/D-027: one FSRS state per objective, evidence dimensions recognition/recall/application, understanding assessed only from application evidence). |
| FR-ENG-005 | MUST | Mastery and retention are presented as estimates derived from recorded evidence, without claims about actual cognitive ability. |
| FR-ENG-006 | MUST | Algorithms, parameters and versions are specified language-independently with test vectors (see FR-MOB-014/015). |

## LIFE — Learning lifecycle (Src B§7.3; Spec `LEARNING_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-LIFE-001 | MUST | Newly imported articles do not automatically introduce their objectives into scheduled reviews. |
| FR-LIFE-002 | MUST | Sections have reading states `not_started`, `in_progress` and explicitly set `completed`; article reading state is derived from its sections, separate from objective lifecycle/mastery (D-024). |
| FR-LIFE-003 | MUST | Dormant objectives are excluded from automatic reviews; explicit activation may include objectives linked to unread material (D-024). |
| FR-LIFE-004 | MUST | Objectives are activated progressively by explicit section completion or explicit activation at a selected scope (D-024), not simply by opening content. |
| FR-LIFE-005 | MUST | Reading progress and demonstrated mastery are separate concepts. |
| FR-LIFE-006 | MUST | Precise activation rules are defined, including objectives associated with multiple articles (D-024: explicit section completion or activation; one completed linked section suffices; no auto-activation of objectives added later unless the setting enables it). |

## SES — Learning sessions (Src B§7.4; Spec `LEARNING_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-SES-001 | MUST | One unified, configurable session engine. |
| FR-SES-002 | MUST | Scope: entire knowledge base, topics/folders, specific articles, sections, tags, learning paths, other appropriate filters. |
| FR-SES-003 | MUST | Eligibility: due, overdue, new, previously failed, all selected objectives. |
| FR-SES-004 | MUST | Prioritization: spaced-repetition urgency, importance, personal difficulty, weaknesses, randomized selection, other meaningful strategies. |
| FR-SES-005 | MUST | Limits: time budget, number of exercises, unlimited. |
| FR-SES-006 | MUST | Default modes: automatic daily review; smart review for a configurable time budget (e.g. 15 min); all due reviews without limit; practice of a specific article or topic; custom filtered sessions. |
| FR-SES-007 | MUST | The user can create, save and reuse personalized session configurations. |
| FR-SES-008 | MUST | Objectives omitted due to a session limit remain eligible for future reviews. |
| FR-SES-009 | MUST | The effect of unrestricted/out-of-schedule practice on scheduling is defined and agreed (D-025: reviews count by default; practice-only events do not; at most one scheduling-relevant attempt per objective per session except learning/relearning steps). |
| FR-SES-010 | MUST | Session model and generation rules are documented so the mobile client can generate equivalent sessions offline. [Proposed elaboration] Any randomization is specified reproducibly (e.g. seed/version) for cross-client test vectors; D-029 already requires seeded representation generators. Exact session PRNG/policy details remain open in the engine specification (T-006). |

## REM — Remediation (Src B§7.5; Spec `LEARNING_ENGINE.md`, `UX_REQUIREMENTS.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-REM-001 | MUST | After an unsuccessful exercise the user can access the correct answer, an explanation, relevant article sections, original sources and related prerequisite knowledge. |

## DASH — Dashboard and engagement (Src B§8; Spec `UX_REQUIREMENTS.md`, `LEARNING_ENGINE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-DASH-001 | MUST | Dashboard indicators: due and overdue objectives; recommended sessions; estimated review workload; progress across disciplines and topics; estimated mastery; knowledge approaching mastery; knowledge at risk of being forgotten; frequently failed objectives; recognition/recall/understanding indicators; reading progress; unread and unfinished articles; learning-path progress; long-term development; relevant prerequisite gaps. |
| FR-DASH-002 | MUST | Progress visualization at objective, article, topic and discipline level. |
| FR-DASH-003 | MUST | Only light, progress-oriented gamification: progress meters, mastery indicators, completion visualizations, meaningful statistics, visual representation of intellectual development. |
| FR-DASH-004 | MUST | Prohibited: streaks, experience points, achievement hunting, leaderboards, artificial rewards, punitive mechanisms for missed days. |

## MAINT — Knowledge validity and verification (Src B§9.1, §9.3; Spec `KNOWLEDGE_MAINTENANCE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-MAINT-001 | MUST | Configurable volatility classes, at least: stable, slow-changing, evolving, time-sensitive. |
| FR-MAINT-002 | MUST | Volatility determines verification intervals or expiration dates. |
| FR-MAINT-003 | MUST | Volatility is definable at article, section, learning-objective and factual-claim level (most-specific explicit value wins; linked objectives derive verification from their content, D-050). |
| FR-MAINT-004 | MUST | Axiom can assign initial volatility; the user can modify it. |
| FR-MAINT-005 | MUST | Tracks last verification date, next recommended verification date, relevant sources, verification results and knowledge revisions. |
| FR-MAINT-006 | MUST | An overdue verification does not imply the information is incorrect (no automatic invalidation or learning penalty). |
| FR-MAINT-007 | MUST | A verification queue is retrievable via MCP. |
| FR-MAINT-008 | MUST | Verification outcomes (e.g. verified unchanged, revised, disputed) can be recorded via MCP with sources. |
| FR-MAINT-009 | MUST | Noetelia performs no AI-driven verification and executes no agent workflows. |
| FR-MAINT-010 | SHOULD | The user can attach feedback flags ("exercise wrong/unclear", "content possibly outdated", optional note) to content and exercises from any client, including offline mobile; open flags appear in the maintenance queue exposed via MCP. Source: owner decision D-033. |

## REV — Revision management (Src B§9.2, §13; Spec `KNOWLEDGE_MAINTENANCE.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-REV-001 | MUST | Revision history for knowledge content and relevant learning resources (entity set: D-052). |
| FR-REV-002 | MUST | Revisions preserve previous content, previous citations, timestamps, author or client, and the change class; `refined`/`superseded` writes require a reason (D-051/D-052). |
| FR-REV-003 | MUST | A factual change that materially alters what the user should know flags affected objectives for relearning. |
| FR-REV-004 | MUST | Editorial, formatting and typo changes do not invalidate learning progress. |
| FR-REV-005 | MUST | The mechanism for explicitly identifying and processing material changes is defined (D-030/D-051: `editorial`, `refined`, `superseded`; revision/event effects are atomic and reverting voids associated change events). |
| FR-REV-006 | MUST | Previous revisions can be inspected and restored (revision recovery, B§13). |

## SRCH — Search and retrieval (Src B§11; Spec `KNOWLEDGE_MANAGEMENT.md`, `API_SPECIFICATION.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-SRCH-001 | MUST | Conventional full-text search over article titles, article content, section summaries, learning objectives, exercise content, tags and source metadata. |
| FR-SRCH-002 | MUST | Filtering by folders, tags, relationships, learning states and other relevant attributes. |
| FR-SRCH-003 | MUST | Search is available in the web application, the REST API and MCP. |
| FR-SRCH-004 | MUST | No embedding model or AI service is required. |
| FR-SRCH-005 | MUST | The API exposes structured content suitable for the mobile client to implement local search. |

## EXP — Export (Src B§15; Spec `KNOWLEDGE_MANAGEMENT.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-EXP-001 | MUST | Export articles as Markdown. |
| FR-EXP-002 | MUST | Export articles as formatted PDF. |
| FR-EXP-003 | MUST | Export printable flashcards as PDF. |
| FR-EXP-004 | MUST | Export exercise worksheets with optional separate answer sheets. |
| FR-EXP-005 | MUST | Export learning paths as Markdown or PDF. |
| FR-EXP-006 | MUST | Exports can select articles, topics, folders or tag-based collections where appropriate. |

## WEB — Web application (Src B§3.1; Spec `UX_REQUIREMENTS.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-WEB-001 | MUST | The web application is the primary, comprehensive UI covering: knowledge/article management; source and citation management; objective and exercise management; folder, tag and relationship management; learning path creation and exploration; learning sessions; progress visualization and statistics; search and graph exploration; verification and revision history; export; configuration and administration. |
| FR-WEB-002 | MUST | All core functionality is available without external agents. |

## API — REST API (Src B§3.2, §17; Spec `API_SPECIFICATION.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-API-001 | MUST | Documented, versioned REST API suitable for independent external clients. |
| FR-API-002 | MUST | Supports the complete mobile learning experience including offline synchronization and reconciliation of learning progress. |
| FR-API-003 | MUST | Not an undocumented internal interface coupled to the web frontend. |
| FR-API-004 | MUST | Machine-readable OpenAPI specification generated from TypeBox and committed with drift/breaking-change checks (D-059) enabling independent client development and contract testing. |
| FR-API-005 | MUST | Documented error and conflict semantics; compatibility and versioning policy, independent of the application version. |
| FR-API-006 | MUST | Clients do not need knowledge of internal backend implementation details. |

## MCP — MCP server (Src B§3.3, §10; Spec `MCP_SPECIFICATION.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-MCP-001 | MUST | A comprehensive MCP server is a first-class interface. |
| FR-MCP-002 | MUST | Capabilities: search and retrieve knowledge; retrieve complete provenance; create/update articles and sections; create/manage sources and citations; create objectives; create/modify exercise representations; organize folders and tags; establish relationships; create/maintain learning paths; retrieve learning statistics and review history; identify weaknesses from available data; retrieve verification queues; verify and revise knowledge; access revision histories. |
| FR-MCP-003 | MUST | Design addresses tool granularity, structured schemas, resource discovery, search/filtering, pagination, batch operations, idempotency, version-aware (optimistic-concurrency) updates, authentication, authorization, audit logging, safe destructive operations, useful validation errors and appropriate transports. |
| FR-MCP-004 | MUST | MCP operations go through the same application services and integrity rules as other interfaces. |
| FR-MCP-005 | MUST | Every change made via MCP is attributable to the authenticated agent credential (author/client in revisions and audit log). |

## MOB — Backend obligations for the external mobile client (Src B§12; Spec `MOBILE_INTEGRATION_REQUIREMENTS.md`, `OFFLINE_SYNC_PROTOCOL.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-MOB-001 | MUST | Selective synchronization of articles, folders, tags, learning paths, objectives, exercise representations, citations, media/attachments and relevant learning progress; whole-knowledge-base sync where practical. |
| FR-MOB-002 | MUST | Separate media download control and resolution of dependencies between selected content and related entities. |
| FR-MOB-003 | MUST | Content metadata indicates which resources are external and possibly unavailable offline (e.g. YouTube). |
| FR-MOB-004 | MUST | Downloaded content remains usable indefinitely without contacting the server merely to continue studying. |
| FR-MOB-005 | MUST | Normal operation requires the backend only on the private network; no public exposure or VPN is needed for offline study. |
| FR-MOB-006 | MUST | Exposed data and specifications allow the mobile client to implement independently: article rendering, local search and navigation, interactive exercises, answer evaluation, session generation, scheduling, progress recording, statistics, reading-state updates. |
| FR-MOB-007 | MUST | The backend does not assume sessions are generated or evaluated by the server in real time. |
| FR-MOB-008 | MUST | A documented synchronization protocol covers incremental transfer, stable identifiers, content versioning, deletion tracking, unique learning-event identifiers, idempotency, retry, interrupted-sync recovery, conflict resolution, server reconciliation of learning progress, manual and automatic synchronization. |
| FR-MOB-009 | MUST | The protocol provides explicit acknowledgement so the client can retain every offline review until it is confirmed as durably stored. |
| FR-MOB-010 | MUST | Learning events record the content/objective/exercise version actually studied; the backend distinguishes it from newer versions. |
| FR-MOB-011 | MUST | Clients disconnected for extended periods can resynchronize with no maximum offline period; expired/invalid change-log cursors require resync, never loss of retained events (D-032). |
| FR-MOB-012 | MUST | Defined handling of clock differences, duplicate events, out-of-order events and reviews against obsolete or deleted objectives. |
| FR-MOB-013 | MUST | The protocol does not rely on unrestricted mobile background execution. |
| FR-MOB-014 | MUST | Language-independent specifications: scheduling algorithms and parameters, answer evaluation rules, exercise schemas, learning-event schemas, session generation rules, mastery calculations, relearning behaviour, sync semantics, algorithm/schema versions. |
| FR-MOB-015 | MUST | Language-independent test vectors with expected results; Noetelia CI validates the server implementation against them. |
| FR-MOB-016 | MUST | Integration deliverables per B§12.8 (see `MOBILE_INTEGRATION_REQUIREMENTS.md`). |
| FR-MOB-017 | MUST | Knowledge content is read-only on mobile initially; mobile writes follow D-033: append-only reviews/session/relearn/feedback events; reading state and activate/suspend/resume registers; saved session configurations; per-device sync selection. Learning settings, content/exercises, importance/volatility, tags, relationships and paths remain web/MCP-only; server-terminal states cannot be overridden. |

## AUTH — Authentication and authorization (Src B§13; Spec `SECURITY.md`)

| ID | Pri | Requirement |
|---|---|---|
| FR-AUTH-001 | MUST (phase: after initial release, D-036) | OpenID Connect login against an existing identity provider, particularly Authentik. *Owner-approved phasing deviation from B§13: local authentication first, OIDC SSO after the initial release.* |
| FR-AUTH-002 | MUST | Secure authentication of the web application. |
| FR-AUTH-003 | MUST | Authentication suitable for a separate native mobile application, including defined behaviour after extended offline periods (D-034: system-browser Authorization Code + PKCE, Noetelia-issued access tokens and rotating per-device refresh tokens; authentication expiry blocks sync, not offline study). |
| FR-AUTH-004 | MUST | Appropriate authentication for the MCP server (D-035: named scoped Noetelia agent bearer tokens initially; MCP-spec OAuth follows after 1.0 per D-065). |
| FR-AUTH-005 | MUST | Independently revocable client and agent credentials. |
| FR-AUTH-006 | MUST | Local password authentication is the initial login method, with the security baseline in D-036 (≥ 15 characters, blocklist, Argon2id, throttling, secure sessions, CLI recovery and setup links). TOTP/passkeys are not in scope for now. |
| FR-AUTH-007 | MUST | Appropriate permissions: credentials can be limited to the capabilities their client needs (D-038: centralized scope checks; `admin` never grantable to agents/devices). |
| FR-AUTH-008 | MUST | Explicit user with owned principals (sessions, devices, agent tokens); learning data keyed by user, global knowledge content with principal authorship. v1 enforces exactly one user, with no registration, roles or user management (D-037). |
