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

## 5. Enforcement limitations (D-001)

**[Approved]** The repository is private on a GitHub plan without branch protection or rulesets.
Consequences, stated explicitly:

| Not enforceable by GitHub | Effect |
|---|---|
| Required pull requests | Anyone with write access (including the agent GitHub App) *can* push directly to `develop`/`main`. |
| Required status checks | A PR *can* be merged while checks are failing or pending. |
| Force-push / deletion protection | `develop`/`main` history *can* be rewritten or the branches deleted. |
| Required reviews | Not available; review is procedural. |

**Merge rule [Approved]:** a PR may be merged only when every required check has passed on the
PR's exact current head commit. Merging with failing, pending or missing checks is prohibited.

**Compensating controls [Proposed — to be specified in `CI_CD.md`]:**

1. *Procedural:* `AGENTS.md` prohibits direct pushes to `develop`/`main`; the merging actor must
   verify `gh pr checks` against the exact head SHA immediately before merging.
2. *Publication gating:* the `develop`/`main` publication workflows re-run the full validation
   themselves and publish nothing if it fails — an unvalidated merge can never become an image.
3. *Provenance check:* on every push to `develop`/`main`, a workflow job verifies that the pushed
   commit belongs to a merged PR (and, for `main`, a release PR from `develop` or a hotfix PR) and
   that the push was not forced; otherwise it fails, blocks publication and makes the violation
   visible.
4. *Detection:* force pushes and direct pushes surface as failed workflow runs.

These controls **detect and contain**; they do not **prevent** a bad merge. Revisit D-001 if
the repository becomes public or moves to a plan with rulesets.

## 6. Owner-applied repository settings checklist (D-005)

The agent App has no administration permission. Nico applies these settings manually; agents
may only propose checklist changes via PR. Agents verify the read-visible settings with
`gh repo view --json …` and report deviations.

| ID | Setting | Target | Status |
|---|---|---|---|
| S-01 | Default branch | `develop` | **[Approved, D-005]** — owner action pending |
| S-02 | Automatically delete head branches | On | [Proposed] |
| S-03 | Allowed merge methods | Per Q-079 | [Open] |
| S-04 | Actions → Workflow permissions | Read repository contents (read-only default `GITHUB_TOKEN`); jobs request writes explicitly | [Proposed] |
| S-05 | Actions → Allow GitHub Actions to create and approve pull requests | Off | [Proposed] |
| S-06 | Dependabot alerts and security updates | On | [Proposed] |
| S-07 | Secret scanning / push protection | If available for private repos on the plan; otherwise CI secret scanner | [Open — verify availability] |
| S-08 | Actions spending limit / budget | Per Area 7 (R-012) | [Open] |
| S-09 | Allowed actions policy (restrict to GitHub-owned + pinned, selected third-party actions) | Per Area 7 | [Open — verify availability] |
