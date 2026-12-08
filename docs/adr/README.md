# Architecture Decision Records

ADRs record **owner-approved** architecture decisions (format: lightweight Nygard/MADR style).
Proposals are discussed in `../OPEN_QUESTIONS.md` and `../TECHNOLOGY_EVALUATION.md` first.

- File name: `NNNN-short-title.md` (four digits, never reused).
- Status values: `Accepted`, `Superseded by ADR-NNNN`, `Deprecated`. (A `Proposed` ADR may exist
  only on a planning branch while under discussion and must not be cited as a decision.)
- Every ADR references its `D-nnn` entry in `../DECISION_LOG.md` and affected requirement IDs.

Template: [`0000-template.md`](0000-template.md).

| ADR | Title | Status |
|---|---|---|
| [0001](0001-article-content-format.md) | Article content format — constrained Noetelia Markdown with normalized AST | Accepted |
| [0002](0002-scheduling-foundation.md) | Scheduling foundation — event-sourced review history, FSRS-6 pinned | Accepted |
| [0003](0003-sync-architecture.md) | Offline sync architecture — custom change-log pull and idempotent event push | Accepted |
| [0004](0004-backend-stack.md) | Backend stack — TypeScript, Node.js 26 LTS, Fastify, modular monolith | Accepted |
| [0005](0005-citeproc-js-licence.md) | Use citeproc-js under AGPL-3.0-or-later for citation formatting | Accepted |
