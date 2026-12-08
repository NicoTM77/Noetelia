# Open questions and decision agenda

> **Status:** Living document. Owner decisions move to `DECISION_LOG.md`; this file then marks the
> question *Decided → D-nnn*. Recommendations here are **[Proposed]**, never decisions.

## 1. Decision agenda (order of discussion)

Ordered by how many other areas depend on the outcome. One area is discussed at a time.

| Order | Area | Questions | Why this position | State |
|---|---|---|---|---|
| 0 | GitHub environment facts | Q-001…Q-006 | Blocks Git workflow, CI enforcement and project management; mostly owner/admin actions | **Discussing** |
| 1 | Content model and article format | Q-010…Q-017 | Drives editing, rendering (web + mobile), revisions, provenance, search, export, sync, MCP | **Discussing** |
| 2 | Learning model | Q-020…Q-031 | Drives data model, sync events, mobile specs, test vectors, dashboard | Research done (`research/2026-12-08-learning-engine.md`) |
| 3 | Sync, identity and authentication | Q-040…Q-049 | Drives API shape, data model (versions/tombstones), security | Research done (`research/2026-12-08-sync-auth-stack.md`) |
| 4 | Technology stack | Q-050…Q-058 | Depends partly on 1–3 (ecosystem fit) | Research done (`research/2026-12-08-sync-auth-stack.md`, `research/2026-12-08-mcp.md`) |
| 5 | Knowledge maintenance and revisions | Q-060…Q-063 | Depends on 1 and 2 | Pending |
| 6 | MCP design | Q-064…Q-066 | Depends on 1, 3, 4 | Pending |
| 7 | Delivery: Git, CI/CD, versioning, release | Q-070…Q-079 | Depends on 0 and 4 | Pending |
| 8 | Project management integration | Q-080…Q-083 | Depends on 0 and 7 | Pending |
| 9 | Initial-release scope and NFR targets | Q-090…Q-095 | Needs the full picture | Pending |

## 2. Questions

### Area 0 — GitHub environment (observed 2026-12-08; see `PROJECT_MANAGEMENT.md` §2)

- **Q-001 Branch protection is unavailable.** *Decided → D-001:* stay private on the current
  plan; merge only when all checks pass on the exact head; limitations and compensating controls
  documented in `GIT_WORKFLOW.md` §5.
- **Q-002 GitHub Project not accessible to the agent.** *Decided → D-002:* no separate Project
  exists (the brief meant the repository); Kanban authoritative; Issues + Milestones for overview;
  any future Project is a passive view fed by built-in workflows.
- **Q-003 GHCR visibility.** *Decided → D-003:* private image; host pulls with a
  `read:packages`-only classic token (existing GHCR login); CI publishes via `GITHUB_TOKEN`.
- **Q-004 Image architectures and CI minutes.** *Decided → D-004:* `linux/amd64` only;
  architecture-neutral Dockerfile; arm64 later via ADR. CI budget constraint (≈2,000 Linux
  minutes/month) carried into Area 7 as a design input.
- **Q-005 Repository administration.** *Decided → D-005:* App keeps no administration
  permission; owner applies the checklist in `GIT_WORKFLOW.md` §6; default branch → `develop`.
- **Q-006 Licence/visibility intent.** *Partly decided:* repository becomes public (D-006);
  dependency licence policy approved (D-007). **Open: Q-006a project licence.** Revisit D-001,
  D-003, D-004 under the public premise (in progress).

### Area 1 — Content model and article format

- **Q-010** Canonical storage/editing format for article content.
  [Proposed] Section bodies in a constrained, versioned dialect ("Noetelia Markdown"): CommonMark
  + GFM tables + fenced code + `$`/`$$` math + generic directives for Noetelia semantics (claims,
  quotes, citations, video); internal links as standard links with `noetelia:` URIs; raw HTML
  disabled. Server validates on write and serves both canonical source and a normalized JSON AST
  (published JSON Schema); clients render the AST and never parse Markdown or render HTML.
  Rejected: ProseMirror/TipTap JSON as canonical (editor-coupled schema, poor for agent authoring
  and diffs), plain Markdown files (fragile section identity), HTML (sanitization, portability),
  MDX (executable), AsciiDoc/Djot (smaller ecosystems; Djot remains the runner-up).
- **Q-011** Are sections first-class entities with stable IDs (vs. headings inside one document)?
  [Proposed] Yes: article → section tree, each section with UUID, title, summary, body, version;
  revisions per section, article revision = manifest of section versions.
- **Q-012** Claim granularity: are factual claims explicit entities; mandatory or optional?
  [Proposed] Optional, explicitly marked claims with stable IDs, used where a fact is cited
  specifically, tested by an objective, or has its own volatility. Citations attach to the
  enclosing claim, else the enclosing section. Objectives carry their own canonical statement
  and link to the claims/sections they depend on.
- **Q-013** Citation model: representation of quotation vs. paraphrase vs. synthesis; locators.
  [Proposed] Citation = {source, kind: quote|paraphrase|synthesis, stance:
  supports|contradicts|qualifies, structured locator (pages, section, timestamp range, passage)};
  quotes must store the verbatim passage. Conflicts are claims with opposing citations and/or
  alternative claims linked by a `disputes` relationship — never overwrites.
- **Q-014** Media/attachment storage, allowed types and size limits; handling of embedded video;
  offline copies of externally hosted media (legal permissibility is a user responsibility).
  [Proposed] Content-addressed files on a data volume + metadata rows (UUID, hash, MIME, size,
  alt text, attribution/licence note, origin URL); type allow-list; external video via provider
  allow-list with click-to-load; optional user-supplied local copy linked to the source.
- **Q-015** Folder membership cardinality (one folder per article vs. several).
  [Proposed] Exactly one folder per article; multi-context reuse via tags, paths, relationships.
- **Q-016** Which entity types are taggable and which can participate in relationships.
  [Proposed] Taggable: articles, sections, objectives, sources, paths. Relationships: articles,
  sections, objectives; claims only for `disputes`/`supports`-type provenance links.
- **Q-017** Web editing experience (Markdown source + preview vs. WYSIWYG).
  [Proposed] Source editor (CodeMirror 6) with live preview and structured side panels (section
  tree, citation picker, objective links). WYSIWYG not in the initial scope. Depends on how much
  manual authoring the owner expects vs. agent authoring.

### Area 2 — Learning model

- **Q-020** Scheduling algorithm and version (FSRS variant); implementation strategy.
  Research note: FSRS-7 (34 parameters, short/long-term stability, fractional intervals) first
  shipped in fsrs-rs v7.0.0 on 2026-11-10; FSRS-6 (21 parameters) is the widely implemented
  version (ts-fsrs 6.x, Anki). No official cross-port conformance suite was found → Noetelia
  must own its test vectors regardless of the version chosen.
- **Q-021** Memory-state granularity: one state per objective, per mastery dimension, or per
  objective with representation-weighted evidence.
- **Q-022** Mapping of auto-graded results and self-assessment to scheduler grades; use of
  response time; self-assessment scale (2 vs. 4 buttons).
- **Q-023** Importance → target retention (and/or prioritization only).
- **Q-024** Activation rules (reading state → objective activation), multi-article objectives,
  deactivation/suspension.
- **Q-025** Effect of out-of-schedule practice/cram sessions on scheduling.
- **Q-026** Owner interpretation of CON-001 for per-user scheduler parameter optimization.
- **Q-027** What counts as evidence for *understanding*; how mastery is calculated and displayed.
- **Q-028** Exercise type implementation order.
- **Q-029** Deterministic representation generation and distractor authoring rules.
- **Q-030** Relearning semantics after a material change (reset vs. lapse vs. "review needed").
- **Q-031** Prerequisite cycles, missing prerequisites, conflicting relationships.

### Area 3 — Sync, identity, authentication

- **Q-040** Sync architecture: custom cursor-based delta pull + idempotent event push vs. a sync engine.
- **Q-041** Server-side replay of learning events as the authority for scheduling state vs.
  accepting client-computed state.
- **Q-042** Conflict rules for mutable client-writable state (reading states, session configs);
  maximum supported offline period, if any.
- **Q-043** Mobile authentication: OIDC (PKCE) with long-lived refresh tokens vs. a Noetelia-issued
  device credential after OIDC login; offline behaviour.
- **Q-044** Exact set of client-writable data from mobile.
- **Q-045** MCP authentication: scoped per-agent API tokens vs. OAuth per MCP authorization spec.
- **Q-046** Local authentication fallback (e.g. passkey/password+TOTP break-glass) — yes/no.
- **Q-047** Explicit user/principal entity in the data model.
- **Q-048** Authorization model: scopes per credential (e.g. read, learn, author, maintain, admin, destructive).
- **Q-049** Security baseline reference (e.g. OWASP ASVS level).

### Area 4 — Technology stack

- **Q-050** Backend language and framework. **Q-051** Web frontend framework. **Q-052** Database
  (PostgreSQL vs. SQLite). **Q-053** Search technology. **Q-054** PDF/Markdown export tooling.
  **Q-055** Graph visualization library. **Q-056** MCP SDK and transport. **Q-057** Observability
  and logging. **Q-058** Media storage backend.

### Area 5 — Knowledge maintenance and revisions

- **Q-060** Volatility inheritance (article → section → objective/claim) and default intervals.
- **Q-061** How material changes are declared and processed (author-declared change class,
  affected-objective selection, review).
- **Q-062** Which entities are revisioned.
- **Q-063** Deletion semantics (soft delete, tombstones for sync, restore, hard purge).

### Area 6 — MCP

- **Q-064** Tool surface shape (task-oriented vs. CRUD-per-entity) and batch semantics.
- **Q-065** Safe destructive operations (dry-run, confirmation tokens, soft delete only?).
- **Q-066** Exposure of resources vs. tools; transport (Streamable HTTP vs. stdio bridge).

### Area 7 — Delivery

- **Q-070** Authoritative version source (e.g. root `VERSION` file vs. package manifest).
- **Q-071** Release flow (direct `develop` → `main` release PR vs. `release/x.y.z` branch).
- **Q-072** Stale `:dev` prevention mechanism.
- **Q-073** Stable-tag immutability enforcement (pre-publish existence/digest check).
- **Q-074** Manual vs. automated release steps; who creates the Git tag and GitHub Release.
- **Q-075** Initial version number and pre-1.0 policy.
- **Q-076** Location of machine-readable contracts (`spec/` directory layout).
- **Q-077** Back-merge of `main` into `develop` after releases/hotfixes.
- **Q-078** Image signing and provenance attestations.
- **Q-079** Merge strategy per target branch.

### Area 8 — Project management

- **Q-080** Authority split Hermes Kanban ↔ GitHub Issues/Project.
- **Q-081** Creation of a dedicated `noetelia` Hermes Kanban board (none exists yet).
- **Q-082** Review responsibilities. GitHub does not let a PR author approve its own PR; if all
  PRs are opened by the bot, required approvals would require Nico (or a second identity).
- **Q-083** Milestones ↔ releases mapping.

### Area 9 — Scope and targets

- **Q-090** Initial-release (1.0 / MVP) scope.
- **Q-091** Usage assumptions for sizing/performance (content volume, media volume, daily review
  count, device count).
- **Q-092** Accessibility target. **Q-093** UI language(s) and content languages (affects search
  stemming; e.g. German and English). **Q-094** Backup RPO/RTO. **Q-095** Retention of raw
  learning events (recommended: forever).

## 3. Identified tensions and contradictions (`T-*`)

| ID | Tension | Affects | Handling |
|---|---|---|---|
| T-001 | Brief requires enforced checks/branch protection (B§18.2, §19.3); plan/visibility does not allow it. | PRC-CI-003 | Accepted limitation, D-001; compensating controls in `GIT_WORKFLOW.md` §5 |
| T-002 | Brief states GitHub Project access is granted; the GitHub App cannot see it. | PRC-PM-001 | Resolved by D-002 (no Project; "GitHub Project" meant the repository) |
| T-003 | Mobile schedules offline independently, yet the server is authoritative (B§12.6–12.7). Divergence possible when parameters/algorithm versions differ. | FR-MOB-*, FR-ENG-* | Q-041; versioned parameters in events |
| T-004 | Material content changes flag objectives for relearning, while offline reviews may target obsolete versions. | FR-REV-003, FR-MOB-010 | Q-030, Q-041 |
| T-005 | "No AI" vs. FSRS parameter optimization (numerical model fitting). | CON-001 | Q-026 |
| T-006 | Mobile and web must produce equivalent sessions including "randomized selection" — requires specified PRNG for reproducibility. | FR-SES-010 | Learning-engine spec |
| T-007 | Embedded external video (e.g. YouTube) causes third-party requests from the browser, in tension with private/no-telemetry operation. | NFR-DEP-004/005 | [Proposed] click-to-load embeds, privacy-enhanced domains |
| T-008 | Re-running a failed `main` pipeline must not overwrite a published version tag, but must be able to complete a partially failed publication. | PRC-CI-008 | Q-073 |
| T-009 | All agent PRs authored by one bot identity cannot be approved by that identity. | PRC-GIT-004 | Q-082 |
| T-010 | Branching scenarios may evidence several objectives; evidence attribution must be per step, not per scenario. | FR-EX-020, FR-OBJ-004 | Exercise-engine spec |
| T-011 | Agents need broad write access (B§10) while agent data is untrusted (B§13). | FR-MCP-*, NFR-SEC-* | Q-048, Q-065, revision recovery |
