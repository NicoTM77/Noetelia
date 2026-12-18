# Implementation roadmap

> **Status:** Draft for baseline review (2026-12-08).
> Release allocation follows owner-approved scope (D-065…D-067); only the detailed decomposition is proposed. Planning only; no implementation or implementation-task creation is authorized before explicit owner authorization (CON-012, PRC-PM-004).
> **Last updated:** 2026-12-11

**Owns:** Release phases, milestone scope, dependencies, initial-release scope, and proposed candidate work packages. Requirements and detailed designs remain in their owning documents; this roadmap references IDs rather than copying specifications.

## 1. Planning boundary and release model

- **[Approved, D-057/D-062/D-065]** SemVer begins at `0.1.0`; planned GitHub milestones are one per release version. `1.0.0` denotes completion of the initial-release scope. Pre-1.0 minor releases may contain breaking changes and must be flagged in the changelog. Release readiness and version are decided intentionally by the owner; this roadmap does not authorize releases or implementation.
- **[Approved, D-065]** Initial-release scope is all in-scope requirements except the four named post-1.0 features: exercise wave 3 (image hotspot and branching scenarios), OIDC/Authentik login, MCP-spec OAuth, and user-triggered FSRS optimization. These remain in scope for 1.x; exercise wave 3 starts immediately after 1.0.0.
- **[Established, CON-001…CON-012]** All milestones retain project boundaries: no embedded AI, single-user initial scope, Docker/Compose self-hosting, shared business rules across interfaces, separate mobile project (contracts only), and explicit owner authorization before implementation.
- **[Approved, D-066/D-067]** Performance is evaluated at design volume in v0.8.0. Accessibility target is WCAG 2.2 AA. Backup targets are RPO ≤ 24 h and RTO ≤ 1 h. See owning requirements and decisions for complete contracts.

### Step 0 — Baseline review and implementation authorization

**[Established, CON-012; PRC-PM-004]** This is a planning-only gate, not a product milestone or a deliverable release. No cards/issues or code are created by this roadmap.

**[Proposed] Exit checklist:** Reconcile the decision log, ADRs, requirements and owning draft specifications; collect explicit disposition of remaining proposed contracts and the cross-milestone dependencies below; distinguish documentation review from owner decision approval and from future runtime verification. Record the owner setup prerequisites in `GIT_WORKFLOW.md`/`CI_CD.md` with their actual sequencing (for example, public-package visibility only after first publication), not as settings already applied. Obtain separate explicit owner authorization before implementation/task creation. Step 0 does not require nonexistent application tests and does not authorize implementation merely because the documents have been reviewed.

## 2. Approved milestone sequence

The milestone order, names, and baseline scope below are **[Approved at the scope level, D-065, amended by D-068]**. Later owner-approved roadmap additions are identified separately. Candidate work packages in §3 are planning decomposition proposals, not approved implementation cards. Detailed acceptance evidence belongs in task cards and owning specifications.

| Milestone | Outcome and included scope | Dependency / exit intent |
|---|---|---|
| **v0.1.0 — Foundation** | A deployable foundation: workspace/monorepo; CI/CD including `:dev` and release pipelines; database and migrations; local authentication with CLI setup/recovery; audit log and health checks; Compose deployment; Noetelia-Markdown parser; `spec/` skeleton. (D-040…D-042, D-047…D-048, D-057…D-059, D-065) | First. Establishes runtime, persistence, security, deterministic content parsing and release path for subsequent product milestones. |
| **v0.2.0 — Knowledge base** | Usable knowledge authoring and retrieval: articles, sections, claims, sources/citations and media; editor with live preview; folders, tags and relationships; revisions, change classes and revert with their write safeguards (D-051/D-052), trash; search. (D-012…D-019, D-043…D-046, D-051…D-053, D-065, D-068) | Depends on foundation and accepted content/data contracts. |
| **v0.3.0 — MCP** | Agent access through agent tokens and scopes; dry-run/confirmation safeguards (D-055); resources and authoring guide; MCP tools for all capabilities existing at this milestone (read, article/source, relationships, organization, delete/restore); **authoring of objectives and exercises** (storage, validation, revisions; wave-1 types) via MCP and web, without scheduling. Further tools ship with their milestones (D-068). (D-035, D-038, D-047, D-054…D-056, D-065, D-068) | Depends on shared application services, knowledge capabilities and authentication/authorization. Enables agent-authored content early; no embedded agent. |
| **v0.4.0 — Learning engine** | FSRS-6 scheduling and event history, exercise wave 1 evaluation, sessions, reading state, learning effects of material changes (D-030), JSON Schemas for all eleven exercise types (D-028), conformance vectors; MCP learning read tools. Requires BR-10/11/12 decided beforehand (D-068). (D-020…D-030, D-065, D-068) Also includes owner-approved roadmap addition **Focus Reading**, an optional WebUI article reader mode (see §3). | Depends on knowledge entities, event/data foundations and deterministic test-vector conventions. Focus Reading builds on the v0.2.0 article reader and does not depend on the learning scheduler. |
| **v0.5.0 — Sync API** | Device tokens and authorization flow; offline synchronization protocol; `spec/` v1 frozen per D-068 (no breaking changes from here; later additions minor-only; clients ignore unknown fields/types) so the separate mobile project can start. No mobile implementation in this repository. (D-032…D-034, D-059, D-065; CON-003) | Depends on learning/event semantics and stable API/schema contracts; provides mobile-project integration contracts. |
| **v0.6.0 — Learning depth** | Exercise wave 2; dashboard/statistics/mastery; learning paths and knowledge graph; corresponding MCP tools. (D-027…D-031, D-046, D-065, D-068) | Depends on learning engine, objective evidence and graph/relationship foundations. |
| **v0.7.0 — Maintenance and export** | Volatility/verification and maintenance queue with MCP maintenance tools; Markdown and PDF export. (Material-change safeguards already from v0.2/v0.3, learning effects from v0.4 — D-068.) (D-044, D-050, D-053, D-065, D-068) | Depends on revision/provenance model, learning events and shared rendering. |
| **v0.8.0 — Hardening / release candidate** | Verify ASVS 5.0.0 Level 2 baseline; load-test performance targets at D-066 design volume; accessibility audit; backup/restore drill; operator documentation; release candidate. (D-039, D-065…D-067) | Depends on complete initial-release feature scope. Exit evidence feeds owner’s separate release-readiness decision; no automatic promotion. |
| **v1.0.0 — Initial release** | Initial-release scope from D-065 is complete and owner-authorized for release, with v0.8.0 verification evidence and release process followed. No additional feature scope is introduced by this milestone label. | Owner confirms readiness/version and authorizes release under D-057. Exercise wave 3, OIDC/Authentik, MCP-spec OAuth and FSRS optimization remain for 1.x. |

### Cross-cutting gates

- Every implementation task is expected to include test evidence for its acceptance criteria (PRC-TEST-001/002); feature work must update its owning documentation in the same PR (NFR-DOC-003).
- Shared application-layer business rules, centralized scopes, input validation, auditability and database integrity apply across relevant releases, not as optional late hardening (CON-009, NFR-INT-001…003, NFR-SEC-001…009, D-038).
- CI validates PRs and gates publication; release artifacts follow the approved version, branch, architecture and supply-chain policy (PRC-CI-001…010, PRC-REL-001…004, D-008, D-010, D-057/D-058).
- D-065 lists milestone contents; no per-milestone numeric acceptance thresholds are added here beyond approved targets in D-066/D-067 and owning requirements. Further task-level acceptance criteria must be traceable to those sources, not invented in this roadmap.

### Cross-milestone dependencies (resolved by D-068)

- **MCP is delivered per milestone:** each milestone's exit criteria include the MCP tools and evaluation tasks for the capabilities it introduces; stubbed or unsupported tools never count as delivered.
- **Write integrity from the start:** D-051/D-052 safeguards ship with editing (v0.2/v0.3); D-030 learning effects with the learning engine (v0.4).
- **Spec v1 freeze (v0.5.0):** the freeze includes the contract-freeze checklist step of `RELEASE_MANAGEMENT.md` §3 that restores the blanket `/spec/` code-owner entry suspended pre-v1 (D-087); no breaking changes thereafter; later features are additive minor spec versions; clients must ignore unknown fields and entity/event types. BR-10 (PRNG/seed), BR-11 (scenario evidence) and BR-12 (scheduler constants) must be decided before v0.4.0 work starts.

> **D-078:** the v0.1.0 CODEOWNERS card's acceptance criteria include an enforcement test (one sensitive-path and one ordinary PR on `develop` and `main`).

### Specification cards (D-079)

| Card | Deadline | Output |
|---|---|---|
| REST conventions (BR-19) | before v0.2.0 implementation | Spec PR + vectors, owner-approved |
| Markdown/AST grammar and provenance (BR-24) | before v0.2.0 implementation | Spec PR + fixtures, owner-approved |
| MCP wire conventions (BR-19) | before v0.3.0 implementation | Spec PR + evaluation tasks, owner-approved |
| Merge/unmerge/revert edge cases (BR-21) | before v0.3.0 implementation | Spec PR + vectors, owner-approved |
| Sync contract (BR-18) | before v0.4.0 implementation | Spec PR + vectors, owner-approved |
| Security profiles (BR-20) | before acceptance of each affected feature; ASVS evidence by v0.8.0 | Spec PR per profile, owner-approved |

## 3. Candidate single-card work packages [Proposed]

These are candidate packages for later decomposition into one implementation card each, grouped by the milestone they could support. They are intentionally concise, retain source references, and do not create or authorize tasks. Package boundaries and dependencies require owner review; split only where a package cannot retain a coherent testable outcome. The single-card proposal is not permission to create cards (CON-012, PRC-PM-004).

| Candidate package | Milestone | Source basis / boundary |
|---|---|---|
| Workspace, CI validation and safe image publication | v0.1.0 | D-040, D-057…D-059; PRC-CI-001…010. |
| Persistent data foundation, migrations and authentication/bootstrap | v0.1.0 | D-036…D-042; NFR-INT-001, NFR-SEC-001…010. |
| Noetelia-Markdown parser and contract/spec foundation | v0.1.0 | D-012, D-040, D-059; CON-001, NFR-EXT-002. |
| Knowledge authoring and provenance package (articles/sections/claims/sources/citations/media) | v0.2.0 | D-012…D-016, D-052; FR-KB-*, FR-SRC-*. |
| Organization, revision, safe deletion and search | v0.2.0 | D-017…D-018, D-043, D-053; FR-ORG-*, FR-REV-*, FR-SRCH-*. |
| Accessible web authoring and retrieval experience | v0.2.0 | D-019, D-041; FR-WEB-*, NFR-ACC-001, NFR-UX-001. |
| Shared-scope MCP access, tools/resources and authoring guide | v0.3.0 | D-035, D-038, D-047, D-054…D-056; FR-MCP-*. |
| Objective and exercise authoring (wave-1 types, storage/validation/revisions) with MCP tools | v0.3.0 | D-024, D-028, D-051, D-054, D-068; FR-OBJ-*, FR-EX-*. |
| Learning event, scheduler and objective lifecycle core with vectors | v0.4.0 | D-020…D-027, D-030; FR-OBJ-*, FR-ENG-*, FR-LIFE-*. |
| Exercise wave 1 and usable study sessions | v0.4.0 | D-022, D-025, D-028…D-029; FR-EX-*, FR-EVAL-*, FR-SES-*. |
| Focus Reading | v0.4.0 | Optional WebUI article reader mode (ORP-based RSVP: one word at a time with the highlighted letter at a fixed position). Start from the current section, pause or rewind a sentence, and return to the current passage in the normal reader. Adjust words per minute (WPM) during playback without changing the saved default. In Settings → Reading, use the same player to try speeds on an engaging built-in passage with varied sentence lengths, punctuation, and word lengths before explicitly saving a default for new sessions. Leaving without saving preserves the previous default. |
| Sync/API contract and device authorization package | v0.5.0 | D-032…D-034, D-059; FR-MOB-*, PRC-REL-004; contracts only for mobile. |
| Exercise wave 2, learning insights, paths and bounded graph | v0.6.0 | D-027…D-031, D-046; FR-DASH-*, FR-PATH-*, FR-GRAPH-*. |
| Verification, maintenance and material-change workflow | v0.7.0 | D-030, D-050…D-051; FR-MAINT-*, FR-REV-*. |
| Markdown/PDF export with isolation controls | v0.7.0 | D-044; FR-EXP-*, NFR-SEC-*. |
| Release-candidate verification, operations and recovery evidence | v0.8.0 | D-039, D-057…D-058, D-066…D-067; NFR-PERF-*, NFR-ACC-001, NFR-BAK-001. |

## 4. Candidate implementation-card template requirements

**[Approved, D-060/PRC-PM-002]** Every eventual implementation card must contain each of the following; this roadmap records the template requirements but does not instantiate cards:

1. Objective.
2. Requirement IDs.
3. Document references.
4. Scope and exclusions.
5. Constraints.
6. Dependencies.
7. Acceptance criteria.
8. Required tests.
9. Deliverables.
10. GitHub Issue/PR references.
11. Definition of done.

Cards/issues reference requirement and decision IDs and owning docs; they do not duplicate specifications (AGENTS.md, `docs/README.md` §3, D-060). Milestone assignment is by planned version (D-062). Implementation tasks are not created until explicit owner authorization (CON-012, PRC-PM-004).
