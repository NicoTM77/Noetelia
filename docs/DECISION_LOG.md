# Decision log

> **Status:** Living. Only **owner-approved** decisions are recorded here. Proposals live in
> `OPEN_QUESTIONS.md` and the relevant specification. Architecture-significant decisions also
> receive an ADR in `adr/`.

Format: `D-nnn` · date · decision · rationale/alternatives (short) · affected requirements/docs · ADR.

## Baseline (from the brief)

The constraints `CON-001`…`CON-012` in `PROJECT_SCOPE.md` and all `[Established]` requirements are
the owner's product brief (`source/ORIGINAL_BRIEF.md`, received 2026-12-08). They are not repeated
here; changing any of them requires a new entry below.

## Decisions

### D-001 · 2026-12-08 · Repository stays private without server-side branch protection

- **Decision:** `NicoTM77/Noetelia` remains a private repository on the current (free) GitHub
  plan for now. Branch protection/rulesets are therefore unavailable. A pull request may be
  merged when **all** required CI checks have passed on the PR's exact head commit. The resulting
  limitations must be documented (see `GIT_WORKFLOW.md` §5).
- **Alternatives rejected for now:** GitHub Pro (cost), public repository (visibility).
- **Consequence:** PRC-CI-003 ("configured to prevent unvalidated merges") is satisfied only by
  procedure and by publication gating, not by server-side enforcement. This is an accepted
  limitation (T-001, R-005). Revisit when the repository becomes public or the plan changes.
- **Open follow-ups:** who may perform merges (Q-082); package visibility (Q-003).
- **Affects:** PRC-CI-003, PRC-GIT-003/004, `GIT_WORKFLOW.md`, `CI_CD.md`.

### D-002 · 2026-12-08 · No GitHub Project; Kanban authoritative, Issues + Milestones for overview

- **Clarification:** The "GitHub Project" referenced in B§1.1/§22 is the repository
  `NicoTM77/Noetelia` itself; no separate GitHub Projects (v2) board exists.
- **Decision:** No GitHub Project is used initially. Hermes Kanban is authoritative for task
  execution state. GitHub Issues and Milestones (repository features the agent App can manage)
  provide the GitHub-side overview. If a Project is added later, it is a passive view fed only by
  GitHub's built-in workflows (auto-add, item closed → Done, PR merged → Done) and is never
  written by agents.
- **Reason:** GitHub Apps can only be granted Projects access for organization-owned projects;
  user-owned Projects require a user personal access token (GitHub Docs, "Automating Projects
  using Actions"). A classic PAT with `project`+`repo` scope would give agents access to all of
  the owner's repositories under the owner's identity — disproportionate (CON-008).
- **Rejected:** classic PAT for agents; moving to a GitHub organization.
- **Affects:** PRC-PM-001, `PROJECT_MANAGEMENT.md`, T-002, R-015, Q-080, Q-083.

### D-003 · 2026-12-08 · Private GHCR image; host pulls with a read:packages-only token

- **Decision:** The Noetelia container image on GHCR is **private** (default for a package from a
  private repository) and inherits access from the repository. The deployment host authenticates
  to `ghcr.io` with a **classic PAT limited to `read:packages`** (an existing host GHCR login may
  be reused if its scope is limited accordingly). CI publishes with the workflow `GITHUB_TOKEN`
  (`packages: write`); no stored registry secret.
- **Reason:** Consistent with D-001; making a package public is irreversible and would
  effectively publish the built application. GHCR supports only classic PATs for external auth.
- **Follow-up (owner action):** confirm the host token carries no scopes beyond
  `read:packages` (e.g. not `repo`); replace it if it does. Documented in `DEPLOYMENT.md`.
- **Affects:** CON-006, PRC-CI-010, NFR-SEC-008, `DEPLOYMENT.md`, `CI_CD.md`.

### D-004 · 2026-12-08 · Publish linux/amd64 images only

- **Decision:** Published images target `linux/amd64` only (the owner's deployment host is x86-64).
  Dockerfiles and build scripts must remain architecture-neutral (no architecture-specific
  binaries or download URLs without a per-architecture mapping). Adding `linux/arm64` later
  requires an ADR and should use a native arm64 runner, not emulation.
- **Reason:** Private-repository Actions budget on the free plan is $12/month included compute
  (≈2,000 standard Linux minutes; GitHub Docs, checked 2026-12-08). Multi-architecture builds
  would roughly double build cost without a current consumer; Apple-Silicon local use works via
  emulation.
- **Affects:** PRC-CI-010, `CI_CD.md`, `DEPLOYMENT.md`, R-012.

### D-005 · 2026-12-08 · Owner-applied repository settings; default branch `develop`

- **Decision (a):** The agent GitHub App keeps **no** `administration` permission. Repository
  settings are applied by Nico from the owner checklist in `GIT_WORKFLOW.md` §6; agents propose
  changes to the checklist via PR, never apply them.
- **Decision (b):** The repository default branch becomes **`develop`**.
- **Reason:** (a) An agent able to change settings could weaken the controls that compensate
  for missing branch protection (D-001). (b) GitHub closes linked issues and honours closing
  keywords only for PRs merged into the default branch (GitHub Docs, "Linking a pull request to
  an issue"); task PRs target `develop`, so D-002's "merged PR closes the issue" requires it.
  It also makes `develop` the default PR and Dependabot target, reducing mis-targeted PRs to
  `main` in the absence of protection.
- **Consequence:** Repository landing page and fresh clones show `develop`. Release PRs into
  `main` do not auto-close issues (issues are already closed on merge into `develop`).
- **Owner action:** change the default branch (checklist item S-01).
- **Affects:** PRC-GIT-003/004, PRC-PM-001, D-002, `GIT_WORKFLOW.md`, `PROJECT_MANAGEMENT.md`.
