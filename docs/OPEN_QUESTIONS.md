# Open questions and decision agenda

> **Status:** Living document. Owner decisions move to `DECISION_LOG.md`; this file then marks the
> question *Decided → D-nnn*. Recommendations here are **[Proposed]**, never decisions.

## 1. Decision agenda (order of discussion)

Ordered by how many other areas depend on the outcome. The original owner-decision agenda is
complete through D-067; “Done” means the policy was decided, not that settings were applied,
drafts approved, contracts generated, tests run or implementation authorized. Specification
proposals and unresolved reconciliation gaps are indexed in §4.

| Order | Area | Questions | Why this position | State |
|---|---|---|---|---|
| 0 | GitHub environment facts | Q-001…Q-006 | Blocks Git workflow, CI enforcement and project management; mostly owner/admin actions | **Done** (D-001…D-011) |
| 1 | Content model and article format | Q-010…Q-017 | Drives editing, rendering (web + mobile), revisions, provenance, search, export, sync, MCP | **Done** (D-012…D-019) |
| 2 | Learning model | Q-020…Q-031 | Drives data model, sync events, mobile specs, test vectors, dashboard | **Done** (D-020…D-031) |
| 3 | Sync, identity and authentication | Q-040…Q-049 | Drives API shape, data model (versions/tombstones), security | **Done** (D-032…D-039) |
| 4 | Technology stack | Q-050…Q-058 | Depends partly on 1–3 (ecosystem fit) | **Done** (D-040…D-049) |
| 5 | Knowledge maintenance and revisions | Q-060…Q-063 | Depends on 1 and 2 | **Done** (D-050…D-053) |
| 6 | MCP design | Q-064…Q-066 | Depends on 1, 3, 4 | **Done** (D-054…D-056) |
| 7 | Delivery: Git, CI/CD, versioning, release | Q-070…Q-079 | Depends on 0 and 4 | **Done** (D-057…D-059) |
| 8 | Project management integration | Q-080…Q-084 | Depends on 0 and 7 | **Done** (D-060…D-064) |
| 9 | Initial-release scope and NFR targets | Q-090…Q-095 | Needs the full picture | **Done** (D-065…D-067) |

## 2. Questions

### Area 0 — GitHub environment (observed 2026-12-08; see `PROJECT_MANAGEMENT.md` §2)

- **Q-001 Branch protection.** *Decided → D-001, superseded by D-008:* repository public;
  rulesets on `develop`/`main` (`GIT_WORKFLOW.md` §5).
- **Q-002 GitHub Project not accessible to the agent.** *Decided → D-002:* no separate Project
  exists (the brief meant the repository); Kanban authoritative; Issues + Milestones for overview;
  any future Project is a passive view fed by built-in workflows.
- **Q-003 GHCR visibility.** *Decided → D-003, superseded by D-009:* public image, anonymous
  pulls; CI publishes via `GITHUB_TOKEN`.
- **Q-004 Image architectures.** *Decided → D-004, superseded by D-010:* `linux/amd64` +
  `linux/arm64`, each built and smoke-tested natively; combined manifest published only if both pass.
- **Q-005 Repository administration.** *Decided → D-005:* App keeps no administration
  permission; owner applies the checklist in `GIT_WORKFLOW.md` §6; default branch → `develop`.
- **Q-006 Licence/visibility intent.** *Decided → D-006 (public), D-007 (dependency policy),
  D-011 (AGPL-3.0-or-later; `spec/` Apache-2.0).* D-001/D-003/D-004 revisited → D-008/D-009/D-010.

### Area 1 — Content model and article format

- **Q-010** Canonical storage/editing format. *Decided → D-012 / ADR-0001.*
- **Q-011** Sections as first-class entities. *Decided → D-013.*
- **Q-012** Claim granularity. *Decided → D-014.*
- **Q-013** Citation model. *Decided → D-015.*
- **Q-014** Media/attachments. *Decided → D-016.*
- **Q-015** Folder membership. *Decided → D-017.*
- **Q-016** Tags and relationships. *Decided → D-018.*
- **Q-017** Web editing experience. *Decided → D-019.*
### Area 2 — Learning model

- **Q-020** Scheduling algorithm. *Decided → D-020 / ADR-0002* (event log + FSRS-6 pinned).
- **Q-021** Memory-state granularity. *Decided → D-021.*
- **Q-022** Grade mapping. *Decided → D-022.*
- **Q-023** Importance → retention. *Decided → D-023.*
- **Q-024** Activation rules. *Decided → D-024.*
- **Q-025** Out-of-schedule practice. *Decided → D-025.*
- **Q-026** CON-001 and parameter optimization. *Decided → D-026* (permitted, after initial release).
- **Q-027** Mastery model. *Decided → D-027.*
- **Q-028** Exercise type order. *Decided → D-028.*
- **Q-029** Generated representations and distractors. *Decided → D-029.*
- **Q-030** Relearning after material change. *Decided → D-030.*
- **Q-031** Prerequisite cycles/gaps/conflicts. *Decided → D-031.*
### Area 3 — Sync, identity, authentication

- **Q-040** Sync architecture. *Decided → D-032 / ADR-0003.*
- **Q-041** Scheduling-state authority. *Decided → D-032 (server replay authoritative).*
- **Q-042** Conflict rules / max offline period. *Decided → D-033 (rules), D-032 (no max offline period).*
- **Q-043** Mobile authentication. *Decided → D-034.*
- **Q-044** Client-writable data. *Decided → D-033.*
- **Q-045** MCP authentication. *Decided → D-035.*
- **Q-046** Local authentication. *Decided → D-036* (local password first; OIDC after initial release).
- **Q-047** User entity. *Decided → D-037.*
- **Q-048** Authorization scopes. *Decided → D-038.*
- **Q-049** Security baseline. *Decided → D-039.*
### Area 4 — Technology stack

- **Q-050** Backend language and framework. *Decided → D-040 / ADR-0004.* **Q-051** Web frontend framework. *Decided → D-041.* **Q-052** Database
  (PostgreSQL vs. SQLite). *Decided → D-042.* **Q-053** Search technology. *Decided → D-043.* **Q-054** PDF/Markdown export tooling. *Decided → D-044, D-045 / ADR-0005.*
  **Q-055** Graph visualization library. *Decided → D-046.* **Q-056** MCP SDK and transport. *Decided → D-047.* **Q-057** Observability
  and logging. *Decided → D-048.* **Q-058** Media storage backend. *Decided → D-049 (via D-016).*

### Area 5 — Knowledge maintenance and revisions

- **Q-060** Volatility and verification. *Decided → D-050.*
- **Q-061** Material change declaration/processing. *Decided → D-051.*
- **Q-062** Revisioned entities. *Decided → D-052.*
- **Q-063** Deletion semantics. *Decided → D-053.*

### Area 6 — MCP

- **Q-064** Tool surface and batch semantics. *Decided → D-054.*
- **Q-065** Safe destructive operations. *Decided → D-055.*
- **Q-066** Resources, prompts, transport. *Decided → D-056, D-047.*

### Area 7 — Delivery

- **Q-070** Authoritative version source (e.g. root `VERSION` file vs. package manifest). *Decided → D-057.*
- **Q-071** Release flow (direct `develop` → `main` release PR vs. `release/x.y.z` branch). *Decided → D-057.*
- **Q-072** Stale `:dev` prevention mechanism. *Decided → D-058.*
- **Q-073** Stable-tag immutability enforcement (pre-publish existence/digest check). *Decided → D-058.*
- **Q-074** Manual vs. automated release steps; who creates the Git tag and GitHub Release. *Decided → D-057.*
- **Q-075** Initial version number and pre-1.0 policy. *Decided → D-057.*
- **Q-076** Location of machine-readable contracts (`spec/` directory layout). *Decided → D-059.*
- **Q-077** Back-merge of `main` into `develop` after releases/hotfixes. *Decided → D-057.*
- **Q-078** Image signing and provenance attestations. *Decided → D-058.*
- **Q-079** Merge strategy per target branch. *Decided → D-057.*

### Area 8 — Project management

- **Q-080** Authority split. *Decided → D-060.*
- **Q-081** `noetelia` board. *Decided → D-060* (created after implementation approval).
- **Q-082** Review responsibilities. *Decided → D-061.*
- **Q-083** Milestones ↔ releases. *Decided → D-062.*
- **Q-084** Outside contributions. *Decided → D-063.* Related: D-064 (App workflow permission).

### Area 9 — Scope and targets

- **Q-090** Initial-release (1.0 / MVP) scope. *Decided → D-065.*
- **Q-091** Sizing/performance. *Decided → D-066.*
- **Q-092** Accessibility. **Q-093** Languages. **Q-094** Backup RPO/RTO. **Q-095** Event
  retention. *Decided → D-067.*

## 3. Identified tensions and contradictions (`T-*`)

| ID | Tension | Affects | Handling |
|---|---|---|---|
| T-001 | Brief requires enforced checks/branch protection (B§18.2, §19.3); plan/visibility does not allow it. | PRC-CI-003 | Policy resolved by D-006/D-008 (public repository, rulesets); application/check-name verification remains pending in GIT_WORKFLOW §5–6 |
| T-002 | Brief states GitHub Project access is granted; the GitHub App cannot see it. | PRC-PM-001 | Resolved by D-002 (no Project; "GitHub Project" meant the repository) |
| T-003 | Mobile schedules offline independently, yet the server is authoritative (B§12.6–12.7). Divergence possible when parameters/algorithm versions differ. | FR-MOB-*, FR-ENG-* | Resolved by D-032 (server-authoritative replay; versioned deterministic client calculation; spec vectors D-059) |
| T-004 | Material content changes flag objectives for relearning, while offline reviews may target obsolete versions. | FR-REV-003, FR-MOB-010 | Resolved by D-030/D-032/D-052 (events reference revisions; replay applies content changes) |
| T-005 | "No AI" vs. FSRS parameter optimization (numerical model fitting). | CON-001 | Resolved by D-026 (user-triggered numerical optimization permitted under CON-001; after 1.0) |
| T-006 | Mobile and web must produce equivalent sessions including "randomized selection" — requires specified PRNG for reproducibility. | FR-SES-010 | Open → learning-engine specification (seeded PRNG defined in spec vectors, D-059) |
| T-007 | Embedded external video (e.g. YouTube) causes third-party requests from the browser, in tension with private/no-telemetry operation. | NFR-DEP-004/005 | Resolved by D-016 (click-to-load facade, provider allow-list) |
| T-008 | Re-running a failed `main` pipeline must not overwrite a published version tag, but must be able to complete a partially failed publication. | PRC-CI-008 | Resolved by D-057/D-058 (revision-label guard, idempotent re-run) |
| T-009 | All agent PRs authored by one bot identity cannot be approved by that identity. | PRC-GIT-004 | Policy resolved by D-061 (0 general approvals; owner code-owner approval on sensitive paths); enforcement with 0 approvals and main-only fallback still require owner verification |
| T-010 | Branching scenarios may evidence several objectives; evidence attribution must be per step, not per scenario. | FR-EX-020, FR-OBJ-004 | Open → exercise-engine specification (per-step evidence attribution; wave-3 runtime after 1.0, but all eleven schemas are due in v0.4.0 before the v0.5.0 v1 freeze) |
| T-011 | Agents need broad write access (B§10) while agent data is untrusted (B§13). | FR-MCP-*, NFR-SEC-* | Resolved by D-038/D-053/D-055 (scopes, no admin/purge for agents, dry-run + blast-radius limit, revert) |

## 4. Remaining review and verification agenda

The items below are **open details/proposals**, not new owner-approved decisions and not a
reopening of Q-001…Q-095. Their owning drafts retain the full proposed contracts. Nothing here
creates implementation cards/issues or authorizes code (CON-012).

| Area / owner | Remaining disposition or evidence |
|---|---|
| `GIT_WORKFLOW.md` §5–6 | All S-01…S-14 settings remain pending/unverified or proposed/open; apply default branch before rulesets, add required check names only after they report, verify D-061 code-owner enforcement with 0 general approvals and main-only fallback. Reconcile S-14 observed permission versus pending checklist. |
| `GIT_WORKFLOW.md`, `PROJECT_MANAGEMENT.md`, `CI_CD.md` | D-057 automatic back-merge PR identity/permissions and check-trigger behavior must be reconciled with S-05's earlier Off proposal; no silent new credential or automatic-approval permission. D-061 every-PR Kanban review versus D-060 no board before implementation approval needs owner disposition for planning PRs. Ordinary task/back-merge merge actor, naming, cleanup and PR-template details remain open. |
| `IMPLEMENTATION_ROADMAP.md` | D-065 v0.3 full MCP surface depends on learning, paths/insights and maintenance delivered later. Owner must clarify staging/acceptance rather than accept unsupported stubs as full capability. |
| `IMPLEMENTATION_ROADMAP.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md` | v0.5 v1 freeze needs advance contracts for later wave 2/3, mastery/paths and material-change/revert sync. All eleven exercise schemas are due at v0.4; T-010 cannot be deferred solely because wave-3 runtime is 1.x. Revision/classification safeguards must precede callers, not wait for v0.7 maintenance UX. |
| `LEARNING_ENGINE.md`, `EXERCISE_ENGINE.md` | T-006 exact session/generator PRNG, seed/canonical ordering; scheduler constants/rounding/day/timezone/hash and urgency formula; evidence windows/representation thresholds; numeric/unit/tolerance/partial-score rules and T-010 scenario evidence/aggregation. Deterministic intent is not an executable conformance contract. |
| `API_SPECIFICATION.md`, `OFFLINE_SYNC_PROTOCOL.md`, `MCP_SPECIFICATION.md`, `spec/README.md` | Exact endpoint/tool/schema/envelope and error shapes; selection/dependency closure, cursor/snapshot binding/expiry, batching/limits, clock correction/tie-breaks, idempotency/retry and merge/unmerge replay routing; schema URI base, support/deprecation duration and MCP evaluation metrics. D-053 already approves union-history replay/reversible objective merge; remaining routing/edge-case details must not reopen that baseline. |
| `SECURITY.md`, `DATA_MODEL.md`, `KNOWLEDGE_MAINTENANCE.md` | Audit revision references versus purge; optional trash retention versus interactive-admin-only purge; exact auth/session/token/revocation/scopes, resource limits and isolation/secret policy. ASVS applicability/evidence or owner-approved exceptions must cover gaps; they are not implicitly waived. R-007 does not authorize bulk revert by principal/time. |
| `KNOWLEDGE_MANAGEMENT.md`, `SOURCE_PROVENANCE.md`, `UX_REQUIREMENTS.md` | Exact directive/AST/media/source/citation rendering and validation details, accessible per-control interaction, layout and detailed UX proposals remain reviewable designs, not additional approved decisions. |
| `TECHNOLOGY_EVALUATION.md`, `ARCHITECTURE.md`, `DEPLOYMENT.md`, `TESTING_STRATEGY.md` | Queue and remaining library/profile selections, tested native availability/licensing, backup media durability/recovery/upgrade procedure, test frameworks/vector envelopes/tolerances, evaluation thresholds and reproducible evidence still need implementation-time review. Approved D-066/D-067 targets remain unchanged. |
| `REQUIREMENTS_TRACEABILITY.md` | Family-level planned verification/release mapping now exists; generated contracts, vector payloads, per-task test/evidence IDs and actual execution results remain pending. Historical decision/ADR shorthand is not a new requirement ID. |

Review or documentation completeness is not product verification, conformance, release
readiness or permission to create/dispatch implementation work. Further owner decisions must
be recorded in `DECISION_LOG.md`; unresolved proposals remain in their owning drafts.
