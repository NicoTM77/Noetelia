# Non-functional and process requirements

> **Status:** Draft. Requirements are **[Established]** from the brief unless marked **[Proposed]**.
> Quantitative targets are intentionally **not** set yet: B§18 requires realistic usage
> assumptions first (Q-091). Placeholders are written as `⟨TBD: Q-nnn⟩`.

## Part A — Quality requirements (`NFR-*`)

### Maintainability and extensibility (B§18, §2, §16)

| ID | Pri | Requirement |
|---|---|---|
| NFR-MAINT-001 | MUST | Mature, maintained, appropriately licensed open-source dependencies; licences recorded in `TECHNOLOGY_EVALUATION.md`. |
| NFR-MAINT-002 | MUST | Clear module boundaries (modular monolith is the initial preference, not a decision) with documented ownership of authoritative data. |
| NFR-MAINT-003 | MUST | Significant architecture decisions recorded as ADRs. |
| NFR-EXT-001 | MUST | Exercise types, relationship types, source types, volatility classes and scheduler versions are extensible without breaking stored data or existing clients. |
| NFR-EXT-002 | MUST | Every persisted structured document (article content, exercise definition, learning event, session configuration) carries an explicit schema version. [Proposed] |

### Reliability and data integrity (B§18, §12.6)

| ID | Pri | Requirement |
|---|---|---|
| NFR-INT-001 | MUST | Business invariants are enforced in the application service layer shared by web, REST and MCP, and by database constraints where practical. |
| NFR-INT-002 | MUST | No accepted learning event is ever lost or applied twice. |
| NFR-INT-003 | MUST | Content updates use optimistic concurrency; concurrent writers (web, agent) cannot silently overwrite each other. |
| NFR-REL-001 | MUST | Interrupted synchronization, crashes or restarts leave the system consistent and resumable. |
| NFR-REL-002 | MUST | Health checks expose liveness/readiness suitable for Docker Compose. |

### Security (B§13; Spec `SECURITY.md`)

| ID | Pri | Requirement |
|---|---|---|
| NFR-SEC-001 | MUST | Secure session management and token lifecycle (issuance, expiry, rotation, revocation). |
| NFR-SEC-002 | MUST | Least-privilege permissions per credential. |
| NFR-SEC-003 | MUST | Validation of all input at interface boundaries, including agent-generated data. |
| NFR-SEC-004 | MUST | Protection against common web vulnerabilities (reference: OWASP ASVS level to be chosen, Q-049). |
| NFR-SEC-005 | MUST | Safe rendering of externally sourced and agent-generated content (no script execution, sanitized HTML, controlled embeds). |
| NFR-SEC-006 | MUST | Upload validation and safe storage/serving of media (type allow-list, size limits, no execution, safe content-type/disposition). |
| NFR-SEC-007 | MUST | Dependency and supply-chain security (vulnerability scanning, pinned/locked dependencies, pinned Actions). |
| NFR-SEC-008 | MUST | Secrets are never committed, logged or baked into images; configuration via environment/secret files. |
| NFR-SEC-009 | MUST | Audit logging of security-relevant and content-changing operations, including the acting credential. |
| NFR-SEC-010 | MUST | Correct reverse-proxy trust configuration (trusted proxy list; forwarded headers only from trusted proxies). |
| NFR-SEC-011 | MUST | Content returned to agents is treated as potentially adversarial (prompt-injection-aware design: clearly delimited data, no instructions derived from content). [Proposed elaboration of B§13] |

### Accessibility and UX (B§18)

| ID | Pri | Requirement |
|---|---|---|
| NFR-ACC-001 | MUST | Web UI meets WCAG 2.2 level AA (D-067). |
| NFR-UX-001 | MUST | Responsive design for desktop, tablet and phone-sized browsers. |

### Performance and scalability (B§18)

| ID | Pri | Requirement |
|---|---|---|
| NFR-PERF-001 | MUST | Practical with thousands of articles and tens of thousands of objectives accumulated over many years. Sizing assumptions: D-066. |
| NFR-PERF-002 | MUST | Interactive latency targets for search, session start, answer submission and article load: D-066 (p95 < 200 ms article/answer, < 300 ms search, < 1 s session start). |
| NFR-PERF-003 | MUST | Sync of a typical delta and of a full initial download complete within D-066 targets (< 2 s typical delta; < 60 s initial content without media) on the LAN. |

### Synchronization, consistency, traceability (B§12, §18)

| ID | Pri | Requirement |
|---|---|---|
| NFR-SYNC-001 | MUST | Offline synchronization is reliable under retries, duplicates, reordering, interruption and long disconnection (FR-MOB-008..013). |
| NFR-CONS-001 | MUST | Identical inputs produce identical evaluation, scheduling and session-generation results across server and conforming clients, as defined by the test vectors and their stated numeric tolerances. |
| NFR-TRACE-001 | MUST | Every synthesized statement shown to the user can be traced to its citations and sources where provenance exists; absence of provenance is visible. |

### Operations (B§14)

| ID | Pri | Requirement |
|---|---|---|
| NFR-DEP-001 | MUST | Dockerized; Docker Compose supported; images from GHCR. |
| NFR-DEP-002 | MUST | Persistent application data on declared volumes. |
| NFR-DEP-003 | MUST | Works behind an external HTTPS reverse proxy that terminates TLS. |
| NFR-DEP-004 | MUST | Works in a private network only; no mandatory internet access at runtime (other than optional external media such as YouTube embeds and the configured OIDC provider). |
| NFR-DEP-005 | MUST | No mandatory telemetry, cloud services or AI services. |
| NFR-DEP-006 | MUST | Reproducible installation and upgrade procedures; database migrations run safely and are documented. |
| NFR-BAK-001 | MUST | Documented backup and restore of database and attachments; restore is verified by an automated test. Targets: RPO ≤ 24 h, RTO ≤ 1 h (D-067). |
| NFR-UPG-001 | MUST | Upgrade compatibility: supported upgrade paths between released versions are defined and tested; schema migrations are forward-only and tested on representative data. [Proposed detail] |
| NFR-OBS-001 | SHOULD | Structured logs and basic operational metrics without external services. [Proposed] |

### Documentation (B§18, §23)

| ID | Pri | Requirement |
|---|---|---|
| NFR-DOC-001 | MUST | Requirements uniquely identified, prioritized, traceable to the brief, with acceptance criteria where applicable. |
| NFR-DOC-002 | MUST | Glossary terms used consistently across documents and code. |
| NFR-DOC-003 | MUST | Implementation changes update the owning documentation in the same pull request. |

## Part B — Delivery and process requirements (`PRC-*`)

### Testing (B§18.1; Spec `TESTING_STRATEGY.md`)

| ID | Pri | Requirement |
|---|---|---|
| PRC-TEST-001 | MUST | Testing is integral to every task; each task includes tests verifying its acceptance criteria. |
| PRC-TEST-002 | MUST | Test categories: unit; integration; API contract; E2E for important web workflows; database and migration; spaced-repetition algorithms; exercise evaluation; objective lifecycle; content revision behaviour; sync and conflict resolution; authN/authZ; MCP operations; backup and restore; language-independent learning-engine test vectors; container build and startup. |

### CI (B§18.2, §20; Spec `CI_CD.md`)

| ID | Pri | Requirement |
|---|---|---|
| PRC-CI-001 | MUST | GitHub Actions validates every PR to `develop` and `main` before merge. |
| PRC-CI-002 | MUST | Quality gates: automated tests, linting, formatting, static analysis, type checking, application build, dependency vulnerability checks, container build. |
| PRC-CI-003 | MUST | Mandatory checks are documented and configured to block unvalidated merges and publication. *Enforced by repository rulesets (D-008) and by publication workflows.* |
| PRC-CI-004 | MUST | CI/CD workflows are version-controlled and documented. |
| PRC-CI-005 | MUST | Publication matrix (B§20.4): PRs → validate, never publish; push to `develop` → validate then publish `:dev`; push to `main` → validate then publish `:<version>` and `:latest` (same image); feature/task branches → never publish; Git tags → no independent duplicate publication. |
| PRC-CI-006 | MUST | Failed validation prevents publication. |
| PRC-CI-007 | MUST | An older `develop` build can never overwrite a newer published `:dev`. |
| PRC-CI-008 | MUST | Stable version tags are never silently overwritten with different content. |
| PRC-CI-009 | MUST | The stable pipeline resolves the version from the released commit itself, not from a Git tag that may not yet exist. |
| PRC-CI-010 | MUST | Minimum GitHub Actions permissions, secure registry auth, image metadata (OCI labels with version and commit), image vulnerability scanning, supply-chain controls, defined architectures, reproducible releases. |

### Git workflow (B§19; Spec `GIT_WORKFLOW.md`)

| ID | Pri | Requirement |
|---|---|---|
| PRC-GIT-001 | MUST | `main` contains only approved stable releases, receives no feature work and no task branches. |
| PRC-GIT-002 | MUST | `develop` is the integration branch; changes satisfy CI. |
| PRC-GIT-003 | MUST | Every Kanban implementation task uses a dedicated branch from up-to-date `develop` and a PR targeting `develop`; no direct pushes to `develop` during ordinary implementation. |
| PRC-GIT-004 | MUST | Defined branch naming, commit conventions, PR template, protection/rulesets, required checks, review responsibilities, merge strategy, branch cleanup, concurrency handling and working-directory isolation (worktrees). |
| PRC-GIT-005 | MUST | Concurrent agents cannot interfere with each other's working directories or uncommitted changes. |

### Release (B§21; Spec `RELEASE_MANAGEMENT.md`)

| ID | Pri | Requirement |
|---|---|---|
| PRC-REL-001 | MUST | Explicit release-readiness decision and version assignment by the owner; no autonomous release decisions. |
| PRC-REL-002 | MUST | Releases are SemVer-evaluated, tagged on `main`, traceable; application version, Git tag, image tag and release notes are consistent. |
| PRC-REL-003 | MUST | Defined procedures for release failure, hotfixes and back-merging release changes into `develop`. |
| PRC-REL-004 | MUST | API versioning independent of application versioning; breaking-change and migration-compatibility policy. |

### Project management (B§22; Spec `PROJECT_MANAGEMENT.md`)

| ID | Pri | Requirement |
|---|---|---|
| PRC-PM-001 | MUST | Documented authority split between Hermes Kanban, GitHub Issues, GitHub Project, branches, PRs, milestones and releases; no duplicated inconsistent state. |
| PRC-PM-002 | MUST | Each implementation task contains objective, requirement IDs, document references, scope/exclusions, constraints, dependencies, acceptance criteria, required tests, deliverables, GitHub references and definition of done. |
| PRC-PM-003 | MUST | A task is done only when acceptance criteria, tests, documentation and the integration workflow (PR, CI, review, merge) are satisfied. |
| PRC-PM-004 | MUST | No implementation tasks are created before explicit owner authorization. |
