# Git workflow

> **Status:** Draft. Branch roles are [Established] (B§19). Approved delivery and review policy
> is D-008, D-057/D-058 and D-061; naming, cleanup and other explicitly marked proposals remain open.

## 1. Permanent branches [Established]

| Branch | Role | Receives |
|---|---|---|
| `main` | Stable releases only; every release tagged | Release PRs from `develop`; hotfix PRs (procedure: `RELEASE_MANAGEMENT.md`) |
| `develop` | Integration; source of `:dev` images; approved default branch (D-005, S-01) | Task/docs PRs; back-merges from `main` |

## 2. Task branches [Established + Proposed naming]

- Created from up-to-date `origin/develop`; PR targets `develop`; never `main`.
- [Proposed] Naming: `<type>/<card-id>-<short-slug>`, e.g. `feat/t_1a2b3c4d-article-sections`,
  `docs/planning-foundation`. Types: `feat`, `fix`, `docs`, `test`, `ci`, `chore`, `refactor`.
- [Proposed] Commits follow Conventional Commits (`feat(api): …`); the card ID appears in the PR body.
- **[Approved, D-057]** Task PRs to `develop` use **squash**, one commit per Kanban task with the
  task ID in the title. Release, hotfix and back-merge PRs use **merge commits**, not squash/rebase.
- **[Approved, D-063]** Contributions require DCO `Signed-off-by`, checked in CI; inbound =
  outbound licensing (AGPL-3.0-or-later; Apache-2.0 for `spec/`), no CLA.
- [Proposed] One worktree per task under an ignored directory (e.g. `.worktrees/<card-id>`) or the
  Hermes-managed worktree location, so concurrent agents never share a working directory.

## 3. Planning documentation workflow [Proposed]

- Planning happens on `docs/*` branches from `develop`, merged into `develop` by PR after owner
  review of the batch. Unfinished documents are marked *Draft*; nothing goes to `main` outside a release.
- Current planning branch: `docs/planning-foundation`. Planning does not authorize implementation
  or implementation-task/board creation (CON-012, D-060).

## 4. Release flow and remaining conventions

**[Approved, D-057]** The owner decides readiness and version. A release-preparation PR to
`develop` bumps the authoritative root `package.json` version and finalizes the changelog;
then the owner merges the release PR `develop` → `main`. The `main` pipeline validates,
checks existing version tags/images against the commit, natively builds and smoke-tests both
architectures, publishes `X.Y.Z` + `latest`, creates `vX.Y.Z` and a GitHub Release, then opens a
back-merge PR `main` → `develop`. Same-commit retries are idempotent; different-commit reuse of
a released version fails. Tag events never publish. Hotfixes branch as `hotfix/X.Y.Z` from
`main`, bump the patch version, target `main` and follow the same pipeline/back-merge procedure.
Details, SemVer policy and failure handling belong to `RELEASE_MANAGEMENT.md`; CI owns the
publication safeguards in `CI_CD.md` (D-058).

Still open: approval of proposed branch/commit naming and worktree location; branch cleanup;
PR template; exact required check names after the CI skeleton exists; ordinary task/back-merge
merge actor (D-061 defines review, D-057 reserves release merges to the owner).

## 5. Branch enforcement and review (D-008, D-061)

The repository is **public** (D-006). **[Approved]** Owner-applied rulesets (see §6):

| Rule | `develop` | `main` |
|---|---|---|
| Require pull request | Yes, 0 general approvals | Yes, 0 general approvals; D-061 fallback below |
| Require status checks, branch up to date | Yes (check list added after CI skeleton reports them) | Yes, plus source-branch check (`develop` or `hotfix/*`) |
| Require review from Code Owners | Sensitive paths below; verify enforcement with 0 general approvals | Same; fallback: 1 required approval on `main` only |
| Block force pushes | Yes | Yes |
| Restrict deletions | Yes | Yes |
| Bypass | Repository admin, pull requests only, emergencies; agent App: none | Same |

**[Approved, D-061]** Every PR receives a `reviewer`-agent review in Kanban before merge.
Owner approval via CODEOWNERS is required for `.github/workflows/**`, `CODEOWNERS`, `LICENSE`,
`spec/LICENSE`, `AGENTS.md`, `spec/openapi/scope-matrix.json` and authentication/authorization
modules (the blanket `spec/**` entry of D-061 is suspended before the v1 contract freeze, see
below). The exact module paths must be covered when implemented; a generic approval count is not
evidence that these paths are protected. Release PRs are merged by the owner (D-057).

**[Approved, D-087] Bounded pre-v1 `spec/` policy.** The blanket `/spec/` entry of `CODEOWNERS`
is removed until the v1 contract freeze; the step in `RELEASE_MANAGEMENT.md` §3 restores it.
Until then:

- A **routine, compatible** spec change (additive, clarifying or corrective, with no effect on
  authorization, security or data exposure) may land together with its implementation and tests
  in one PR, with the independent `reviewer`-agent review and every required CI check on the
  exact head. The PR body states why the change is routine and compatible.
- These are **never routine** and keep the owner's explicit approval: authorization/scope
  changes (`spec/openapi/scope-matrix.json` is enforced by `CODEOWNERS`), security-sensitive
  changes, data exposure, breaking changes to a published contract, and `spec/LICENSE` (enforced
  by `CODEOWNERS`). Outside the two enforced paths this is a **procedural** gate: the PR requests
  the owner's review, the reviewer agent verifies the classification and blocks the merge until
  the owner has approved, and an author never classifies a doubtful change as routine. There is
  no blanket exception for security or compatibility changes.
- The specification cards of D-079 for new contract areas (sync, MCP wire conventions,
  merge/unmerge/revert, security profiles) keep their owner approval before the dependent
  implementation starts; D-087 does not replace them.
- Branch rulesets, required checks and the reviewer-agent requirement are unchanged.

**Code-owner enforcement on `develop` — verified 2026-12-08 (BR-15, D-078):** with 0 general
approvals, a test PR touching a CODEOWNERS path (`spec/`, then a blanket entry; see D-087) was `mergeStateStatus: BLOCKED` with
the owner auto-requested as reviewer, while a test PR touching only an ordinary path was
`CLEAN` (evidence on issue #5; both closed unmerged). Verification on `main` remains open: it is
only possible once CODEOWNERS reaches `main` with the v0.1.0 release and is part of the release
checklist. If it does not work there, D-061 specifies 1 required approval on `main` only as
fallback; any remaining sensitive-path enforcement gap must be reported, not silently treated
as resolved. The planning-phase review path also needs reconciliation
because D-061 says every PR is reviewed in Kanban while D-060 defers board creation.

**Merge rule:** every required check must pass on the current, up-to-date PR head and the
required reviews must be complete. Before CI checks exist/report, do not configure nonexistent
required checks. Structural rulesets are activated first; the exact check list is added with
the CI skeleton. Documentation review is not evidence of implemented CI enforcement.
Publication workflows independently re-validate before publishing (D-008/D-058).

D-001 (private, unprotected) is superseded. This document records approved targets, not proof
that any owner setting has been applied.

## 6. Owner-applied repository settings checklist (D-005)

The agent App has no administration permission. Nico applies these settings manually; agents
may only propose checklist changes via PR. Read-visible checks may report deviations but must
not be confused with permission to apply settings. All pending/unverified items are retained
below; an older observation is not completion evidence.

| ID | Setting | Target | Status |
|---|---|---|---|
| S-01 | Default branch | `develop`; do before S-10/S-11 | **[Approved, D-005]** — applied; verified via API 2026-12-08 |
| S-10 | Ruleset `develop` | Per §5, including code-owner review verification; structural rules first, reported checks later | **[Approved, D-008/D-061]** — applied, verified via API 2026-12-08: PR required, 0 approvals, code-owner review on, thread resolution on, deletion and force-push blocked, merge methods squash+merge. `.github/CODEOWNERS` added by card v0.1-3 (PR #14, issue #5); code-owner enforcement with 0 approvals verified on `develop` 2026-12-08 by two test PRs (sensitive path `BLOCKED`, ordinary path `CLEAN`; evidence on issue #5; BR-15, D-078). CI reports the required check names listed in `CI_CD.md` §2.1 since card v0.1-2 (issue #4). Pending (owner): add them as required status checks, then re-verify code-owner enforcement with the checks configured (card v0.1-2 comments the result on issue #5). Bypass list not visible to the agent. |
| S-11 | Ruleset `main` | Per §5, including source check and code-owner review / `main`-only approval fallback | **[Approved, D-008/D-061]** — applied, verified via API 2026-12-08: as `develop`, merge method merge-commit only. CI reports the required check names (incl. `Source branch`) listed in `CI_CD.md` §2.1 since card v0.1-2. Pending (owner): add them as required status checks; code-owner test on `main` (BR-15), possible only after CODEOWNERS reaches `main` with v0.1.0 (release checklist). |
| S-12 | GHCR package visibility | Public after first publication creates the package (new packages start private) | **[Approved, D-009]** — owner action pending; sequenced after first publication |
| S-13 | Immutable releases | Enabled (release tags and assets locked) | **[Approved, D-058]** — owner reports applied (2026-12-08); not readable by the agent App (HTTP 403) |
| S-14 | Agent GitHub App permission | Workflows: Read and write before implementation | **[Approved, D-064]** — owner reports applied (2026-12-08); not observable via API — confirmed by the first workflow-file push (v0.1.0) |
| S-02 | Automatically delete head branches | On for temporary branches; permanent `main`/`develop` remain protected | Owner applied (on); verified via API 2026-12-08 |
| S-03 | Allowed merge methods | Squash and merge commit enabled; rebase disabled; per-PR use per §2 | **[Approved, D-057]** — applied; verified via API 2026-12-08 |
| S-04 | Actions → Workflow permissions | Read-only repository default; workflows use `permissions: {}` with explicit per-job grants (D-058) | [Proposed repository setting] — owner choice pending |
| S-05 | Actions → Allow GitHub Actions to create and approve pull requests | Earlier proposal: Off. Reconcile with automated back-merge PR creation (D-057) and the chosen automation credential; no automatic approvals authorized | [Open] — automation identity/trigger and setting need resolution; do not silently enable |
| S-06 | Dependabot alerts and security updates | On | [Proposed] — owner choice pending |
| S-07 | Secret scanning / push protection | Verify and select public-repository settings; do not retain the obsolete private-repository availability assumption | [Open] — owner verification/choice pending |
| S-08 | Actions spending limit / budget | Standard public-repository native runners are the approved basis (D-010); any paid-runner/storage budget remains an owner choice | [Open] — no numeric budget approved |
| S-09 | Allowed actions policy | All actions full-SHA-pinned (D-058); owner chooses repository allow-list for GitHub-owned and selected third-party actions | [Open] — owner policy/availability verification pending |

**Private vulnerability reporting:** enabled; verified via API 2026-12-08 (BR-14).

> **[Approved, D-079]** Back-merge PRs are created by the agent GitHub App (triggers CI); no automated approvals; the agent merges ordinary task PRs after approved review and green required checks; release PRs to `main` are merged only by the owner. PR #1 is reviewed via the one-time BR-26 exception.
