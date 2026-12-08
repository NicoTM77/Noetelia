# Noetelia documentation

> **Status:** Draft — Phase 1 (project establishment). Planning only; no implementation is authorized.
> **Last updated:** 2026-12-08

This directory is the authoritative specification of Noetelia. Development agents and humans
must treat it as the single source of truth for requirements, decisions and designs.

## 1. Document status legend

Every document starts with a status line:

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
- **[Proposed]** — recommendation by the planning agent; *not* a decision.
- **[Assumption]** — working assumption that must be confirmed; listed in `OPEN_QUESTIONS.md`.
- **[Open]** — unresolved; references a `Q-nnn` entry.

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
| [DOMAIN_MODEL.md](DOMAIN_MODEL.md) | Conceptual entities, bounded contexts, invariants | Not started |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System structure, modules, runtime view | Not started |
| [TECHNOLOGY_EVALUATION.md](TECHNOLOGY_EVALUATION.md) | Technology research and recommendations | Not started |
| [DATA_MODEL.md](DATA_MODEL.md) | Physical schema, identifiers, versioning, deletion | Not started |
| [KNOWLEDGE_MANAGEMENT.md](KNOWLEDGE_MANAGEMENT.md) | Articles, sections, content format, folders, tags, relationships, graph, paths | Not started |
| [SOURCE_PROVENANCE.md](SOURCE_PROVENANCE.md) | Sources, citations, claims, quotation/paraphrase/synthesis | Not started |
| [KNOWLEDGE_MAINTENANCE.md](KNOWLEDGE_MAINTENANCE.md) | Volatility, verification, revisions, material changes | Not started |
| [LEARNING_ENGINE.md](LEARNING_ENGINE.md) | Scheduling, mastery, lifecycle/activation, sessions | Not started |
| [EXERCISE_ENGINE.md](EXERCISE_ENGINE.md) | Exercise types, schemas, evaluation rules | Not started |
| [API_SPECIFICATION.md](API_SPECIFICATION.md) | REST API conventions, versioning, errors; links to OpenAPI | Not started |
| [MCP_SPECIFICATION.md](MCP_SPECIFICATION.md) | MCP tools/resources, auth, safety | Not started |
| [MOBILE_INTEGRATION_REQUIREMENTS.md](MOBILE_INTEGRATION_REQUIREMENTS.md) | Contract index and deliverables for the external mobile project | Draft |
| [OFFLINE_SYNC_PROTOCOL.md](OFFLINE_SYNC_PROTOCOL.md) | Synchronization protocol | Not started |
| [UX_REQUIREMENTS.md](UX_REQUIREMENTS.md) | Web UX, dashboard, accessibility, responsive design | Not started |
| [SECURITY.md](SECURITY.md) | Threat model, authN/authZ, security controls | Not started |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Containers, Compose, configuration, backup/restore, upgrades | Not started |
| [TESTING_STRATEGY.md](TESTING_STRATEGY.md) | Test pyramid, frameworks, test vectors, quality gates | Not started |
| [CI_CD.md](CI_CD.md) | GitHub Actions workflows, publication, supply chain | Not started |
| [GIT_WORKFLOW.md](GIT_WORKFLOW.md) | Branching, commits, PRs, reviews, worktrees | Draft |
| [RELEASE_MANAGEMENT.md](RELEASE_MANAGEMENT.md) | Versioning, release and hotfix procedure | Not started |
| [PROJECT_MANAGEMENT.md](PROJECT_MANAGEMENT.md) | Hermes Kanban ↔ GitHub Issues/Project integration; environment facts | Draft |
| [IMPLEMENTATION_ROADMAP.md](IMPLEMENTATION_ROADMAP.md) | Phases, epics, dependencies, release scope | Not started |
| [adr/](adr/README.md) | Architecture Decision Records | Template only |
| [research/](research/) | Dated research notes feeding decisions (never decisions themselves) | Input |

Deviation from the proposed structure in B§23: `PRODUCT_REQUIREMENTS.md` is not created. Its
responsibilities are covered without duplication by `PROJECT_VISION.md` (product intent),
`PROJECT_SCOPE.md` (boundaries and constraints) and `FUNCTIONAL_REQUIREMENTS.md` (capabilities).
`RISK_REGISTER.md` was added because B§24 Phase 1 requires risks to be tracked persistently.
Machine-readable artifacts will live outside `docs/` once designed (proposed: `spec/openapi/`,
`spec/schemas/`, `spec/test-vectors/`; see Q-076).

## 4. Documentation workflow

- [Proposed] Planning documents are developed on `docs/*` branches created from `develop` and
  integrated into `develop` via pull request. They never go directly to `main`; they reach
  `main` only as part of a release (B§23.3). See `GIT_WORKFLOW.md`.
- Every owner decision is appended to `DECISION_LOG.md`; superseded wording in other documents
  is replaced in place (not left beside the new text).
- Architecture-significant decisions additionally get an ADR in `adr/`.
- A requirement change must update `REQUIREMENTS_TRACEABILITY.md` in the same commit.
