# UX requirements

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Web information architecture, reading UX with progressive detail, session UX, remediation, dashboard, graph UX, editor, accessibility and responsive behavior.

**Requirements in scope:** FR-WEB-*, FR-DASH-*, FR-REM-001, FR-GRAPH-*, FR-KB-007…009, FR-LIFE-002/005, NFR-ACC-001, NFR-UX-001, NFR-PERF-002.

## 1. Application frame and navigation

The web client is a React 19 single-page application built with Vite, TanStack Router and Query, React Aria Components, Tailwind CSS, CodeMirror 6 and KaTeX. Serve built assets from the application server on the same origin; no CORS requirement. No SSR or web offline/PWA in v1. **[Approved, D-041]**

Provide persistent primary navigation to Library, Study, Dashboard, Knowledge graph, Maintenance, Trash and Settings. Provide contextual links from article/objective/exercise views to related content, prerequisites, provenance and history. **[Proposed]** exact menu grouping, labels and URL paths.

Key areas and requirements:

| Screen | User-visible behavior and traceability |
|---|---|
| Library/folders | Browse hierarchical folders and descendants; show home folder and marked cross-listings; filter/search by folders, tags, relationships and reading state; provide article list and creation/open actions (FR-ORG-001…007; D-017/018). |
| Article reading | Render normalized AST with shared renderer; switch article TL;DR/section summaries and full details; navigate nested sections and citations; show provenance coverage; display reading state and explicit completion controls; opening changes section to in-progress, completion is explicit; mastery remains separate (FR-KB-007/008, FR-LIFE-002/005; D-012…015, D-024). |
| Editor | Noetelia Markdown source editor with live AST preview matching reading mode; inline server validation errors; section outline with stable IDs hidden; assistive pickers for internal links, sources/citations, claims, media and directives; save requires change class/reason semantics and material-change dry-run/confirmation where needed (D-019, D-051; FR-KB-*, FR-REV-*). WYSIWYG is not initial scope. |
| Study session | Configure scope, eligibility, priority, limit and practice-only mode; explain dormant-objective activation choice; show progress, answer reveal/evaluation, self-assessment anchors, feedback, and remediation; preserve omitted candidates; allow save/reuse configurations (FR-SES-001…010, FR-REM-001; D-022…025). |
| Dashboard/mastery | Show due/overdue, recommendations/workload, progress, retention/mastery estimates, changed-to-relearn list, reading/path progress and prerequisite gaps; label estimates and show basis; dimensions without representations say “not assessed”; separate coverage and retention, no blended score (FR-DASH-001…004; D-027, D-030/031). No streaks, points, leaderboards, punitive missed-day messaging. |
| Graph | Bounded neighborhood around selected entity, filters, incremental expansion, mastery and relationship styling; prerequisite tree with gaps, path view, optional backlinks. Always provide equivalent structured list/tree view with same filters (FR-GRAPH-001…007; D-018, D-031, D-046). |
| Maintenance queue | Paginated queue for overdue verification, open feedback flags and broken source links; order by overdue degree × importance of dependent objectives × active learning; enable verify/resolve actions and access recent changes (FR-MAINT-001…010; D-050). |
| Recent changes | Filter by principal, change class and period; show revision diff and affected objectives; one-click revert creates restoring revision and voids associated `content_changed` events; no agent approval workflow (D-051). |
| Trash | List soft-deleted items, restore with relationships; purge is owner-admin only and confirmatory; no default auto-empty (D-053, D-038). |
| Devices and tokens | Devices page lists, renames and revokes devices; tokens page supports owner-issued, named/scoped agent tokens, optional expiry, one-time secret display and revocation. Never expose stored token values or permit agents to mint tokens (D-034/035/038). |
| Settings | Learning target retention by importance, max interval, daily new-objective cap, self-assessment mode, language and saved-session settings as authorized; explain retroactive scheduling effects for target/max changes (D-022…024). **[Proposed]** screen grouping and confirmation copy. |

## 2. Reading, objective, and exercise interaction

Article and section reading supports progressive detail and stable section navigation. In-progress begins on open; completion is always explicit at section or whole-article scope; article reading state derives from sections. Reading state is independent of mastery. **[Approved, D-013, D-024]**

Objective views show importance (not difficulty), conceptual complexity, personal difficulty evidence, current retention, memory durability, mastery level, dimension evidence and available representations. Make estimates and their evidence basis explicit; “understanding” is not assessed absent application-format evidence. **[Approved, D-021, D-022, D-027]**

Exercise controls follow `EXERCISE_ENGINE.md`: no free-text answers except numeric input; keyboard and screen-reader alternatives for every type; no drag-only operations; expose answer, explanation, citations, article sections and prerequisites after response. **[Approved, D-028, D-067]**

## 3. Session composition and feedback

Expose defaults for daily review, smart time-budget review, all due reviews, practice of a topic/article, and custom sessions. A configuration controls scope, eligibility, priority strategy, cap/time/unlimited, and practice-only flag. **[Approved, D-017, D-023…025]**

When a session includes dormant objectives, ask whether to activate them (scheduling applies) or include practice-only. By default counted reviews update the scheduler even if early/out of schedule; one scheduling-relevant attempt per objective per session except learning/relearning steps; further attempts are practice. Practice-only events do not change scheduling; failed objectives can be explicitly marked for relearning at session end. **[Approved, D-025]**

For time/cap limits, omitted objectives stay eligible. Communicate estimates without guilt or streak pressure. Deterministic cross-client results are required (NFR-CONS-001); the exact seed/PRNG contract remains **[Proposed; T-006]** and must be approved before session conformance can be accepted. Do not treat the unresolved contract as permission for divergent random ordering.

## 4. Dashboard and graph semantics

Dashboard includes due and overdue objectives, suggested sessions, estimated workload, progress by topic/discipline, mastery/retention, near mastery, at-risk and frequently failed objectives, recognition/recall/application evidence, reading and learning-path progress, long-term development and prerequisite gaps. **[Approved, D-027, D-031]**

At article/folder/discipline/path scope show coverage, mean retention over active objectives, mastery-level distribution and importance breakdown independently. Avoid a single combined score. Use progress meters and completion/mastery visualizations only; prohibit streaks, XP, achievement hunting, leaderboards, artificial rewards and punitive missed-day mechanisms. **[Approved, D-027; FR-DASH-003/004]**

Graph default requests bounded neighborhoods: selected node, default depth 1–2, node limit default 150, relationship/folder/tag/mastery/entity filters, incremental expansion. Styling may use mastery color, importance size and relationship edge types. Provide equivalent list/tree view with identical filters and direct navigation. **[Approved, D-046]**

## 5. Accessibility, responsiveness, and localization

Conform to WCAG 2.2 AA throughout web UI. **[Approved, D-067]** Requirements include complete keyboard operation, visible focus, logical focus order, semantic headings/landmarks, labeled controls, accessible validation and status announcements, sufficient contrast, zoom/reflow, and non-color-only encoding. Graph and complex exercises require equivalent structured alternatives; media follows D-016 alt-text requirements. Run automated axe checks in CI and manual keyboard/screen-reader audit in the 0.8 milestone. **[Approved, D-028, D-046, D-067]**

**[Specified: BR-20]** Theme: Light, Dark and System. System follows the operating system live and needs no script; Light and Dark are stored locally and applied before the first paint by a same-origin blocking script (no flash, no inline code), with a safe fallback to System when storage is unavailable (`SECURITY.md` §4.3.5). Editor colours use the same shared tokens, so a theme change injects no style.

Responsive behavior is required for desktop, tablet and phone-sized browsers. **[Approved, NFR-UX-001]** **[Proposed]** Specific breakpoints, minimum target sizes and layout thresholds; these must be selected without weakening WCAG conformance.

Externalize UI strings and deliver English UI first; make UI i18n-ready. German UI follows after 1.0. Content languages include German and English, extensible by configuration; content language is independent from UI locale. **[Approved, D-041, D-043, D-067]**

## 6. Performance and interaction feedback

At design volume and reference hardware, server-side p95 targets: article load and answer submission <200 ms; search <300 ms; session start <1 s. Typical one-day sync delta <2 s and initial content without media <60 s on LAN. **[Approved, D-066]** UI must provide perceivable loading/progress and preserve user input during recoverable failures. **[Proposed]** exact browser-side timing budgets, skeleton behavior and retry copy; do not present server targets as guaranteed end-to-end rendering times.

## 7. Acceptance checks

- Route and keyboard-only coverage for all key screens; no keyboard traps; visible focus and announcements validated in manual accessibility audit (NFR-ACC-001, D-067).
- Automated axe CI checks plus manual screen-reader audit; verify graph list/tree parity and non-drag exercise alternatives (D-028, D-046, D-067).
- Functional flows: read and complete section; activate objective; edit/save with live preview and validation; conduct counted and practice-only sessions; remediate failed review; inspect mastery and evidence; graph-expand/filter; resolve maintenance item; review/revert change; restore trash item; revoke device/token (FR-WEB-001, FR-LIFE-*, FR-SES-*, FR-MAINT-*, FR-REV-*).
- Verify dashboard labels uncertainty and “not assessed”; no single blended aggregate, streaks, points or punitive missed-day UX (D-027; FR-DASH-003/004).
- Load test performance targets at D-066 design volume in roadmap milestone 0.8; browser timing separately reported from server p95.


> **[Approved, D-078]** Breakpoints are content-driven, tested at 360/768/1024/1440 px plus 200 %/400 % zoom. Browser budgets (p75, throttled mobile, CI): LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1; initial JS ≤ 250 KB gzip with lazy graph/editor; session feedback ≤ 300 ms p95, next item ≤ 100 ms (prefetched).

> **[Proposed, card v0.2-3]** The v0.2.0 knowledge screens (shell, Library, reading, editor with live
> preview, search, revisions, Trash), their loading/empty/error/keyboard states, the Light/Dark/System
> theme with shared semantic tokens and the contrast checks are designed in
> [design/knowledge-ui/README.md](design/knowledge-ui/README.md); per-screen data needs for the REST
> contract are in [design/knowledge-ui/DATA_NEEDS.md](design/knowledge-ui/DATA_NEEDS.md). They refine
> this document's proposals and become requirements only when approved.

## Open points for owner review

- **[Proposed]** Navigation taxonomy, route naming, settings grouping and confirmation wording.
- **[Proposed]** Responsive breakpoints, minimum interactive target sizes and browser-side loading/retry presentation.
- **[Proposed]** Final layout and evidence presentation for objective details and session progress.

## Inconsistencies and gaps

- Initial placeholders listed blocking questions Q-017/Q-092/Q-093 as unresolved, but they are decided by D-019, D-067; this document uses those decisions.
- NFR-UX-001 establishes responsive design but has no numeric breakpoints or device-specific layouts; none are invented here.
- D-066 defines server-side p95 targets, not browser render/interaction budgets; UI acceptance keeps the distinction explicit.
- D-041 specifies the stack and locale posture, while this UX document deliberately leaves detailed navigation and component behavior proposed where no decision establishes it.
