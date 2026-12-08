# Project scope and constraints

> **Status:** Draft. Constraints `CON-*` are [Established] from the brief unless marked.
> **Source:** B§1.2, §3, §4, §10, §12.1, §13, §14, §15, §19, §20.

## 1. In scope (this repository)

The Noetelia repository (`NicoTM77/Noetelia`, cloned at `/workspaces/Noetelia`) contains (B§1.2):

- Application backend, including the server-side learning engine.
- Web frontend.
- Database and persistence architecture.
- Versioned REST API and its machine-readable specification.
- MCP server.
- Authentication and authorization.
- Infrastructure and deployment artifacts (container images, Compose files, operations docs).
- Automated tests, including language-independent learning-engine test vectors.
- GitHub Actions CI/CD and GHCR publication.
- Project documentation, including all integration contracts the external mobile project needs.

## 2. Out of scope

| Item | Note |
|---|---|
| Native SwiftUI mobile companion implementation | Separate repository and lifecycle (CON-003). |
| Swift source, Xcode projects, mobile build pipelines, mobile Kanban tasks | Not in this repository or board. |
| Testing of the Swift implementation | Responsibility of the mobile project (B§12.7). |
| Embedded AI of any kind | CON-001. |
| Multi-user, classroom, collaboration features | Initial scope is single-user (CON-005). |
| Comprehensive application-level export of the whole knowledge base and learning history | Not required initially; disaster recovery uses database + attachment backups (B§15). |
| Agent workflows (e.g. weekly verification run) | Configured in Hermes, not executed by Noetelia (B§9.3). |

## 3. Constraints

| ID | Constraint | Source |
|---|---|---|
| CON-001 | Noetelia MUST NOT contain embedded AI or require AI at runtime. Prohibited: embedded LLM integrations, AI answer evaluation, embedding models, AI search, AI-generated runtime exercises, AI scheduling decisions, cloud AI dependencies, built-in agents. | B§4 |
| CON-002 | Noetelia MUST operate fully without Axiom, an LLM, an inference server or external AI provider. All core functionality MUST be available in the web app without external agents. | B§3.1, §4 |
| CON-003 | The mobile companion is a separate project. This repository MUST NOT contain mobile application code, Xcode projects or mobile build pipelines, and the Noetelia Kanban MUST NOT contain mobile implementation tasks. Noetelia MUST nevertheless design backend, API, auth, sync, data model and learning engine for the mobile client from the start. | B§1.2, §12.1, §12.8 |
| CON-004 | Self-hosted: Docker/Compose deployment; no mandatory public exposure, cloud services, telemetry or AI services at runtime; works in a private network only. | B§14 |
| CON-005 | Single user initially; proper authentication/authorization nevertheless mandatory. | B§13 |
| CON-006 | Container images are distributed through GitHub Container Registry; publication follows the branch-based matrix in B§20.4. | B§20 |
| CON-007 | Permanent branches `main` (stable releases only) and `develop` (integration); every implementation task uses its own branch from `develop` and a PR targeting `develop`. | B§19 |
| CON-008 | Use the existing repository and authentication mechanism; do not create replacements or add credentials unnecessarily. D-002 clarifies that the brief's “GitHub Project” means the repository: no separate Project board; Kanban is authoritative with Issues + Milestones for overview. | B§1.1 |
| CON-009 | Web, REST API and MCP MUST enforce the same business rules; no interface may bypass integrity requirements. | B§3, §10.3, §17 |
| CON-010 | Noetelia exposes capabilities without agent-specific approval workflows. Agent autonomy/approval policy lives in agent configuration; technical security boundaries are enforced by application permissions. | B§10.2 |
| CON-011 | Externally supplied content and agent-generated data are untrusted input. | B§13 |
| CON-012 | Implementation and implementation-task creation require explicit owner authorization. **Authorized 2026-12-08 (D-080);** agents work only from assigned Kanban cards. | B§1, §22.2, §24 |

## 4. Mobile companion boundary

Noetelia owes the mobile project **contracts, not code**. The full deliverable list and its
status is maintained in `MOBILE_INTEGRATION_REQUIREMENTS.md`; backend obligations are the
`FR-MOB-*` requirements. Essential backend synchronization capabilities MUST NOT be deferred on
the assumption they can be retrofitted later (B§12.8).

## 5. AI boundary — interpretation notes

**[Approved, D-026] CON-001 clarification:** deterministic algorithms and classical statistical
parameter estimation over the user's own data are permitted when they run locally on the
Noetelia server, are reproducible (pinned library/version/settings), explainable, and triggered
only by the user. Applied to the FSRS optimizer: user-triggered fit → held-out evaluation of old
vs. new parameters → explicit confirmation → versioned parameter set, recompute (D-020) →
rollback possible; clients receive parameters via sync and never optimize. All prohibitions of
CON-001 remain unchanged.


- Deterministic generation of exercise variants from structured data (e.g. numeric fact →
  slider/MCQ) is rule-based and permitted by B§6.5; it is not "AI-generated runtime exercises".

## 6. Initial-release scope

**[Approved, D-065]** `1.0.0` includes all in-scope requirements except four features retained
for 1.x: exercise wave 3 (image hotspot and branching scenarios, starting immediately after
1.0), OIDC/Authentik login (D-036), MCP-spec OAuth (D-035), and user-triggered FSRS optimization
(D-026). Exercise waves 1–2 remain in the initial release. The approved milestone sequence and
proposed work-package decomposition are in `IMPLEMENTATION_ROADMAP.md`; implementation and task
creation were authorized by D-080 (CON-012). Further deferrals require owner approval.

**[Approved, D-067]** English UI first and i18n-ready; German UI translation follows 1.0.
German and English content support is in the initial scope, extensible by configuration.
