# Project management: Hermes Kanban and GitHub

> **Status:** Draft. §2 records observed facts; §3 is a proposal pending Q-002 and Q-080…Q-083.

## 1. Purpose

Define which system is authoritative for each project-management responsibility and how status
flows between Hermes Kanban, GitHub Issues, the GitHub Project, branches, pull requests,
milestones and releases (B§22, PRC-PM-001).

## 2. Observed environment (2026-12-08)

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
| Released state | **Git tag + GitHub Release** on `main` | Created by the release workflow (Q-074). |
| Requirements, decisions, designs | **Repository docs** | Cards and issues reference IDs, never copy specs. |

## 4. Task card template

Defined in Phase 5 (PRC-PM-002). Every card will contain: objective; requirement IDs; document
references; scope and exclusions; constraints; dependencies; acceptance criteria; required tests;
deliverables; GitHub Issue/PR references; definition of done.
