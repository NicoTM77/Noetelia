# Git workflow

> **Status:** Draft. Branch roles are [Established] (B§19). Conventions below are **[Proposed]**
> pending Area 7 (Q-070…Q-079) and Q-001/Q-082.

## 1. Permanent branches [Established]

| Branch | Role | Receives |
|---|---|---|
| `main` | Stable releases only; every release tagged | Release PRs from `develop`; hotfix PRs (procedure: `RELEASE_MANAGEMENT.md`) |
| `develop` | Integration; source of `:dev` images | Task/docs PRs; back-merges from `main` |

## 2. Task branches [Established + Proposed naming]

- Created from up-to-date `origin/develop`; PR targets `develop`; never `main`.
- [Proposed] Naming: `<type>/<card-id>-<short-slug>`, e.g. `feat/t_1a2b3c4d-article-sections`,
  `docs/planning-foundation`. Types: `feat`, `fix`, `docs`, `test`, `ci`, `chore`, `refactor`.
- [Proposed] Commits follow Conventional Commits (`feat(api): …`); the card ID appears in the PR body.
- [Proposed] One worktree per task under an ignored directory (e.g. `.worktrees/<card-id>`) or the
  Hermes-managed worktree location, so concurrent agents never share a working directory.

## 3. Planning documentation workflow [Proposed]

- Planning happens on `docs/*` branches from `develop`, merged into `develop` by PR after owner
  review of the batch. Unfinished documents are marked *Draft*; nothing goes to `main` outside a release.
- Current planning branch: `docs/planning-foundation`.

## 4. To be decided

Merge strategy per target branch (Q-079), the list of required checks (Area 7), review
responsibilities and merge actor (Q-082), branch cleanup, PR template, release/hotfix flow
(Q-071, Q-077).

## 5. Branch enforcement (D-008)

**[Approved]** Rulesets (owner-applied, see §6):

| Rule | `develop` | `main` |
|---|---|---|
| Require pull request | Yes, 0 approvals | Yes, 0 approvals |
| Require status checks, branch up to date | Yes (check list added by the CI-skeleton task) | Yes, plus source-branch check (`develop` or `hotfix/*`) |
| Block force pushes | Yes | Yes |
| Restrict deletions | Yes | Yes |
| Bypass | Repository admin, pull requests only; agent App: none | Same |

**Merge rule:** a PR may be merged only when every required check has passed on its current
head; the ruleset enforces this once required checks are configured. Until the CI skeleton
exists (planning phase), the merge rule is procedural for documentation PRs.

D-001 (private, unprotected) is superseded; its limitation table no longer applies.

## 6. Owner-applied repository settings checklist (D-005)

The agent App has no administration permission. Nico applies these settings manually; agents
may only propose checklist changes via PR. Agents verify the read-visible settings with
`gh repo view --json …` and report deviations.

| ID | Setting | Target | Status |
|---|---|---|---|
| S-01 | Default branch | `develop` | **[Approved, D-005]** — owner action pending; do **before** S-10/S-11 |
| S-10 | Ruleset `develop` | Per §5 (structural rules first; required checks added by CI-skeleton task) | **[Approved, D-008]** — owner action pending |
| S-11 | Ruleset `main` | Per §5 | **[Approved, D-008]** — owner action pending |
| S-12 | GHCR package visibility | Public (after the first `:dev` publication creates the package) | **[Approved, D-009]** — owner action pending |
| S-13 | Immutable releases | Enabled (release tags and assets locked) | **[Approved, D-058]** — owner action pending |
| S-14 | Agent GitHub App permission | Workflows: Read and write (before implementation phase) | **[Approved, D-064]** — owner action pending |
| S-02 | Automatically delete head branches | On | [Proposed] |
| S-03 | Allowed merge methods | Squash and merge commit enabled; rebase disabled (D-057) | **[Approved, D-057]** — owner action pending |
| S-04 | Actions → Workflow permissions | Read repository contents (read-only default `GITHUB_TOKEN`); jobs request writes explicitly | [Proposed] |
| S-05 | Actions → Allow GitHub Actions to create and approve pull requests | Off | [Proposed] |
| S-06 | Dependabot alerts and security updates | On | [Proposed] |
| S-07 | Secret scanning / push protection | If available for private repos on the plan; otherwise CI secret scanner | [Open — verify availability] |
| S-08 | Actions spending limit / budget | Per Area 7 (R-012) | [Open] |
| S-09 | Allowed actions policy (restrict to GitHub-owned + pinned, selected third-party actions) | Per Area 7 | [Open — verify availability] |
