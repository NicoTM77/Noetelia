# Noetelia documentation

> **Status:** Baseline approved (PR #1, 2026-12-08). Implementation authorized (D-080); agents work only from assigned Kanban cards.
> **Last updated:** 2026-12-08

This directory is the authoritative specification of Noetelia. Development agents and humans
must treat it as the single source of truth for requirements, decisions and designs.

**Conflict precedence:** latest applicable owner decision in `DECISION_LOG.md` → accepted ADR →
requirements/constraints as amended by those decisions → other planning documents. The original
brief remains immutable input. A draft can consolidate approved decisions without making its
own proposals approved; unresolved conflicts must be reported, not silently chosen.

## 1. Document status legend

Maintained planning documents declare status; older status-line forms and accepted ADR headers
remain valid. Draft status does not reopen the owner decisions quoted within a document:

| Status | Meaning |
|---|---|
| **Not started** | Placeholder that declares ownership and inputs only. Do not implement from it. |
| **Draft** | Content exists but may contain proposals and open questions. Do not treat proposals as decisions. |
| **In review** | Complete draft awaiting owner (Nico) approval. |
| **Approved** | Owner-approved. Changes require a decision-log entry (and an ADR for architecture). |
| **Superseded** | Kept for history; points to its replacement. |

Within documents, statements are labelled where ambiguity is possible:

- **[Established]** — taken from the product brief (`docs/source/ORIGINAL_BRIEF.md`); not negotiable without an owner decision.
- **[Approved]** — decided by the owner during planning; recorded in `DECISION_LOG.md` (`D-nnn`).
- **[Proposed]** — recommendation by the planning agent; *not* a decision. Exception: proposals listed in Section B of `BASELINE_REVIEW.md` are adjustable defaults (D-080).
- **[Specified: BR-n]** — exact wire or contract detail completed by an owner-gated specification card under D-079; it becomes binding when the owner approves that spec PR. The matching machine-readable artifacts are in `spec/`.
- **[Assumption]** — working assumption that must be confirmed; listed in `OPEN_QUESTIONS.md`.
- **[Open]** — unresolved; references a `Q-nnn`, `T-nnn` or an explicit open-detail section in the owning draft. The original Q agenda can be decided while specification details remain open.

## 2. Identifier scheme

| Prefix | Meaning | Owning document |
|---|---|---|
| `B§n.n` | Section of the original brief | `source/ORIGINAL_BRIEF.md` |
| `CON-nnn` | Hard product/architecture constraint | `PROJECT_SCOPE.md` |
| `FR-<AREA>-nnn` | Functional requirement | `FUNCTIONAL_REQUIREMENTS.md` |
| `NFR-<AREA>-nnn` | Non-functional (quality) requirement | `NON_FUNCTIONAL_REQUIREMENTS.md` |
| `PRC-<AREA>-nnn` | Delivery/process requirement (Git, CI/CD, release, PM) | `NON_FUNCTIONAL_REQUIREMENTS.md` |
| `Q-nnn` | Open question / pending decision | `OPEN_QUESTIONS.md` |
| `D-nnn` | Owner decision | `DECISION_LOG.md` |
| `ADR-nnnn` | Architecture Decision Record | `adr/` |
| `R-nnn` | Risk | `RISK_REGISTER.md` |
| `T-nnn` | Identified tension/contradiction in the brief or environment | `OPEN_QUESTIONS.md` |

IDs are never reused or renumbered. Withdrawn items keep their ID and are marked *Withdrawn*.

Requirement priority uses **MUST / SHOULD / MAY** (RFC 2119 sense). A SHOULD is *not* an
implicit permission to defer: any deferral of an established requirement to a later release
must be proposed and approved by the owner (B§22.2). Release allocation is tracked separately in
`IMPLEMENTATION_ROADMAP.md` and `REQUIREMENTS_TRACEABILITY.md`.

## 3. Document map and ownership

Each topic has exactly one owning document; others cross-reference it instead of restating it.

| Document | Owns | Status |
|---|---|---|
| [source/ORIGINAL_BRIEF.md](source/ORIGINAL_BRIEF.md) | Verbatim product brief (root of traceability) | Authoritative input |
| [PROJECT_VISION.md](PROJECT_VISION.md) | Vision, design philosophy, product principles | Draft |
| [PROJECT_SCOPE.md](PROJECT_SCOPE.md) | Scope boundaries, constraints (`CON-*`), mobile/AI boundaries | Draft |
| [FUNCTIONAL_REQUIREMENTS.md](FUNCTIONAL_REQUIREMENTS.md) | All `FR-*` requirements | Draft |
| [NON_FUNCTIONAL_REQUIREMENTS.md](NON_FUNCTIONAL_REQUIREMENTS.md) | All `NFR-*` and `PRC-*` requirements | Draft |
| [GLOSSARY.md](GLOSSARY.md) | Canonical terminology | Draft |
| [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) | Decision agenda, `Q-*`, `T-*` | Draft (living) |
| [DECISION_LOG.md](DECISION_LOG.md) | Owner decisions `D-*` | Living |
| [RISK_REGISTER.md](RISK_REGISTER.md) | Risks `R-*` and mitigations | Draft (living) |
| [REQUIREMENTS_TRACEABILITY.md](REQUIREMENTS_TRACEABILITY.md) | Brief → requirement → spec → test → release mapping | Draft |
| [BASELINE_REVIEW.md](BASELINE_REVIEW.md) | PR #1 owner checklist, unresolved gaps, proposal inventory and consistency fixes | Draft for baseline review |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Contribution, DCO/licensing and review guidance | Draft for baseline review |
| [DOMAIN_MODEL.md](DOMAIN_MODEL.md) | Conceptual entities, bounded contexts, invariants | Draft for baseline review |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System structure, modules, runtime view | Draft for baseline review |
| [TECHNOLOGY_EVALUATION.md](TECHNOLOGY_EVALUATION.md) | Technology research and recommendations | Draft for baseline review |
| [DATA_MODEL.md](DATA_MODEL.md) | Logical schema, identifiers, versioning, deletion | Draft for baseline review |
| [KNOWLEDGE_MANAGEMENT.md](KNOWLEDGE_MANAGEMENT.md) | Articles, sections, content format, folders, tags, relationships, graph, paths | Draft for baseline review |
| [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md) | Sources, citations, claims, quotation/paraphrase/synthesis | Draft for baseline review |
| [KNOWLEDGE_MAINTENANCE.md](KNOWLEDGE_MAINTENANCE.md) | Volatility, verification, revisions, material changes | Draft for baseline review |
| [LEARNING_ENGINE.md](LEARNING_ENGINE.md) | Scheduling, mastery, lifecycle/activation, sessions | Draft for baseline review |
| [EXERCISE_ENGINE.md](EXERCISE_ENGINE.md) | Exercise types, schemas, evaluation rules | Draft for baseline review |
| [API_SPECIFICATION.md](API_SPECIFICATION.md) | REST API conventions, versioning, errors; links to OpenAPI | Draft for baseline review |
| [MCP_SPECIFICATION.md](MCP_SPECIFICATION.md) | MCP tools/resources, auth, safety | Draft for baseline review |
| [MOBILE_INTEGRATION_REQUIREMENTS.md](MOBILE_INTEGRATION_REQUIREMENTS.md) | Contract index and deliverables for the external mobile project | Draft |
| [OFFLINE_SYNC_PROTOCOL.md](OFFLINE_SYNC_PROTOCOL.md) | Synchronization protocol | Draft for baseline review |
| [UX_REQUIREMENTS.md](UX_REQUIREMENTS.md) | Web UX, dashboard, accessibility, responsive design | Draft for baseline review |
| [MEDIA_STORAGE.md](MEDIA_STORAGE.md) | Media upload bounds and type policy, stored-copy lifecycle, references, collection vs purge, private serving, media audit and outcomes | Draft — owner decisions O-1…O-9 recorded (D-085); code-owner approval of the PR pending (card v0.2-2) |
| [design/knowledge-ui/README.md](design/knowledge-ui/README.md) | v0.2.0 knowledge UI design: shell, screens and states, keyboard, Light/Dark/System theme and tokens, contrast checks; [data needs](design/knowledge-ui/DATA_NEEDS.md) for the REST contract | Draft for review (card v0.2-3) |
| [SECURITY.md](SECURITY.md) | Threat model, authN/authZ, security controls | Draft for baseline review |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Containers, Compose, configuration, backup/restore, upgrades | Draft for baseline review |
| [TESTING_STRATEGY.md](TESTING_STRATEGY.md) | Test pyramid, frameworks, test vectors, quality gates | Draft for baseline review |
| [CI_CD.md](CI_CD.md) | GitHub Actions workflows, publication, supply chain | Draft for baseline review |
| [GIT_WORKFLOW.md](GIT_WORKFLOW.md) | Branching, commits, PRs, reviews, worktrees | Draft |
| [RELEASE_MANAGEMENT.md](RELEASE_MANAGEMENT.md) | Versioning, release and hotfix procedure | Draft for baseline review |
| [PROJECT_MANAGEMENT.md](PROJECT_MANAGEMENT.md) | Hermes Kanban ↔ GitHub Issues/Milestones lifecycle; dated environment snapshot | Draft |
| [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md) | Phases, epics, dependencies, release scope | Draft for baseline review |
| [adr/](adr/README.md) | Architecture Decision Records | Five accepted ADRs + template |
| [research/](research/) | Dated research notes feeding decisions (never decisions themselves) | Input |

Deviation from the proposed structure in B§23: `PRODUCT_REQUIREMENTS.md` is not created. Its
responsibilities are covered without duplication by `PROJECT_VISION.md` (product intent),
`PROJECT_SCOPE.md` (boundaries and constraints) and `FUNCTIONAL_REQUIREMENTS.md` (capabilities).
`RISK_REGISTER.md` was added because B§24 Phase 1 requires risks to be tracked persistently.
Machine-readable artifacts have the approved D-059 layout in [`../spec/README.md`](../spec/README.md):
`spec/openapi/`, `spec/schemas/`, `spec/markdown/`, `spec/vectors/`, `spec/mcp/`,
`spec/CHANGELOG.md`. These are planned artifact locations, not claims that generated artifacts
or tests already exist. Repository content is AGPL-3.0-or-later; `spec/` artifacts are Apache-2.0
(D-011). Initial-release scope and milestones are approved in D-065; work-package decomposition
and detailed design proposals still need review.

## 4. Documentation workflow

- [Approved, D-008] Planning documents are developed on `docs/*` branches created from `develop` and
  integrated into `develop` via pull request. They never go directly to `main`; they reach
  `main` only as part of a release (B§23.3). See `GIT_WORKFLOW.md`.
- Every owner decision is appended to `DECISION_LOG.md`; superseded wording in other documents
  is replaced in place (not left beside the new text).
- Architecture-significant decisions additionally get an ADR in `adr/`.
- A requirement change must update `REQUIREMENTS_TRACEABILITY.md` in the same commit.
