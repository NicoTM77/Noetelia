# Risk register

> **Status:** Draft (living). Likelihood/impact: L/M/H, assessed qualitatively by the planning agent [Proposed].

| ID | Risk | L | I | Mitigation (proposed) | Related |
|---|---|---|---|---|---|
| R-001 | Server and mobile scheduler/evaluator diverge (floating-point, rounding, version skew). | M | H | Versioned algorithm + parameter sets recorded in every event; specified rounding; tolerance-aware test vectors; server replay as authority. | FR-MOB-014/015, T-003 |
| R-002 | Loss or double-application of offline reviews. | M | H | Client-generated UUID event IDs, idempotent append-only ingest, explicit acknowledgement, replay-based state. | FR-MOB-009, NFR-INT-002 |
| R-003 | Content format lock-in or migration pain over many years. | M | H | Open, text-based canonical format with published schema version; migration tooling. | FR-KB-010, Q-010 |
| R-004 | Scope breadth (11 exercise types, graph, exports, MCP, sync) leads to shallow or inconsistent implementation by agents. | H | M | Contract-first specs, small tasks with explicit acceptance criteria, phased roadmap with owner-approved allocation. | B§22 |
| R-005 | Unvalidated merges or history rewrites on `develop`/`main`. | L | H | Rulesets (D-008): PR required, required checks up to date, no force push/deletion; admin bypass via PR only. Residual: gap until required checks are configured by the CI-skeleton task. | D-008 |
| R-006 | Prompt injection through stored content returned to Axiom via MCP. | M | M | Treat returned content as data; structured outputs; least-privilege scopes; audit; revision recovery. | NFR-SEC-011 |
| R-007 | A faulty or compromised agent corrupts large parts of the knowledge base. | M | H | Scoped credentials, optimistic concurrency, soft delete, full revision history, bulk-revert by credential/time window, backups. | T-011, Q-065 |
| R-008 | Supply-chain compromise through dependencies or GitHub Actions. | M | H | Lockfiles, pinned action SHAs, minimal permissions, dependency and image scanning, provenance. | NFR-SEC-007, PRC-CI-010 |
| R-009 | OIDC provider outage locks the user out of the web app. | L | M | Q-046 break-glass decision; mobile study continues offline regardless. | FR-AUTH-006 |
| R-010 | Dependency churn over a multi-year lifetime. | H | M | Conservative stack, few dependencies, renovation policy, test coverage. | NFR-MAINT-001 |
| R-011 | PDF export toolchain (e.g. headless browser) adds weight and attack surface. | M | M | Evaluate lighter engines (Q-054); sandbox; no remote resource loading. | FR-EXP-* |
| R-012 | CI capacity/duration: two native architecture builds plus full validation per push; concurrent agent PRs queue runners. (Cost no longer a factor: public repo, standard runners free.) | M | L | Caching, path-filtered jobs, cancel superseded PR runs, parallel per-arch jobs. | D-010 |
| R-013 | Mastery indicators overstate knowledge and mislead the user. | M | M | Label as estimates, show evidence and confidence, separate dimensions. | FR-ENG-005 |
| R-014 | Backup gaps lose years of learning history. | L | H | Documented, automated, tested restore; include media; verify periodically. | NFR-BAK-001 |
| R-015 | Task status diverges between Hermes Kanban and GitHub Issues/Milestones. | M | L | D-002: Kanban authoritative; Issues closed only via merged PRs; sync rules in `PROJECT_MANAGEMENT.md`. | T-002, D-002 |
| R-016 | Public repository: untrusted issue/PR/comment content could steer agents that read GitHub (prompt injection), and fork PRs could abuse workflows. | M | H | Agents take instructions only from Kanban cards and the owner (D-002); treat GitHub text as data; fork-PR workflow approval; no `pull_request_target` with PR code; least-privilege tokens (Area 7, SECURITY). | D-006 |
| R-017 | Single-factor password login (D-036) is vulnerable to credential theft/phishing if Noetelia becomes reachable beyond the private network. | L | H | Private-network deployment; NIST/OWASP password baseline; throttling; audit; add second factor or OIDC before wider exposure. | D-036 |
| R-018 | PostgreSQL major-version upgrade (18 → 19+) in a Docker deployment risks data loss or downtime if done ad hoc. | M | H | Documented and CI-tested upgrade procedure (dump/restore or pg_upgrade), pre-upgrade backup, release notes flag; schedule before 18 EOL (2030-11). | D-042 |
