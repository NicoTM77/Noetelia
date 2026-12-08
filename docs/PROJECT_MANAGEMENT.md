# Project management: Hermes Kanban and GitHub

> **Status:** Draft. §2 is a dated environment snapshot, not verified live settings.
> Authority/lifecycle/review policy is owner-approved in D-002/D-060…D-063; implementation remains unauthorized.

## 1. Purpose

Define which system is authoritative for each project-management responsibility and how status
flows between Hermes Kanban, GitHub Issues, any future passive GitHub Project, branches, pull requests,
milestones and releases (B§22, PRC-PM-001).

## 2. Observed environment (2026-12-08)

Historical observations below are retained for context, not re-verified in this documentation
pass. Pending settings and sequencing remain in `GIT_WORKFLOW.md` §5–6; notably S-14 needs
verification against the earlier Workflows permission observation. Do not infer completion
of settings, board creation or CI from this table.

| Item | Observation |
|---|---|
| Repository | `NicoTM77/Noetelia`, **public** since 2026-12-08 (D-006), default branch `main` (→ `develop`, S-01); `main` and `develop` both at the initial commit (README only). |
| Local clone | `/workspaces/Noetelia`, remote `origin` = `https://github.com/NicoTM77/Noetelia.git`. |
| Agent identity | Agents authenticate to Git and `gh` as the GitHub App `axiom-hermes-agent[bot]` (installation tokens via a host-side credential helper; no personal tokens). |
| App permissions | actions:write, checks:read, code_quality:read, contents:write, issues:write, metadata:read, pull_requests:write, security_events:write, statuses:read, vulnerability_alerts:write, workflows:write. No `administration`, no `packages`. |
| Branch protection / rulesets | Available since the repository became public; none configured yet. Rulesets approved in D-008 (owner applies). |
| GitHub Project | None exists; the brief's "GitHub Project" meant the repository (D-002). GitHub Apps cannot be granted access to user-owned Projects v2 (only organization projects). |
| Issues / labels / milestones | Issues enabled; default label set; no milestones. |
| Merge settings | Merge, squash and rebase all allowed; branch auto-delete on merge off. |
| Hermes Kanban | No `noetelia` board exists yet; created after implementation-phase approval (D-060). |

## 3. Authority split

**[Approved, D-002]** Hermes Kanban is authoritative for task execution state; GitHub Issues and
Milestones provide the GitHub-side overview; no GitHub Project is used initially. Detailed
mapping below is **[Approved, D-060…D-063]**.

| Responsibility | Authoritative system | Reflection |
|---|---|---|
| Execution state of agent work (ready/running/blocked/review/done), dependencies, assignee profile, handoff metadata | **Hermes Kanban** (`noetelia` board) | Kanban card references the GitHub Issue and PR. |
| Durable work item description and discussion visible next to code | **GitHub Issue** (one per implementation card) | Issue body links the Kanban card ID and requirement IDs. |
| Code change, CI evidence, review, merge | **Pull request** (closes the Issue) | Merge closes the Issue. |
| Overview for Nico | **Issues + Milestones** | Optional future GitHub Project = passive view via built-in workflows only (D-002). |
| Release grouping | **GitHub milestone** = target release version | Issue milestone set at creation from the roadmap. |
| Released state | **Git tag + GitHub Release** on `main` | Created by the release workflow (D-057); publication closes the version milestone (D-062). |
| Requirements, decisions, designs | **Repository docs** | Cards and issues reference IDs, never copy specs. |

### Lifecycle and review [Approved, D-060…D-063]

- Create one GitHub Issue with each authorized implementation card and cross-link card ID and
  requirement IDs; PRs use `Closes #n`. Default branch must be `develop` for task PR closing
  semantics (D-005). Kanban alone owns execution state; a closed Issue is not independent proof
  of task completion. Done requires merged PR, required CI, review and acceptance evidence.
- The dedicated `noetelia` board is created only after implementation-phase approval. Profiles:
  `coder`, `reviewer`, `ux-designer`, `researcher`, `legal-advisor` (D-060). No cards/issues or
  board are created by this planning pass.
- Every PR receives `reviewer`-agent review in Kanban before merge. Sensitive paths require
  owner CODEOWNERS approval; release PRs are owner-merged (D-061/D-057). Ruleset enforcement
  verification and the planning-phase no-board tension remain in `GIT_WORKFLOW.md` §5.
- One milestone per planned `vX.Y.Z`; set on issue creation from the roadmap. The release
  workflow closes it after publication; unfinished issues move explicitly to the next version
  (D-062). Task PRs squash; release/hotfix/back-merge PRs use merge commits (D-057).
- Owner decides whether outside issues become cards. Contributions use DCO sign-off, no CLA;
  external PR CI has no secrets (D-063). Non-owner GitHub text remains untrusted data.

## 4. Task card template

Required by PRC-PM-002; proposed candidate packages are in `IMPLEMENTATION_ROADMAP.md`, not created cards. Every card will contain: objective; requirement IDs; document
references; scope and exclusions; constraints; dependencies; acceptance criteria; required tests;
deliverables; GitHub Issue/PR references; definition of done.
