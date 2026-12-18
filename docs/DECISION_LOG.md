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

> **Status: Superseded by D-008.**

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

> **Status: Superseded by D-009.**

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

> **Status: Superseded by D-010.**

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

### D-006 · 2026-12-08 · Repository becomes public; pre-publication history clean-up

- **Decision:** `NicoTM77/Noetelia` will be made **public** (owner action). Consequently D-001,
  D-003 and D-004 are **under revision** and a project licence is chosen now (Q-006a).
- **Pre-publication clean-up (performed 2026-12-08, owner-approved):** the initial commit was
  re-authored to the owner's GitHub no-reply address and `main`/`develop` force-pushed; the
  unmerged planning branch was scrubbed of host-specific infrastructure details and squashed into
  one commit. The original verbatim brief stays in the repository (public).
- **Accepted residual risk:** the pre-rewrite commits remain retrievable from GitHub by SHA and
  are linked from PR #1's force-push timeline event (GitHub retains unreachable objects; Support
  does not purge non-credential data). Exposure: owner's personal e-mail address and minor
  infrastructure details. Repository deletion/recreation was offered and declined.
- **Affects:** D-001, D-003, D-004, Q-006, `GIT_WORKFLOW.md`, `CI_CD.md`, `SECURITY.md`.

### D-007 · 2026-12-08 · Dependency licence policy for shipped components

- **Decision:** Components shipped in the application image or served to clients:
  permissive licences (MIT, BSD-2/3-Clause, Apache-2.0, ISC, 0BSD, Zlib) and MPL-2.0 are
  allowed; LGPL, GPL, AGPL, EPL, SSPL, BUSL/BSL, Elastic, Commons-Clause and other
  source-available licences require an approved ADR. Development-only tooling that is not
  distributed is unrestricted. CI enforces the policy with a licence check.
- **Contract artifacts** (OpenAPI, JSON Schemas, test vectors) must contain no third-party
  material that would prevent permissive licensing, so the external mobile app can embed them.
- **Affects:** NFR-MAINT-001, NFR-SEC-007, `TECHNOLOGY_EVALUATION.md`, `CI_CD.md`.

### D-008 · 2026-12-08 · Branch rulesets for `develop` and `main` (supersedes D-001)

- **Decision:** With the repository public (D-006), rulesets are enforced server-side:
  - **`develop` and `main`:** require a pull request before merging with **0 required
    approvals**; require status checks to pass with branches **up to date** before merging;
    block force pushes; restrict deletions. Bypass: **no** bypass for the agent App; repository
    admin may bypass **only via pull request** (emergency use, e.g. broken CI infrastructure).
  - **`main` source restriction:** rulesets cannot restrict PR source branches; a required CI
    check fails any PR into `main` whose head is not `develop` or `hotfix/*` (flow: Q-071).
- **Sequencing:** (1) change the default branch to `develop` (S-01) before activating rulesets,
  because blocked force pushes prevent default-branch changes without bypass; (2) activate
  rulesets with structural rules only; (3) the CI-skeleton implementation task adds its check
  names to the required-checks list — a ruleset requiring a check that never reports blocks
  all merges.
- **Dropped:** D-001's provenance/force-push detection job (now prevented server-side).
  Retained: publication workflows re-validate before publishing (required by B§20 anyway).
- **Follow-up resolution:** stable release tag integrity is addressed by D-058; review responsibility (Q-082) by D-061. Owner application/verification remains pending in `GIT_WORKFLOW.md` §6.
- **Affects:** PRC-CI-003, PRC-GIT-001…004, T-001, R-005, `GIT_WORKFLOW.md` §5–6.

### D-009 · 2026-12-08 · Public GHCR image (supersedes D-003)

- **Decision:** The Noetelia container image on GHCR is **public**; hosts pull anonymously and
  need no registry credential. CI publishes with the workflow `GITHUB_TOKEN`
  (`packages: write`); no stored registry secret.
- **Mechanics:** a newly created GHCR package starts private even when linked to a public
  repository (GitHub Docs). After the first successful publication, the owner sets the package
  visibility to public once (checklist S-12). Making a package public is irreversible — accepted.
- **Reason:** the source is public (D-006), so a private image protects nothing and would
  require a long-lived classic token on the host.
- **Affects:** CON-006, PRC-CI-010, NFR-SEC-008, `DEPLOYMENT.md`, `CI_CD.md`.

### D-010 · 2026-12-08 · Multi-architecture images: linux/amd64 + linux/arm64 (supersedes D-004)

- **Decision:** Published images (`:dev`, `:<version>`, `:latest`) are multi-architecture
  manifests for `linux/amd64` and `linux/arm64`. Each architecture is **built natively** on its
  own GitHub-hosted runner (no QEMU emulation) and **smoke-tested natively** (container start,
  health/readiness, migrations on an empty database) before the combined manifest is published.
  If either architecture fails, nothing is published for that event.
- **Constraints:** every runtime dependency in the image must be available for both
  architectures (input to technology selection, Area 4); Dockerfiles stay architecture-neutral.
  Tag-consistency and stale-publication safeguards must apply to the combined manifest.
- **Reason:** standard GitHub-hosted runners, including arm64, are free for public repositories;
  supports native local operation on Apple-Silicon and other ARM hosts.
- **Affects:** PRC-CI-005…010, NFR-DEP-001, `CI_CD.md`, `DEPLOYMENT.md`, `TECHNOLOGY_EVALUATION.md`, R-012.

### D-011 · 2026-12-08 · Project licensing

- **Decision:** The application, documentation and all repository content not stated otherwise
  are licensed **AGPL-3.0-or-later** (root `LICENSE`, canonical text from gnu.org). Contract
  artifacts under `spec/` (OpenAPI, JSON Schemas, test vectors) are licensed **Apache-2.0**
  (`spec/LICENSE`, canonical text from apache.org).
- **Reason:** AGPL is the established licence for self-hosted network applications and requires
  publication of modifications offered as a network service; the owner's own use is unaffected.
  Permissively licensed contracts let any client — including an app-store-distributed native
  app — embed schemas and test vectors; clients interact with the server only over the API.
- **Compatibility:** D-007 (dependency policy) is compatible. Files that combine both licences
  must not be created; generated client code derived from `spec/` follows `spec/`'s licence.
- **Follow-up resolution:** contribution policy (Q-084) is DCO sign-off, no CLA, per D-063.
- **Affects:** NFR-MAINT-001, `README.md`, `spec/README.md`, `AGENTS.md`.

### D-012 · 2026-12-08 · Article content format (ADR-0001)

- **Decision:** Section bodies are stored as constrained, versioned "Noetelia Markdown"
  (CommonMark + GFM tables + fenced code + `$`/`$$` math + directives; `noetelia:` internal links;
  no raw HTML), validated on every write, and served both as canonical source and as a normalized
  JSON AST with a published schema. Clients render the AST. Details: `adr/0001-article-content-format.md`.
- **Affects:** FR-KB-003…010, FR-SRC-004/009, FR-EXP-001, FR-MOB-006, NFR-SEC-005, `KNOWLEDGE_MANAGEMENT.md`.

### D-013 · 2026-12-08 · Sections are first-class entities

- **Decision:** An article is an ordered tree of **section** entities. Each section has a stable
  UUID, parent, position, title, optional summary, body (D-012) and its own version. Section IDs
  are never derived from heading text and survive renames, reordering and moves (also across
  articles). An article version is the manifest of its current section versions.
- **Editing:** the web app offers a whole-article editing view; on save the server maps headings
  back to existing section IDs (hidden in the editor), creates new sections for new headings and
  requires explicit confirmation — with reassignment of dependent links — before deleting a
  section. MCP offers section-level operations and a whole-article replace with the same mapping
  and confirmation semantics.
- **Depth:** unlimited in the model; UI guidance recommends ≤ 3 levels.
- **Consequences:** objective links, reading state, citations, verification, revisions, sync
  deltas and material-change flags operate per section; concurrent edits of different sections
  do not conflict.
- **Affects:** FR-KB-002, FR-KB-008/009, FR-LIFE-002, FR-REV-*, FR-MOB-008/010, `KNOWLEDGE_MANAGEMENT.md`, `DATA_MODEL.md`.

### D-014 · 2026-12-08 · Optional explicit claims; inline citations; provenance coverage

- **Decision:** Factual claims are **optional, explicitly marked** entities with stable IDs
  (claim directive in section bodies, D-012). Use them where a fact is cited specifically, tested
  by a learning objective, has its own volatility, or is disputed. Elsewhere, **inline citations**
  provide sentence/span-level traceability; their position in the AST identifies the supported text.
- **Attachment rules:** a citation attaches to its enclosing claim, otherwise to its section.
  Learning objectives link to claims where available, otherwise to sections; material changes to a
  claim flag only its dependent objectives. Volatility/verification inherit article → section →
  claim unless set explicitly (rules: D-050 (Q-060 resolved)).
- **Integrity:** removing a claim that has dependents (objectives, verifications, citations,
  relationships) is rejected unless explicitly confirmed with reassignment — same semantics as
  section deletion (D-013).
- **Visibility:** each section exposes a deterministic provenance-coverage indicator (e.g. share
  of paragraphs without any citation), so absence of provenance is visible (NFR-TRACE-001).
- **Affects:** FR-SRC-003…009, FR-MAINT-003, FR-REV-003, NFR-TRACE-001, `SOURCE_PROVENANCE.md`, `DATA_MODEL.md`.

### D-015 · 2026-12-08 · Source and citation model

- **Sources:** first-class entities whose bibliographic metadata follows **CSL-JSON** (type,
  title, authors/editors, publisher, issued date incl. partial dates, URL, DOI/ISBN/arXiv/PMID/
  video IDs, accessed date, language, edition, pages), plus Noetelia fields: optional private
  local copy (attachment; never included in exports), notes, link-check history.
- **Citations:** link a target (claim, section position, learning objective, exercise) to one or
  more sources with `kind` ∈ {quote, paraphrase, synthesis} (quote requires the verbatim passage;
  synthesis may reference several sources), `stance` ∈ {supports, contradicts, qualifies,
  background}, a structured `locator` (pages, chapter/section, timestamp range, figure/table,
  paragraph) and an optional note. Uncited content is the author's own explanation and is
  surfaced by the coverage indicator (D-014).
- **Conflicts:** a claim is *disputed* (derived deterministically) if it has a `contradicts`
  citation or a `disputes` relationship to an alternative claim. Alternatives coexist; Noetelia
  never resolves disputes automatically; resolutions are explicit, revisioned edits.
- **Formatting:** human-readable citations are rendered from CSL data with an established CSL
  processor (library/licence selected by D-045 / ADR-0005 under D-007).
- **Affects:** FR-SRC-001…009, FR-EXP-*, `SOURCE_PROVENANCE.md`, `DATA_MODEL.md`.

### D-016 · 2026-12-08 · Media and attachments

- **Storage:** immutable, content-addressed files (SHA-256) on a persistent data volume;
  metadata in the database; behind a storage interface (S3-compatible backend possible later via
  ADR, not now). Files are garbage-collected only when no revision references them, after a
  grace period, on owner trigger.
- **Types (allow-list, content-sniffed, size limits configurable):** PNG, JPEG, WebP, GIF;
  SVG with strict server-side sanitization, served non-executable, plus a generated PNG rendition;
  MP4 (H.264/AAC) and M4A audio; PDF only as private source copy (download, no inline render).
- **Processing:** strip EXIF/GPS and similar metadata from images; generate responsive
  renditions for bandwidth-efficient clients.
- **Metadata:** alt text mandatory for non-decorative images; caption; attribution/licence note;
  link to source citation where derived from a source.
- **External video:** provider allow-list; click-to-load facade (no third-party request before
  interaction; privacy-enhanced domains); timestamp ranges via citation locators; offline
  placeholder on clients.
- **Local copies:** accepted as uploads linked to a source; **no built-in media downloader**;
  legal permissibility is the user's responsibility; private copies excluded from exports.
- **Note:** image-processing library licensing (e.g. libvips, LGPL) is subject to D-007 (Area 4).
- **Affects:** FR-KB-003, FR-MOB-001…003, NFR-SEC-006, NFR-DEP-002, NFR-ACC-001, T-007, `KNOWLEDGE_MANAGEMENT.md`, `SECURITY.md`, `DEPLOYMENT.md`.

### D-017 · 2026-12-08 · Folder membership: home folder plus cross-listings

- **Decision:** Every article has exactly one mandatory **home folder** and zero or more
  **cross-listings** in other folders. The home folder determines breadcrumbs, default
  navigation and export placement; cross-listed articles appear (marked) in the other folders.
- **Scopes and statistics:** a folder scope includes the folder's descendants' home and
  cross-listed items by default, with a *home-only* option. Aggregates over overlapping scopes
  and the whole knowledge base count each entity once. Learning progress belongs to objectives,
  never to folders, so cross-listing never duplicates progress.
- **Other entities:** learning objectives derive folder membership from linked articles/sections;
  objectives without article links require their own home folder. Sources are not foldered
  (global library, tag-filtered). Learning paths have an optional home folder.
- **Affects:** FR-ORG-001/002/007, FR-SES-002, FR-DASH-002, FR-MOB-014 (session scope semantics), `KNOWLEDGE_MANAGEMENT.md`, `LEARNING_ENGINE.md`.

### D-018 · 2026-12-08 · Tags and relationships

- **Tags:** flat (no hierarchy), case-insensitively unique, renamable and mergeable. Taggable:
  articles, sections, learning objectives, sources, learning paths (not exercises — they inherit
  from their objective). **Scope rule:** an objective matches tag *X* if it, or any section or
  article it is linked to, carries *X*. Tag creation is an explicit operation; using an unknown
  tag name is an error that returns similar existing tags (deterministic similarity search).
- **Relationships:** typed edges between articles, sections, learning objectives and claims
  (claims only for `disputes`/`supports`), directed unless symmetric, with creator, optional
  note, optional citation and — for prerequisites — strength.
- **Core types (fixed semantics, used by algorithms and specified for clients):**
  `prerequisite_of` (strength *essential* | *helpful*), `follow_up` (soft recommendation, not the
  inverse of prerequisite), `related` (symmetric), `specializes`, `part_of`, `example_of`,
  `contrasts_with` (symmetric; easily confused concepts — usable for remediation and interleaving),
  `references`, `disputes` (claims).
- **Custom types:** user-definable; displayed and filterable; no algorithmic meaning; clients may
  ignore them.
- **Backlinks:** `noetelia:` links inside content produce derived *mentions* (backlinks), shown as
  a separate, filterable graph layer; they are not explicit relationships.
- **Affects:** FR-ORG-003…007, FR-GRAPH-*, FR-PATH-*, FR-REM-001, FR-SES-002, `KNOWLEDGE_MANAGEMENT.md`, `LEARNING_ENGINE.md`.

### D-019 · 2026-12-08 · Web editing experience: source editor with live preview

- **Decision:** The initial web editor is a **source editor for Noetelia Markdown** (CodeMirror 6
  class component; selected by D-041) with live AST-based preview using the same
  renderer as reading mode, server-side validation feedback inline, and assistive panels:
  insert/search pickers for internal links, citations/sources, claims, media and directives;
  section outline with hidden stable IDs (D-013). WYSIWYG editing is **not** in the initial
  release; it may be added later only via ADR and must round-trip the dialect losslessly.
- **Assumption:** most content is authored by Axiom via MCP; the owner mainly reviews and edits.
- **Affects:** FR-KB-*, FR-SRC-*, UX requirements, `UX_REQUIREMENTS.md`, `TECHNOLOGY_EVALUATION.md`.

### D-020 · 2026-12-08 · Scheduling foundation (ADR-0002)

- **Decision:** Review events form an append-only, authoritative log; per-objective scheduling
  state is a derived, recomputable projection. Scheduler model **FSRS-6** pinned, with a
  Noetelia-specified policy layer (steps, rounding, day boundary, max interval, deterministic
  hash-based spread instead of random fuzz) and Noetelia-owned test vectors in `spec/`. Model
  upgrades (e.g. FSRS-7) only via ADR plus replay. Details: `adr/0002-scheduling-foundation.md`.
- **Correction to research note:** `ts-fsrs` v6 supports FSRS-7 (default) and FSRS-6;
  `swift-fsrs` v6.0.0 supports FSRS-6/-5 only (verified 2026-12-08).
- **Affects:** FR-ENG-*, FR-MOB-012…016, NFR-CONS-001, `LEARNING_ENGINE.md`, `OFFLINE_SYNC_PROTOCOL.md`, `DATA_MODEL.md`.

### D-021 · 2026-12-08 · One scheduling state per objective plus evidence dimensions

- **Decision:** Each learning objective has **one** FSRS memory state, interpreted as unaided
  recall of the objective. Each exercise representation declares an **evidence dimension** —
  *recognition*, *recall* or *application* — with a per-exercise-type default that authors may
  override within type-specific allowed values.
- **Grade mapping:** dimension-aware conversion of outcomes to FSRS grades happens in the policy
  layer (FSRS itself unmodified); recognition successes earn reduced credit (e.g. at most *Hard*),
  failures count fully. Exact table: D-022 (Q-022 resolved).
- **Representation selection:** deterministic, stage-dependent — new/weak objectives favour
  recognition formats, established objectives favour recall and application formats — so an
  objective cannot be maintained long-term through recognition alone. Specified for clients.
- **Statistics:** per-dimension and per-representation evidence (attempts, success rate, trend,
  last date) are derived from the event log and presented as evidence, not as cognitive claims.
  Mastery calculation/display: D-027 (Q-027 resolved).
- **Rejected:** separate FSRS states per dimension (≈3× workload; dimensions not independent);
  all formats equal (overstates recall).
- **Affects:** FR-OBJ-001…004, FR-EX-*, FR-ENG-002…004, FR-DASH-*, FR-MOB-014/015, `LEARNING_ENGINE.md`, `EXERCISE_ENGINE.md`.

### D-022 · 2026-12-08 · Outcome → FSRS grade mapping (policy v1)

- **Self-assessment:** four buttons with behavioural anchors — Again ("not recalled or wrong"),
  Hard ("partially / only with great effort"), Good ("recalled correctly"), Easy ("immediately
  and certainly"); optional two-button mode (Again/Good) as a user setting.
- **Auto-graded outcomes:**

  | Evidence dimension | Fully correct | Partial / close | Wrong |
  |---|---|---|---|
  | Recognition | Hard | Again | Again |
  | Recall (numeric input, option-free slider) | Good | Hard (second, wider tolerance) | Again |
  | Application | Good | Hard (partial score ≥ threshold) | Again |

  Auto-grading never yields Easy. Partial-score rules per exercise type and thresholds are
  versioned policy parameters (Exercise Engine).
- **"Guessed" toggle** (optional, recognition formats): correct + guessed → Again; reported
  separately in statistics.
- **Response time:** always recorded; used for session time-budget estimates and display; not
  used for grading in policy v1 (later only via ADR).
- **Personal difficulty display** derives from evidence statistics, not from FSRS difficulty
  alone (recognition-heavy histories raise FSRS D). Mapping values may be recalibrated later
  from the event log via ADR and replay (D-020).
- **Affects:** FR-ENG-002…004, FR-EX-*, FR-DASH-*, FR-MOB-014/015, `LEARNING_ENGINE.md`, `EXERCISE_ENGINE.md`, `spec/` test vectors.

### D-023 · 2026-12-08 · Importance → target retention, prioritization, maximum interval

- **Decision:** Desired retention is set per importance class (user-configurable; defaults
  *must remember* 0.93, *should remember* 0.90, *nice to know* 0.85). Approximate review
  frequency relative to 0.90 with FSRS-6 default parameters: ≈1.6× / 1× / 0.5×.
- **Prioritization:** sessions with limits select by importance-weighted urgency (formula
  specified in `LEARNING_ENGINE.md`, session engine).
- **Maximum interval:** global, default **3 years**, configurable.
- **Retroactivity:** retention/class/max-interval changes re-derive due dates from the event log
  immediately (D-020); settings are synchronized to clients so offline computation matches.
- **No per-objective retention overrides;** importance is the only per-objective lever.
- **Affects:** FR-OBJ-005…007, FR-ENG-003, FR-SES-004, FR-MOB-014, `LEARNING_ENGINE.md`.

### D-024 · 2026-12-08 · Objective lifecycle and activation rules

- **Objective states:** `dormant` (default on creation; never scheduled), `active` (scheduled;
  FSRS phases new → learning → review → relearning), `suspended` (user-paused; history kept;
  excluded), `retired` (obsolete/replaced; history kept; excluded).
- **Reading state per section:** `not_started` / `in_progress` (set automatically on opening) /
  `completed` (always explicit user action, per section or whole article). Article reading state
  is derived from its sections. Reading state and mastery are independent.
- **Activation:** (1) marking a section `completed` activates dormant objectives linked to it
  directly or via its claims; (2) explicit activation at any scope (objective, section, article,
  folder, tag, learning path); (3) multi-article objectives use the **OR rule** — one completed
  linked section suffices; (4) objectives without article links activate only explicitly;
  (5) objectives added later to already completed material are **not** auto-activated — the
  dashboard offers one-click activation (setting may switch to automatic).
- **Introduction limit:** activated objectives enter a *new* queue; sessions introduce at most
  N new objectives per day (configurable, default 20), ordered by learning-path/article order,
  then importance.
- **No implicit deactivation:** resetting reading state never deactivates; suspension is explicit,
  also in bulk by scope with a preview of objectives shared with other scopes.
- **Offline:** reading-state changes are timestamped events; per section the latest change wins.
- **Affects:** FR-LIFE-001…005, FR-OBJ-*, FR-SES-*, FR-MOB-015/016, `LEARNING_ENGINE.md`, `OFFLINE_SYNC_PROTOCOL.md`.

### D-025 · 2026-12-08 · Out-of-schedule practice

- **Decision:** By default **every review counts** for scheduling in every session type; FSRS
  uses the actual elapsed time, so early successes yield little stability gain and failures are
  informative.
- **Once per session:** at most one scheduling-relevant attempt per objective per session, except
  learning/relearning steps; further attempts (e.g. other representations) are recorded as
  practice events without scheduling effect.
- **Practice-only mode:** a session option; its events carry `counts_for_scheduling = false`,
  appear in statistics as practice, and do not change scheduling. At session end, failed
  objectives may be explicitly marked for relearning.
- **Dormant objectives in sessions:** the session start prompts to activate them (then they
  count) or to include them in practice-only mode.
- **Affects:** FR-SES-*, FR-ENG-*, FR-MOB-014/015, `LEARNING_ENGINE.md`, `spec/` event schema.

### D-026 · 2026-12-08 · CON-001 clarification; FSRS parameter optimization

- **Decision:** CON-001 is clarified (see `PROJECT_SCOPE.md` §5): local, reproducible,
  explainable, user-triggered classical statistical parameter estimation on the user's own data
  is permitted conventional software. All CON-001 prohibitions (LLMs, embeddings, AI search, AI
  evaluation/generation/scheduling decisions, AI services, built-in agents) remain.
- **FSRS optimizer workflow:** user triggers → server fits parameters (excluding practice-only
  events) → held-out evaluation old vs. new shown → user confirms → new versioned parameter set,
  projections recomputed → rollback available. Clients only consume parameters.
- **Timing:** architecture and event data support it from the start; the optimizer feature is
  **after the initial release** (needs months of data). Default FSRS-6 parameters until then.
- **Note for Area 4:** optimizer exists in Rust (`fsrs-rs`; Node binding) — native build for
  amd64 and arm64 required (D-010); licence BSD-3-Clause (D-007 compliant).
- **Affects:** CON-001, FR-ENG-*, `PROJECT_SCOPE.md`, `LEARNING_ENGINE.md`, `IMPLEMENTATION_ROADMAP.md`.

### D-027 · 2026-12-08 · Mastery model and display (policy v1)

- **Principle:** displays are estimates and evidence with stated basis, never claims of cognitive ability.
- **Per objective:** current recall probability (FSRS R at now); memory durability (time until
  R falls to 0.90); per-dimension evidence (recent attempts/successes, last date); explicit
  *not assessed* for dimensions without representations.
- **Understanding:** evidence from *application*-dimension representations only; objectives
  without such representations show "understanding not assessed" (exposed via MCP for curation).
- **Mastery levels (deterministic, versioned thresholds):** 1 *Not started* (dormant);
  2 *Learning* (learning steps or durability < 7 d); 3 *Familiar* (≥ 7 d); 4 *Solid* (≥ 90 d and
  ≥ 1 recall success); 5 *Mastered* (≥ 365 d, recent recall success, and application success
  where application representations exist). Independent *at risk* flag: R below target retention
  or repeated recent lapses.
- **Aggregates (article/folder/discipline/path):** *coverage* (share activated) and *retention*
  (mean current R of active objectives) reported separately, plus level distribution and
  importance breakdown; no single blended score.
- **Long-term development:** time series derived from the event log (server-computed; clients
  compute current values locally).
- **Affects:** FR-DASH-*, FR-GRAPH-005, FR-OBJ-*, FR-MOB-006/014, `LEARNING_ENGINE.md`, `UX_REQUIREMENTS.md`.

### D-028 · 2026-12-08 · Exercise types: schemas up front, implementation in waves

- **Decision:** JSON Schemas for **all eleven** exercise types (B§6.3) are specified in `spec/`
  in the first exercise-engine milestone. Implementation waves:
  1. flashcard (self-assessment), single choice, multiple selection, numerical input, numerical slider;
  2. ordering, matching, categorization, selection-based fill-in-the-blank;
  3. image hotspot, interactive (branching) scenarios.
- **All types:** full keyboard operation and screen-reader alternative (no drag-only
  interaction), deterministic evaluation with per-type test vectors, explanation and remediation links.
- **Not a deferral:** all types remain in scope; D-065 resolves the initial-release cut as waves 1–2 in 1.0, with wave 3 immediately after.
- **Affects:** FR-EX-001, FR-EX-010…022, NFR-ACC-*, FR-MOB-006/014/015, `EXERCISE_ENGINE.md`, `IMPLEMENTATION_ROADMAP.md`.

### D-029 · 2026-12-08 · Generated representations and distractors

- **Answer models:** a learning objective may carry a structured answer model — numeric (value,
  unit, tolerance), term↔definition pair, ordered list, set/category membership.
- **Generated representations:** derived deterministically from the answer model (numeric →
  input, slider, choice; term → flashcard in both directions; list → ordering; sets →
  categorization). They are **virtual** (not stored), produced from a specified generator with a
  specified seed so server and clients yield identical results; visible in the UI and individually
  disableable per objective. Generator version is recorded in review events.
- **Distractors:** numeric distractors are rule-generated and must lie outside the tolerance by a
  specified margin; **text distractors are never generated** — they come from an authored pool
  (user/Axiom) or from correct answers of objectives linked by `contrasts_with`. Each session
  samples a seeded subset so option sets vary.
- **Authored representations:** complex or free-form ones (e.g. scenarios, hotspots) are always
  authored explicitly.
- **Affects:** FR-EX-*, FR-OBJ-*, B§6.5, FR-MOB-006/014/015, `EXERCISE_ENGINE.md`, `spec/` generator test vectors.

### D-030 · 2026-12-08 · Relearning semantics after material change

- **Editorial changes:** no learning-state effect. Classification workflow: D-050/D-051 (Q-060…Q-063 resolved).
- **`refined`** (core answer unchanged; nuance/precision/context changed): affected objectives
  become due immediately; the next exercise shows a change notice with old/new comparison; the
  outcome is processed normally by FSRS.
- **`superseded`** (what should be known changed): a `content_changed` event resets the
  objective's projected memory state to *new* (learning steps); change notice with comparison;
  prior history retained, labelled "before change", visible in statistics, ignored by the
  projection after the event (D-020).
- **Dormant/suspended objectives:** state unchanged; a "changed" marker persists until seen.
- **Split/replacement:** the old objective becomes `retired` with `replaced_by` references;
  if it was active, replacements are activated automatically and start as new.
- **Dashboard:** dedicated "changed knowledge to relearn" list.
- **Offline reviews of outdated content versions:** for `refined`, they count normally; for
  `superseded`, they are stored and visible but not applied to the post-change state
  (formalized in the sync protocol, Area 3).
- **Affects:** FR-REV-003…005, FR-MAINT-*, FR-ENG-*, FR-MOB-008/010/012/014/015, `LEARNING_ENGINE.md`, `KNOWLEDGE_MAINTENANCE.md`, `OFFLINE_SYNC_PROTOCOL.md`.

### D-031 · 2026-12-08 · Prerequisite cycles, satisfaction, gaps and path conflicts

- **Acyclicity:** `prerequisite_of` with strength *essential*, `specializes` and `part_of` must
  be acyclic; a write creating a cycle is rejected with the cycle listed and a suggestion
  (`helpful`/`related`). *Helpful* prerequisite cycles are allowed; algorithms condense them
  (strongly connected components) with deterministic ordering. Checks operate on the linked
  entities themselves (containment is not part of the cycle check). Self-loops rejected; edges
  unique per (source, target, type).
- **Satisfaction (versioned policy):** objective — level ≥ *Familiar* and not *at risk*;
  section/article — reading completed and ≥ 80 % of its active objectives ≥ *Familiar* (reading
  completed suffices if it has none). Satisfied-but-at-risk prerequisites are suggested for refresh.
- **"Study first" derivation:** backward traversal over essential prerequisites, default depth 3
  (configurable), skipping satisfied nodes; deterministic topological order with tie-breaks
  (article order, importance, ID); result can be saved as an editable curated path.
- **Missing prerequisites:** placeholder topics (title + note, no content) appear as graph gaps,
  on the dashboard and via MCP; Axiom fills them only on user request (B§10.1).
- **Curated paths:** order conflicting with prerequisite edges is allowed but flagged in UI and MCP.
- **Affects:** FR-PATH-*, FR-GRAPH-*, FR-ORG-005, FR-DASH-*, `LEARNING_ENGINE.md`, `KNOWLEDGE_MANAGEMENT.md`.

### D-032 · 2026-12-08 · Offline sync architecture (ADR-0003)

- **Decision:** Custom protocol: commit-ordered change log with cursor-based, repeat-safe pull of
  selected content (tombstones, resync fallback); idempotent push of UUIDv7 events acknowledged
  after durable commit; pull of server-recomputed projections; push before pull. The server's
  replay is authoritative; clients compute identically offline. Late events are ordered by
  occurrence time per objective with plausibility checks. No maximum offline period. Sync
  engines rejected (licence/maintenance/Swift support). Details: `adr/0003-sync-architecture.md`.
- **Affects:** FR-MOB-*, NFR-REL-*, NFR-CONS-001, `OFFLINE_SYNC_PROTOCOL.md`, `API_SPECIFICATION.md`, `DATA_MODEL.md`.

### D-033 · 2026-12-08 · Client-writable data (API v1) and conflict rules

- **Append-only events (no conflicts; deduplicated by UUID):** reviews (incl. guessed flag,
  practice-only flag, response time); session start/end/summary; relearn marks; **feedback
  flags** ("exercise wrong/unclear", "content possibly outdated", optional note) — these feed the
  maintenance queue exposed via MCP (Area 5).
- **Registers, latest occurrence time wins:** reading state per section; objective
  activate/suspend/resume. Server-terminal states (e.g. `retired`) cannot be overridden by
  clients; such events are stored without effect.
- **Mutable records, latest change wins per record (deletion beats older edits):** saved session
  configurations.
- **Device-local (also stored server-side per device):** sync selection.
- **Web/MCP only in API v1 (read-only on clients):** content and exercises, importance and
  volatility, learning settings, relationships, tags, learning paths. Extensions via API
  versioning policy.
- **Push result per event:** `accepted` | `duplicate` | `accepted_not_applied` (reason, e.g.
  entity deleted, objective retired, version superseded) | `rejected` (validation error; client
  must surface and retain). Events are never silently dropped.
- **New requirement:** feedback flags are catalogued as FR-MAINT-010 in `FUNCTIONAL_REQUIREMENTS.md` (Should).
- **Affects:** FR-MOB-*, FR-MAINT-*, `OFFLINE_SYNC_PROTOCOL.md`, `API_SPECIFICATION.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md`.

### D-034 · 2026-12-08 · Mobile authentication: IdP login, Noetelia-issued device tokens

- **Decision:** Native clients authenticate via OAuth 2.0 Authorization Code + PKCE in the system
  browser (RFC 8252) against **Noetelia's** authorization endpoint, which authenticates the user
  with the configured login method (local password per D-036; OIDC/Authentik after the initial release). Noetelia then issues its own short-lived access tokens
  (≈15 min) and a **rotating per-device refresh token** (idle expiry default 180 days,
  configurable; reuse of a rotated token revokes the device's token family).
- **Management:** web UI "Devices" page lists, renames and revokes devices.
- **Offline:** studying never requires tokens; after expiry the client re-authenticates and then
  syncs its retained event queue. Registered devices keep syncing while the IdP is unavailable;
  only new logins need it.
- **Implementation constraint:** a mature, standards-conformant OAuth/OIDC server library (choice
  in Area 4); no hand-rolled token cryptography. Same credential subsystem serves agent
  credentials (D-035; Q-045 resolved).
- **Affects:** FR-AUTH-*, FR-MOB-*, NFR-SEC-*, `SECURITY.md`, `API_SPECIFICATION.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md`. **Amended by D-072** (absolute lifetime).

### D-035 · 2026-12-08 · MCP and agent authentication

- **Primary (initial release):** Noetelia-issued **agent tokens** — named, scoped (D-038; Q-048 resolved),
  optional expiry, individually revocable, displayed once, stored only as a hash; sent as bearer
  header (e.g. Hermes MCP config, stored as a secret). Suited to unattended agent runs.
- **SHOULD:** OAuth per the MCP authorization specification (protected-resource metadata,
  PKCE, resource-bound tokens) via Noetelia's authorization server (D-034); release timing
  decided after the library check in Area 4 (incl. CIMD support).
- **Principals:** each token/device is a distinct client principal recorded in audit logs and
  revision metadata ("modified by client").
- **Scope of use:** the same agent tokens authorize REST API calls with identical scopes.
- **Prohibited:** token passthrough to other services; IdP credentials in agent configuration.
- **Affects:** FR-AUTH-*, FR-MCP-*, FR-REV-002, NFR-SEC-*, `MCP_SPECIFICATION.md`, `SECURITY.md`.

### D-036 · 2026-12-08 · Local password authentication first; OIDC after the initial release

- **Decision (owner):** The initial release uses **local password authentication** as the only
  interactive login method. **OIDC SSO via Authentik** follows **after the initial release**
  (FR-AUTH-001 rephased — explicit, owner-approved deviation from the order implied by B§13).
  TOTP and passkeys are not planned for now.
- **Security baseline:** passwords ≥ 15 characters (NIST SP 800-63B-4, single-factor), ≥ 64
  allowed, no composition rules; bundled offline blocklist of common/breached passwords (no
  external lookup service); Argon2id at or above OWASP minimum (19 MiB, t=2, p=1);
  throttling with progressive delays per account and per source address; uniform error messages;
  `HttpOnly`/`Secure`/`SameSite` session cookies, CSRF protection, idle and absolute session
  timeouts; sessions and devices list with revocation; password change requires the current
  password and optionally revokes all sessions; all authentication events audited.
- **Recovery and bootstrap:** single-use, 15-minute login link generated via a host CLI command
  inside the container (owner-operated); used both for forgotten-password recovery and for
  first-run setup. No "first visitor sets the password"; no e-mail reset.
- **Consistency:** D-034 unchanged in structure — the system-browser authorization flow uses the
  local login page now and can delegate to OIDC later; device tokens identical. D-035 unaffected.
- **Risk:** single-factor login is accepted for private-network deployment; before any exposure
  beyond the private network, a second factor or OIDC should be added (R-017).
- **Affects:** FR-AUTH-001/006, D-034, NFR-SEC-*, `SECURITY.md`, `DEPLOYMENT.md`, `IMPLEMENTATION_ROADMAP.md`.

### D-037 · 2026-12-08 · Explicit user and principals

- **Decision:** The data model has an explicit `user` and **principals** belonging to it (web
  sessions, devices, agent tokens). Learning data (events, reading state, settings, session
  configurations, projections) is keyed by user. Knowledge content is global (no per-user
  ownership); authorship is recorded per revision as the acting principal. v1 enforces exactly
  one user; no user management, registration or roles. Multi-user remains out of scope.
- **Affects:** FR-AUTH-008, `DATA_MODEL.md`, `DOMAIN_MODEL.md`, `SECURITY.md`.

### D-038 · 2026-12-08 · Authorization scopes

- **Scopes:** `knowledge:read`, `knowledge:write` (incl. classifications and verification
  results), `knowledge:delete` (soft delete, merge, retire — always restorable),
  `learning:read`, `learning:write` (reviews, reading state, activation/suspension), `admin`
  (settings, tokens, devices, recovery, permanent purge).
- **Boundary:** `admin` is never grantable to agent tokens or devices — only interactive owner
  sessions. Agents cannot mint tokens, escalate scopes or purge data. Agent behavioural autonomy
  beyond this is governed by agent configuration (B§10.2).
- **Presets:** mobile device = `knowledge:read`, `learning:read`, `learning:write`; Axiom
  curator/maintenance = `knowledge:read`, `knowledge:write`, `learning:read`, with
  `knowledge:delete` optional (off by default).
- **Enforcement:** every REST/MCP operation declares its required scope; checks are centralized
  in the application layer shared by all interfaces.
- **Affects:** FR-AUTH-005/007, FR-MCP-*, NFR-SEC-*, `SECURITY.md`, `MCP_SPECIFICATION.md`, `API_SPECIFICATION.md`.

### D-039 · 2026-12-08 · Security baseline: OWASP ASVS 5.0.0 Level 2

- **Decision:** Noetelia's application security baseline is **OWASP ASVS 5.0.0 (stable,
  published 2025-05-30), Level 2**. Relevant chapters are mapped in `SECURITY.md` to testable
  requirements with verification method (test, CI check, review).
- **Exceptions:** documented and owner-approved; first exception — single-factor password login
  (D-036, R-017).
- **Supplementary checklists:** OWASP API Security Top 10 (2023) for REST; MCP specification
  security best practices for the MCP server (no token passthrough, per-call authorization,
  stored content as untrusted data).
- **Supply chain** (signing, SBOM, provenance, scanning): Area 7.
- **Affects:** NFR-SEC-*, `SECURITY.md`, `TESTING_STRATEGY.md`, `CI_CD.md`.

### D-040 · 2026-12-08 · Backend stack (ADR-0004)

- **Decision:** TypeScript (strict, ESM) on Node.js 26 LTS; Fastify + TypeBox; modular monolith
  in a pnpm workspace monorepo (`packages/content`, `packages/learning`, `packages/domain`,
  `apps/server`, `apps/web`, `spec/`); framework-independent domain and learning packages; one
  shared Noetelia-Markdown parser for browser and server. Details: `adr/0004-backend-stack.md`.
- **Affects:** all implementation; `ARCHITECTURE.md`, `TECHNOLOGY_EVALUATION.md`, `AGENTS.md`.

### D-041 · 2026-12-08 · Web frontend stack

- **Decision:** React 19 single-page application built with Vite; TanStack Router (type-safe
  routes/search params) and TanStack Query (server state); React Aria Components for accessible
  widgets; Tailwind CSS; CodeMirror 6 editor (D-019); KaTeX for math. Built assets are served by
  the server container on the **same origin** (cookie sessions per D-036, no CORS).
- **Not in v1:** offline/PWA web client (offline is the native client's role); server-side rendering.
- **Localization:** UI strings externalized from the start; English UI first; content language
  independent of UI language.
- **Affects:** `apps/web`, NFR-ACC-*, NFR-UX-*, `UX_REQUIREMENTS.md`, `TECHNOLOGY_EVALUATION.md`, `DEPLOYMENT.md`.

### D-042 · 2026-12-08 · Database and data access

- **Decision:** **PostgreSQL 18** (owner choice over 19; 18.x supported until 2030-11-14) in a
  separate container; a later major upgrade requires a documented, tested upgrade procedure
  (`DEPLOYMENT.md`). Access via **Kysely** on **node-postgres**.
- **Migrations:** forward-only, versioned, in Git; applied transactionally at application
  startup; CI tests against an empty database and against the previous release's schema/data.
- **Background jobs:** PostgreSQL-backed job queue (pg-boss or Graphile Worker, both MIT; final
  pick at implementation); no Redis.
- **Data principles:** UUIDv7 identifiers; integrity enforced by database constraints (foreign
  keys, uniqueness incl. event UUIDs); JSONB only for genuinely variable structures (exercise
  definitions, CSL data).
- **Search language support:** German and English text-search configurations; `pg_trgm` (D-043; Q-053 resolved).
- **Affects:** `DATA_MODEL.md`, `DEPLOYMENT.md`, `TESTING_STRATEGY.md`, R-018 (major upgrade).

### D-043 · 2026-12-08 · Search

- **Decision:** PostgreSQL full-text search; no dedicated search engine (only via ADR on a
  measured ranking/latency need).
- **Indexing:** plaintext extracted from the normalized AST (no Markdown syntax; math source
  excluded; code unstemmed). Content language per article (de/en), overridable per section;
  each text indexed with the language-specific configuration plus an unstemmed (`simple`) vector;
  queries match both. Web-search query syntax (phrases, exclusion, OR).
- **Ranking:** field weights title > TL;DR/summaries/objectives > body > exercises/sources/
  metadata; highlighted snippets.
- **Fuzzy:** `pg_trgm` for typo suggestions on titles/tags and for tag similarity (D-018).
- **Scope:** articles, sections, claims, objectives, exercises, tags, sources, learning paths;
  filters for folder (descendants, cross-listings), tags (inheritance), reading state, mastery
  level, importance, volatility, verification status, relationship neighbourhood.
- **Consistency:** one search service in the application layer for web, REST and MCP; cursor
  pagination.
- **Mobile:** synced content includes extracted search text and language; tokenization rules
  documented; ranking differences vs. server acceptable and documented.
- **Affects:** FR-SRCH-*, FR-MOB-*, NFR-PERF-*, `ARCHITECTURE.md`, `API_SPECIFICATION.md`, `MCP_SPECIFICATION.md`.

### D-044 · 2026-12-08 · Export tooling

- **Markdown:** generated from stored Noetelia Markdown as **portable CommonMark/GFM** (citations
  → footnotes + bibliography; internal links → relative links if co-exported, otherwise title
  text; claim markers → plain text; math kept as `$…$`), delivered as ZIP with media.
  Optional *lossless* variant preserving Noetelia directives.
- **PDF** (articles, printable flashcards, worksheets with separate answer sheets, learning
  paths): server-side HTML from the shared AST renderer with KaTeX rendered server-side, printed
  by **headless Chromium** (Playwright) with print CSS. Hardening: JavaScript disabled, all
  network access blocked except export-local resources, private source copies excluded, runs as a
  background job with time and memory limits.
- **Rejected:** Typst (TeX→Typst math conversion incomplete), WeasyPrint (Python runtime, math
  pre-rendering).
- **Consequence:** application image grows (Chromium headless shell); must be available on
  amd64 and arm64 (D-010).
- **Affects:** FR-EXP-*, NFR-SEC-*, `ARCHITECTURE.md`, `DEPLOYMENT.md`, `TECHNOLOGY_EVALUATION.md`.

### D-045 · 2026-12-08 · Citation formatting: citeproc-js under AGPL-3.0-or-later (ADR-0005)

- **Decision:** CSL rendering uses citeproc-js under its AGPL-3.0-or-later option (verified in
  its `LICENSE`: CPAL-1.0-or-later OR AGPL-3.0-or-later; npm metadata "AGPL-1.0" is inaccurate).
  Allowed under D-007 by ADR-0005. Fallback: built-in formatter for one or two styles.
- **Affects:** FR-SRC-*, FR-EXP-*, `CI_CD.md` licence allow-list.

### D-046 · 2026-12-08 · Knowledge-graph visualization

- **Server:** graph API returns bounded neighbourhoods only — start node, depth (default 1–2),
  filters (relationship types, folder/tag, mastery, entity types), node limit (default 150) —
  with incremental expansion; clients never load the whole graph.
- **Web library:** Cytoscape.js (MIT) with data-driven styling (mastery colour, importance size,
  relationship-type edge styles); layered prerequisite layouts via `cytoscape-dagre` /
  `@dagrejs/dagre` (MIT). elkjs (EPL-2.0 OR GPL-3.0-or-later) only via ADR.
- **Accessibility:** every graph view has an equivalent structured list/tree view with the same filters.
- **Views:** exploration around a node; prerequisite tree with gaps and unsatisfied prerequisites
  highlighted (D-031); learning-path view; backlink layer (D-018) toggle.
- **Affects:** FR-GRAPH-*, NFR-ACC-*, NFR-PERF-*, `API_SPECIFICATION.md`, `UX_REQUIREMENTS.md`.

### D-047 · 2026-12-08 · MCP SDK and transport

- **Decision:** Official MCP TypeScript SDK v2 (implements spec 2026-07-28); MCP served
  **in-process** by the application server at `/mcp` over **Streamable HTTP**, using the
  stateless core; handshake-era compatibility enabled only if required by intended clients
  (Hermes). Shared use-case layer and scope checks with REST (D-038). No legacy SSE, no stdio.
- **Acceptance:** `hermes mcp test` succeeds with an agent token (D-035).
- **Affects:** FR-MCP-*, `MCP_SPECIFICATION.md`, `ARCHITECTURE.md`.

### D-048 · 2026-12-08 · Logging, audit and observability

- **Logs:** structured JSON (pino) to stdout with per-request IDs; automatic redaction of tokens,
  passwords, cookies and content excerpts.
- **Audit log:** append-only database table (principal, action, entity, timestamp, revision
  reference), retained indefinitely; separate from operational logs.
- **Health:** `/health/live` (process) and `/health/ready` (database reachable, migrations
  applied) for container health checks.
- **Metrics:** optional Prometheus endpoint, disabled by default, authenticated when enabled.
- **No telemetry** and no outbound connections initiated by the application for observability.
- **Affects:** NFR-OBS-*, NFR-SEC-*, FR-REV-002, `DEPLOYMENT.md`, `SECURITY.md`.

### D-049 · 2026-12-08 · Media storage backend

- **Decision:** Q-058 is resolved by D-016 (persistent volume, content-addressed files, storage
  interface; S3-compatible backend only via later ADR).

### D-050 · 2026-12-08 · Volatility and verification

- **Classes and default verification intervals (configurable):** *stable* 3 years;
  *slow-changing* 1 year; *evolving* 3 months; *time-sensitive* requires an explicit `valid_until`
  date (fallback 1 month). Global default for unclassified content: *slow-changing*.
- **Assignment:** on articles, sections, claims, and learning objectives without content links.
  Most specific explicit value wins (may be more or less volatile than its parent). Linked
  objectives derive verification from their content; display shows the most volatile linked value.
- **Verification records** per unit: timestamp, principal, sources consulted, result
  (`unchanged` | `revised` | `disputed` | `could_not_verify`), note; next due date derived.
  Article-level verification may record verification for all inheriting units in one operation.
- **Creation:** content created with sources counts as verified at creation; without sources it
  is `unverified` and enters the queue.
- **Overdue is neutral:** a badge only; no learning-state effect (only material changes, D-030).
- **Queue (MCP + web):** overdue units, open feedback flags (D-033), broken source links; ordered
  by overdue degree × importance of dependent objectives × active learning; paginated.
- **Affects:** FR-MAINT-001…010, `KNOWLEDGE_MAINTENANCE.md`, `MCP_SPECIFICATION.md`.

### D-051 · 2026-12-08 · Declaring and processing material changes

- **Change class on every content write:** `editorial` | `refined` | `superseded` (D-030), with a
  reason required for the latter two. MCP: required field, no default. Web: default `editorial`,
  save dialog shows the diff and offers other classes.
- **Deterministic safeguards:** the server **rejects** `editorial` when an objective's answer
  model or an exercise's correct answer changes (value outside previous tolerance, different
  correct options, changed term/order); it **warns** when numbers or units change in claim/section
  text under `editorial`.
- **Affected objectives:** default = objectives linked to changed claims, else to the changed
  section; explicit narrowing/extension in the same request; `superseded` requires a dry run
  returning the proposed set and effects, then a confirming write.
- **Processing:** one transaction creates the revision (class, reason, principal), appends
  `content_changed` events per affected objective (synchronized), and applies D-030 effects.
- **Oversight without approval workflow (B§10.2):** recent-changes feed filterable by principal,
  class and period; one-click revert creates a restoring revision and **voids** the associated
  `content_changed` events (projections replay without them; intervening reviews still count).
- **Affects:** FR-REV-*, FR-MAINT-*, FR-MCP-*, `KNOWLEDGE_MAINTENANCE.md`, `MCP_SPECIFICATION.md`, `LEARNING_ENGINE.md`.

### D-052 · 2026-12-08 · Revisioned entities

- **Full snapshot revisions** (change class, reason, principal, timestamp; diffs computed for
  display only) for: articles (title, description, TL;DR, folder, section order), sections
  (title, summary, body incl. inline claims/citations), learning objectives (wording, answer
  model, importance, volatility, links), exercises, sources (CSL data), learning paths,
  relationships (creation/removal), claim metadata.
- **Audit log only** (D-048): tags, folders (rename/merge/move), settings, tokens/devices.
- **Learning data:** the event history is the history (D-020).
- **Review events reference exact revisions** of objective, exercise and section (B§12.6,
  D-030, D-032). Revisions retained indefinitely; removable only by purge (D-053).
- **Affects:** FR-REV-*, `DATA_MODEL.md`, `KNOWLEDGE_MAINTENANCE.md`.

### D-053 · 2026-12-08 · Deletion semantics

- **Soft delete** for all content (timestamp, principal, reason) into a **trash**; full restore
  including relationships; sync receives tombstones (D-032).
- **Dependents:** confirmation and explicit reassignment as in D-013/D-014.
- **Objectives:** `retired` = outdated knowledge, history visible in statistics; `deleted` = error
  or duplicate, history retained but excluded from statistics.
- **Merge duplicates:** duplicate marked `merged_into` target; target state computed by replaying
  the union of both event histories (events unchanged; reversible).
- **Purge:** `admin` only (interactive owner session, never agents — D-038), from trash; removes
  content, revisions, related learning events and orphaned media; leaves an ID-only tombstone for
  sync. Use cases: accidental sensitive data, rights issues.
- **Trash** never auto-empties by default; optional configurable retention.
- **Affects:** FR-REV-*, FR-MOB-*, FR-MCP-*, `DATA_MODEL.md`, `OFFLINE_SYNC_PROTOCOL.md`, `SECURITY.md`.

### D-054 · 2026-12-08 · MCP tool surface and batch semantics

- **Task-oriented tool set (~20), not per-table CRUD:**
  - Find/read: `search`, `get` (multiple IDs of any type; include options for sections, claims,
    sources, revision, learning state), `browse` (folders, tags, paths), `get_graph` (D-046),
    `get_history` (revisions, diffs, recent changes — D-051).
  - Create: `create_article` — atomic **knowledge package** (article, sections, claims, sources,
    objectives, exercises, relationships, tags) with temporary IDs for intra-package references.
  - Change: `update_article` (targeted operations), `upsert_sources`, `manage_objectives`,
    `manage_exercises`, `manage_relationships`, `organize` (folders, tags, cross-listings,
    aliases), `manage_learning_path`.
  - Maintenance: `get_maintenance_queue` (D-050), `record_verification`, `resolve_feedback` (D-033).
  - Learning (read-only): `get_learning_overview` (statistics, weaknesses, forecast), `get_review_history`.
  - Deletion: `delete`, `restore`, `merge_objectives` (union replay/reversibility: D-053; safeguards: D-055; Q-065 resolved, remaining edge cases in the owning contracts).
- **Conventions:** typed inputs/outputs from `spec/` JSON Schemas (`structuredContent` +
  `outputSchema`); stable error codes (`validation`, `not_found`, `conflict`, `forbidden`,
  `transient`) with all validation errors returned at once, path-addressed; `expected_revision`
  on all modifications (conflict returns current state); idempotency keys on creating calls;
  cursor pagination and size limits; citations (article/section/source/revision IDs) in all read
  results; change class on content writes (D-051); batches are in-tool and atomic (no JSON-RPC
  batching); honest annotations, never relied on for enforcement (scopes, D-038).
- **Not exposed:** review submission (learning data originates only from the user's clients).
- **Quality:** an evaluation set of realistic Axiom tasks in the repository measures tool success
  and context cost; tool descriptions are revised against it.
- **Affects:** FR-MCP-001…005, `MCP_SPECIFICATION.md`, `TESTING_STRATEGY.md`.

### D-055 · 2026-12-08 · Safe destructive operations via MCP

- **Dry run by default** for `delete`, `merge_objectives`, bulk changes and `superseded` content
  changes: returns effects (dependents, objectives with learning progress, removed
  relationships, entity counts) and a **confirmation token** bound to operation, targets and
  revisions; expires after 10 minutes; invalid if any target changed. Execution requires the token.
- **Technical blast-radius limit:** MCP rejects a single operation that would remove or reset
  learning progress of more than N objectives (default 25, configurable); the owner can still
  perform it via the web UI. Independent of agent-side autonomy settings (B§10.2).
- **Reversibility:** soft delete → `restore`; merge → unmerge; content change → revert (D-051);
  purge never available to agents (D-038, D-053).
- **Affects:** FR-MCP-003, `MCP_SPECIFICATION.md`, `SECURITY.md`.

### D-056 · 2026-12-08 · MCP resources and prompts

- **Resources:** read-only resource templates `noetelia://article/{id}`,
  `noetelia://article/{id}/section/{id}`, `noetelia://source/{id}`, plus
  `noetelia://guide/authoring` (Noetelia Markdown dialect, exercise types, change classes,
  conventions), versioned with the API.
- **Tools, not resources:** search, queues, statistics (parameterized, paginated).
- **Prompts:** none in v1; workflow instructions belong in agent configuration/skills (B§10.2).
- **Transport:** see D-047.
- **Affects:** FR-MCP-*, `MCP_SPECIFICATION.md`.

### D-057 · 2026-12-08 · Versioning and release flow

- **Version source (Q-070):** `version` in the root `package.json` is authoritative; all
  workspace packages are `private` without independent versions (CI-enforced). Runtime exposes
  version, commit and build time (`/api/meta`, UI).
- **Numbering (Q-075):** SemVer starting at `0.1.0`; pre-1.0 minors may break (flagged in the
  changelog); `1.0.0` = initial-release scope (Q-090) complete. Post-1.0: major = operator-
  incompatible change (removed config, irreversible migration, API major), minor = features,
  patch = fixes. REST API and sync protocol versioned independently (`/api/v1`). Git tags
  `vX.Y.Z`; image tags `X.Y.Z` and `latest`; no floating `X.Y`/`X` tags.
- **Release flow (Q-071/Q-074):** (1) owner decides readiness and version — manual and
  intentional; (2) release-preparation PR to `develop` bumps the version and finalizes the
  changelog section; (3) release PR `develop` → `main`, merged by the owner = release
  authorization; (4) `main` pipeline: full validation → read version from the commit → guard
  (abort if `vX.Y.Z` tag or `X.Y.Z` image exists for a different commit) → native amd64/arm64
  build and smoke test (D-010) → publish `X.Y.Z` + `latest` → create Git tag `vX.Y.Z` and GitHub
  Release from the changelog → open back-merge PR `main` → `develop`. Re-runs are idempotent
  (existing image for the same commit accepted; continue with tagging). A push to `main` whose
  version is already released for a different commit fails. Tag events never publish.
- **Hotfix:** `hotfix/X.Y.Z` from `main`, patch bump, PR to `main`, same pipeline, back-merge.
- **Back-merge (Q-077):** automated PR `main` → `develop` after every release/hotfix (required
  because merge commits otherwise leave `develop` behind `main` under D-008 up-to-date rules).
- **Merge strategy (Q-079):** task PRs → `develop` squash (one commit per Kanban task, task ID in
  title); release, hotfix and back-merge PRs use merge commits.
- **Affects:** `GIT_WORKFLOW.md`, `CI_CD.md`, `RELEASE_MANAGEMENT.md`, repository setting S-03.

### D-058 · 2026-12-08 · Pipeline safety, tag integrity and supply chain

- **Stale `:dev` prevention (Q-072):** per-branch `concurrency` with cancel-in-progress; a
  pre-publish guard publishes only if the run's commit is still the head of `develop`; `:dev`
  moves only after both architectures pass; every build also gets an immutable `sha-<short>` tag.
- **Stable-tag integrity (Q-073):** GHCR offers no immutable tags (verified 2026-12-08), so the
  D-057 guard compares the existing image's `org.opencontainers.image.revision` with the commit;
  owner enables repository setting **Immutable releases** (S-13) so release tags/assets cannot be
  moved or deleted; GitHub Release notes list image digests.
- **Provenance (Q-078):** GitHub artifact attestations — SLSA build provenance and SBOM —
  attached to images; verifiable with `gh attestation verify`. No separate key management.
- **Scanning:** image vulnerability scan (tool chosen at implementation, SHA-pinned) blocks on
  fixable critical findings and uploads results to code scanning; `pnpm audit`, dependency
  review on PRs, licence check (D-007).
- **Workflow hardening:** all actions pinned to full commit SHAs, updated via bot PRs;
  `permissions: {}` default with per-job grants (`packages`/`attestations`/`id-token` write only
  in publish jobs); no `pull_request_target`; no secrets in PR runs; `zizmor` workflow analysis in
  CI; `CODEOWNERS` covering `.github/workflows/`. Rationale includes the March 2026
  trivy-action tag-rewrite compromise.
- **Reproducibility:** digest-pinned base images (bot-updated), frozen lockfile,
  `SOURCE_DATE_EPOCH` derived from the commit.
- **Affects:** `CI_CD.md`, `SECURITY.md`, `GIT_WORKFLOW.md` (S-13), `RELEASE_MANAGEMENT.md`.

### D-059 · 2026-12-08 · `spec/` contract layout

- **Layout:** `spec/openapi/` (REST incl. sync, `v1.yaml`); `spec/schemas/` (JSON Schema
  2020-12: `content/`, `exercises/`, `events/`, `sync/`); `spec/markdown/` (dialect specification
  and input→AST fixtures); `spec/vectors/` (`fsrs/`, `grading/`, `scheduling/`, `sync/`);
  `spec/mcp/` (generated tool schemas, documentation); `spec/CHANGELOG.md` (contract changes).
- **Source of truth:** OpenAPI and JSON Schemas generated from TypeBox definitions and committed;
  CI drift check fails on divergence. Fixtures and test vectors are hand-maintained references
  for server and clients.
- **Versioning:** stable `$id` per schema including major version (URI base decided later);
  exercise and event types versioned individually; breaking changes require a new major and
  retention of the old one while API v1 is supported; CI breaking-change detection against the
  last release.
- **Consumption:** the mobile project pins a released spec version and runs the same vectors.
- **Affects:** `spec/README.md`, `API_SPECIFICATION.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md`, `CI_CD.md`, `TESTING_STRATEGY.md`.

### D-060 · 2026-12-08 · Kanban ↔ GitHub authority and lifecycle

- **Decision (Q-080):** finalizes `PROJECT_MANAGEMENT.md` §3: one GitHub Issue per implementation
  card, created with the card and cross-linked (card ID, requirement IDs); PRs `Closes #n`; a card
  is done only when its PR is merged with required CI passing (Hermes completion contract
  `NicoTM77/Noetelia`); execution state lives only in Kanban.
- **Board (Q-081):** dedicated `noetelia` board, created only after the owner approves the
  implementation phase. Assignee profiles: `coder` (implementation), `reviewer` (review),
  `ux-designer` (UI concepts), `researcher` (investigation), `legal-advisor` (licence ADRs).
  Cards derive from the roadmap (PRC-PM-002).
- **Affects:** `PROJECT_MANAGEMENT.md`, PRC-PM-*.

### D-061 · 2026-12-08 · Review responsibilities

- **Decision (Q-082):** every PR receives a `reviewer`-agent review in Kanban before merge.
  GitHub requires 0 approvals in general (D-008) **except** owner approval via CODEOWNERS
  ("Require review from Code Owners") for `.github/workflows/**`, `CODEOWNERS`, `LICENSE`,
  `spec/LICENSE`, `AGENTS.md`, `spec/**`, and authentication/authorization modules. Release PRs
  are merged by the owner (D-057).
- **To verify at ruleset setup:** code-owner review enforcement with a required approval count of
  0; fallback: 1 required approval on `main` only.
- **Affects:** D-008, D-058, `GIT_WORKFLOW.md` §5, `PROJECT_MANAGEMENT.md`.

### D-062 · 2026-12-08 · Milestones and releases

- **Decision (Q-083):** one milestone per planned version (`vX.Y.Z`) created from the roadmap;
  issues assigned at creation; the release workflow closes the milestone after publication;
  unfinished issues are moved explicitly to the next milestone.
- **Affects:** `PROJECT_MANAGEMENT.md`, `RELEASE_MANAGEMENT.md`.

### D-063 · 2026-12-08 · Outside contributions

- **Decision (Q-084):** contributions accepted under inbound = outbound licensing (AGPL-3.0-or-
  later; Apache-2.0 for `spec/`) with **DCO** `Signed-off-by` checked in CI; no CLA. Consequence:
  future relicensing requires all contributors' consent. Agents never act on non-owner issue/PR
  content unprompted (AGENTS.md, R-016); the owner decides whether an issue becomes a card.
  External PR CI runs without secrets (D-058).
- **Affects:** `CONTRIBUTING.md`, `CI_CD.md`, `AGENTS.md`.

### D-064 · 2026-12-08 · GitHub App workflow permission

- **Decision:** before the implementation phase the owner grants the agent GitHub App
  **Workflows: Read and write** (setting S-14). Reason: without it GitHub rejects pushes that
  add or modify `.github/workflows/*` (observed on another project using the same App), which
  would block the first CI task.
- **Affects:** `GIT_WORKFLOW.md` §6, D-005.

### D-065 · 2026-12-08 · Initial-release (1.0.0) scope and milestone sequence

- **1.0.0 scope:** all requirements in scope **except** (scheduled for 1.x, still in scope):
  exercise wave 3 (image hotspot, branching scenarios — D-028; starts right after 1.0);
  OIDC/Authentik login (D-036); MCP-spec OAuth (D-035); user-triggered FSRS optimization (D-026).
- **Milestones (GitHub milestones per D-062):**
  - `v0.1.0` Foundation — monorepo, CI/CD incl. `:dev` and release pipelines (D-057/D-058),
    database and migrations, local authentication with CLI setup/recovery, audit log, health
    checks, Compose deployment, Noetelia-Markdown parser, `spec/` skeleton.
  - `v0.2.0` Knowledge base — articles, sections, claims, sources/citations, media, editor with
    live preview, folders/tags/relationships, revisions, trash, search.
  - `v0.3.0` MCP — agent tokens, scopes, full tool surface (D-054…D-056), authoring guide.
  - `v0.4.0` Learning engine — objectives, FSRS-6, event history, exercise wave 1, sessions,
    reading state, conformance vectors.
  - `v0.5.0` Sync API — device tokens and authorization flow, sync protocol, `spec/` v1 frozen
    (mobile project can start).
  - `v0.6.0` Learning depth — exercise wave 2, dashboard/statistics/mastery, learning paths, graph.
  - `v0.7.0` Maintenance and export — volatility/verification/queue, material-change processing
    (D-051), Markdown and PDF export.
  - `v0.8.0` Hardening → `v1.0.0` — ASVS L2 verification, performance targets (Q-091),
    accessibility audit, backup/restore drill, operator documentation; release candidate.
- **Rationale:** highest-risk foundations first (release pipeline, parser); agent content
  creation (0.3) and mobile development (0.5) unblocked early.
- **Affects:** `IMPLEMENTATION_ROADMAP.md`, `PROJECT_SCOPE.md`, D-028. **Amended by D-068.**

### D-066 · 2026-12-08 · Sizing assumptions and performance targets

- **Design volume (10+ years):** 5,000 articles; 50,000 sections; 30,000 objectives; 100,000
  exercises; 20,000 sources; 50 GB media; up to 1,000 reviews/day (~4 million events/10 years);
  1 user, 5 devices, 5 agent tokens.
- **Reference hardware:** 2 CPU cores, 4 GB RAM for application + PostgreSQL; PDF export runs on
  demand, one job at a time; amd64 and arm64.
- **Targets (p95, server-side, load-tested at design volume in 0.8):** article load and answer
  submission < 200 ms; search < 300 ms; session start < 1 s; sync of a typical one-day delta
  < 2 s; initial content download without media < 60 s on the LAN (media fetched afterwards on
  demand).
- **Affects:** NFR-PERF-001…003, `TESTING_STRATEGY.md`.

### D-067 · 2026-12-08 · Accessibility, languages, backup, event retention

- **Accessibility (Q-092):** WCAG 2.2 level AA for the web UI; automated axe checks in CI; manual
  keyboard and screen-reader audit in 0.8; D-028/D-046 provisions included.
- **Languages (Q-093):** UI English first, i18n-ready (D-041); German translation after 1.0.
  Content languages German and English (D-043), extensible by configuration.
- **Backup (Q-094):** built-in nightly backup (database dump + media manifest) into a dedicated
  backup volume for pickup by external backup; retention 7 daily / 4 weekly / 6 monthly;
  RPO ≤ 24 h, RTO ≤ 1 h; CLI restore; automated restore test in CI; continuous WAL archiving only
  via ADR.
- **Event retention (Q-095):** raw learning events retained indefinitely; removal only via purge
  (D-053).
- **Affects:** NFR-ACC-001, NFR-BAK-001, `DEPLOYMENT.md`, `UX_REQUIREMENTS.md`. **Backup amended by D-073** (media pool).

### D-068 · 2026-12-08 · Milestone corrections: staged MCP, early write integrity, spec-v1 freeze semantics (amends D-065)

- **Staged MCP (BR-16):** v0.3.0 delivers agent tokens/scopes, D-055 safeguards, resources and
  authoring guide, and MCP tools for all capabilities existing by then; **objective and exercise
  authoring** (storage, validation, revisions; wave-1 types) is pulled forward into v0.3.0
  without scheduling. Learning read tools ship in v0.4.0, path tools in v0.6.0, maintenance tools
  in v0.7.0. Each milestone's exit criteria include its MCP tools and evaluation tasks; stub tools
  never count as delivered.
- **Write integrity (BR-17):** change classes, revisions, revert and safeguards (D-051/D-052)
  ship with editing in v0.2.0/v0.3.0; learning effects of material changes (D-030) in v0.4.0;
  verification and maintenance queue remain v0.7.0.
- **Spec v1 freeze (BR-17):** from v0.5.0 no breaking changes to v1 (auth flow, sync protocol,
  event types, content AST, exercise schemas of all eleven types); later features are additive
  minor spec versions; clients must ignore unknown fields and entity/event types (binding
  forward-compatibility rule in the contract).
- **Sequencing:** BR-10, BR-11 and BR-12 must be decided before v0.4.0 work starts.
- **Unchanged:** milestone order, 1.0 scope and post-1.0 items of D-065.
- **Affects:** D-065, `IMPLEMENTATION_ROADMAP.md`, `MCP_SPECIFICATION.md`, `API_SPECIFICATION.md`, `OFFLINE_SYNC_PROTOCOL.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md`, `BASELINE_REVIEW.md`.

### D-069 · 2026-12-08 · Reproducible randomness (resolves T-006, BR-10)

- **Primitive:** SHA-256-based derivation, no custom PRNG (SHA-256 is native on all target
  platforms, so parity needs no reimplementation).
  - Shuffle: sort candidates by `SHA-256(seed ‖ candidate_id)` (ties impossible in practice;
    break by candidate ID bytes); subset: first k after shuffle.
  - Bounded integer in `[0, n)`: from `SHA-256(seed ‖ purpose ‖ counter)` with rejection
    sampling (unbiased).
  - Canonical byte encoding: UUIDs as 16 raw bytes, labels/purposes as UTF-8 with length prefix,
    integers as unsigned big-endian of fixed width.
- **Seeds:** the client starting a session generates a random 128-bit session seed and records
  it in `session_start`; representation seed = `SHA-256(session_seed ‖ objective_id ‖ kind)`.
- **Recorded presentation:** review events also store what was shown (options, order,
  generator version), so history and evaluation never depend on recomputation and generator
  upgrades remain safe.
- **Verification:** `spec/vectors/` cover all primitives and every generator; server and clients
  must reproduce them exactly. Due-date spread hash (D-020) uses the same encoding rules.
- **Affects:** D-020, D-029, FR-SES-010, `LEARNING_ENGINE.md`, `EXERCISE_ENGINE.md`, `TESTING_STRATEGY.md`, `spec/`.

### D-070 · 2026-12-08 · Evidence attribution in branching scenarios (resolves T-010, BR-11)

- **Step mapping:** each scenario step explicitly declares the objective(s) it evidences
  (`objective_refs[]`) and its evidence dimension (default `application`); absent a declaration
  the step evidences the scenario's primary objective.
- **Choices:** each choice is author-classified `best` | `acceptable` | `wrong`, with feedback;
  evaluation is deterministic (CON-001).
- **Aggregation:** one review per objective per scenario run: any `wrong` step for that
  objective → Again; else any `acceptable` → Hard; else Good (consistent with D-022).
- **Reach:** only traversed steps produce evidence; untraversed branches produce none.
- **Scheduling:** only active objectives (D-024) receive FSRS reviews; inactive mapped objectives
  receive evidence statistics only.
- **Events:** a `scenario_run` record stores the traversal (steps, choices) and per-step
  outcomes; resulting per-objective review events reference the run; replayable.
- **Timing:** schema (`objective_refs`, `dimension`, choice `classification` + feedback,
  explicit terminal nodes) is part of `spec/` v1 in v0.4.0; runtime/UI remains wave 3 after 1.0.
- **Affects:** D-021, D-022, D-028, FR-EX-*, FR-OBJ-004, `EXERCISE_ENGINE.md`, `LEARNING_ENGINE.md`, `spec/`.

### D-071 · 2026-12-08 · Learning policy bundle v1 (resolves BR-12)

All values form the versioned **policy v1**; later changes create a new policy version and
re-derive projections from the event log (D-020). Language-neutral artifact and vectors live in
`spec/` (D-059).

- **FSRS-6 weights:** default 21 weights as shipped in ts-fsrs 6.0.1 (verified 2026-12-08):
  `[0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542]` — pinned as a `spec/` artifact; never read from a library at runtime.
- **Steps:** learning 1 min → 10 min; relearning 10 min; FSRS-6 short-term (same-day) scheduling enabled.
- **Day boundary:** 04:00 in the user's configured time zone (synchronized setting); intervals
  ≥ 1 day rounded to whole days; due at the day boundary of the due day.
- **Interval spread:** FSRS/Anki fuzz ranges (2.5–7 d ±15 %, 7–20 d ±10 %, > 20 d ±5 %), made
  deterministic via D-069 hashing instead of randomness. Maximum interval 1,095 days (D-023).
- **Urgency (limited sessions):** score = importance weight × (1 − R_now / R_target); weights
  *must remember* 1.5, *should remember* 1.0, *nice to know* 0.6; ties by earlier due date, then ID.
- **New queue:** learning-path/article order → importance → creation time → ID; max 20/day (D-024).
- **Representation selection (D-021):** stability S < 7 d: recognition formats allowed;
  7–30 d: recall preferred; S ≥ 30 d: recall/application only, recognition only if no other
  representation exists.
- **Grading thresholds (D-022):** numeric "close" = within 2× tolerance → Hard; application
  partial score ≥ 0.5 → Hard; partial score = share of correct atomic decisions (pairs,
  categories, positions, blanks).
- **Numeric distractors (D-029):** at least 2× tolerance from the correct value.
- **Mastery display (D-027):** "recent" = last 90 days; "repeated lapses" = ≥ 2 lapses within 30 days.
- **Owner judgement (no external standard):** representation thresholds and importance weights.
- **Affects:** D-020…D-029, FR-ENG-*, FR-SES-*, FR-EX-*, FR-EVAL-*, FR-DASH-*, `LEARNING_ENGINE.md`, `EXERCISE_ENGINE.md`, `TESTING_STRATEGY.md`, `spec/vectors/`.

### D-072 · 2026-12-08 · Absolute lifetime of device refresh tokens (amends D-034; resolves BR-01)

- **Decision:** device refresh-token families have an **absolute lifetime of 365 days**
  (configurable 30–730) in addition to the 180-day idle expiry (D-034); required by the
  ASVS 5.0.0 baseline (D-039). Clients show a notice 14 days before expiry; re-authentication uses
  the system-browser flow. Expiry never discards offline events (queued events sync after
  re-authentication). Agent tokens (D-035) unchanged (optional per-token expiry).
- **Affects:** D-034, `SECURITY.md`, `API_SPECIFICATION.md`, `OFFLINE_SYNC_PROTOCOL.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md`.

### D-073 · 2026-12-08 · Media in built-in backups (amends D-067; resolves BR-02)

- **Decision:** the nightly built-in backup copies new media objects into a deduplicated,
  content-addressed **media pool** in the backup volume **before** creating the database dump,
  so every object referenced by a dump is present. Backup sets = dump + manifest; the pool is
  shared across sets.
- **Pool GC:** objects are removed only when no retained backup set (7 daily / 4 weekly /
  6 monthly) references them.
- **Restore:** verifies every object's SHA-256 against the manifest before the application
  starts; the automated CI restore test (D-067) covers this path.
- **Live media GC:** unreferenced media deleted after a 7-day grace period.
- **Storage:** the backup volume should reside on physically separate storage (deployment
  recommendation, operator choice).
- **Private source copies** are included in backups; they are excluded only from exports (D-044).
- **Affects:** D-016, D-067, NFR-BAK-001, `DEPLOYMENT.md`, `DATA_MODEL.md`, `SECURITY.md`, `TESTING_STRATEGY.md`.

### D-074 · 2026-12-08 · Maintenance-queue priority and verification outcomes (refines D-050; resolves BR-03)

- **Score** = type weight × urgency × importance × activity (no factor can be zero):
  type weight — open feedback flag 3, unverified (no sources) 2, broken source link 1.5,
  verification due 1; urgency — overdue items 1 + days overdue ÷ interval (max 5), else 1;
  importance — highest D-071 weight among dependent objectives (1.5 / 1.0 / 0.6), 1.0 without
  dependents; activity — 1.5 if a dependent objective is actively learned, else 1.0.
  Ties: oldest first, then ID.
- **Outcomes:** `unchanged`/`revised` reset the verification clock (next due = now + class
  interval); `disputed` stays queued with a "disputed" marker, a learner-visible notice on the
  article/objectives (no learning-state effect) and a 30-day re-check; `could_not_verify`
  retries after 7 days and after 3 consecutive failures is flagged "needs owner attention" in
  the web UI. Only `unchanged`/`revised` advance the clock.
- **Feedback flags** close only via explicit `resolve_feedback` with outcome `fixed` |
  `not_an_issue` | `duplicate`, principal and timestamp; flag text retained in history.
- **Affects:** D-033, D-050, FR-MAINT-*, `KNOWLEDGE_MAINTENANCE.md`, `MCP_SPECIFICATION.md`, `UX_REQUIREMENTS.md`.

### D-075 · 2026-12-08 · Citation styles (refines D-045; resolves BR-04)

- **Bundled CSL styles:** APA 7 (author-date, **default**), Vancouver (numeric), IEEE (numeric),
  ISO 690 author-date (German). Official CSL style files (CC-BY-SA-3.0), attribution retained;
  bundled with the application only, never in `spec/` (ADR-0005).
- **Locales:** `en-US` and `de-DE`, selected by the article's content language (D-043).
- **Selection:** global setting with optional per-export override (D-044); sources remain
  CSL-JSON (D-015), so style changes never alter data.
- **Extension:** additional styles by configuration after a per-style licence check.
- **Affects:** D-015, D-044, D-045, FR-SRC-*, FR-EXP-*, `SOURCE_PROVENANCE.md`, `KNOWLEDGE_MANAGEMENT.md`, `TECHNOLOGY_EVALUATION.md`.

### D-076 · 2026-12-08 · Job queue selection, trash auto-emptying, audit after purge (resolves BR-05…BR-07)

- **Job queue (BR-05):** pg-boss vs. Graphile Worker is chosen during v0.1.0 implementation
  against fixed criteria — amd64/arm64 support, maintenance activity, transactional enqueue,
  retry/backoff, scheduled jobs — and documented in `TECHNOLOGY_EVALUATION.md` (D-042 unchanged).
- **Trash auto-emptying (BR-06):** an owner-configured `admin` policy (default **off**); setting
  it is the admin authorization; executed by a system job with one audit entry per run; agents
  can neither change nor trigger it (D-038, D-053).
- **Audit after purge (BR-07):** the audit log stores identifiers and metadata only, never
  content; entries survive purges with references marked `purged`; each purge is itself audited
  (principal, timestamp, object counts, reason) (D-048, D-053).
- **Affects:** D-042, D-048, D-053, `TECHNOLOGY_EVALUATION.md`, `DATA_MODEL.md`, `SECURITY.md`, `KNOWLEDGE_MAINTENANCE.md`.

### D-077 · 2026-12-08 · Revert scope and malware-scanning disposition (resolves BR-08, BR-09)

- **Revert (BR-08):** per-change revert only (D-051); bulk revert only if requested later.
- **Always-on file controls (BR-09):** raster images are decoded and re-encoded, only re-encoded
  renditions are served; SVG sanitized (D-016); PDFs served download-only
  (`Content-Disposition: attachment`); video/audio served with validated container/content type
  and played only via media elements; all media responses carry `X-Content-Type-Options: nosniff`
  and a sandboxing CSP on direct navigation; uploads only by authenticated principals with write
  scope.
- **Optional scanner:** ClamAV as a separate, unmodified sidecar container (Compose profile,
  default off) reached over the network — not shipped in or linked into the application image,
  hence not a D-007 dependency. When enabled, new files remain quarantined until scanned; a
  detection blocks the file, is audited and notified to the owner.
- **Without scanner:** documented ASVS exception (D-039 register) with the always-on controls as
  compensation. Reason: ClamAV's memory footprint (≈1.5–3 GB) exceeds the D-066 reference
  hardware budget.
- **Affects:** D-016, D-039, D-051, D-066, `SECURITY.md`, `DEPLOYMENT.md`, `TECHNOLOGY_EVALUATION.md`, `TESTING_STRATEGY.md`, `RISK_REGISTER.md` R-007.

### D-078 · 2026-12-08 · Frontend budgets, security policy, CODEOWNERS verification (resolves BR-13…BR-15)

- **Responsive design (BR-13):** content-driven breakpoints; tested at reference widths
  360 / 768 / 1024 / 1440 px plus 200 % and 400 % zoom (WCAG 2.2 reflow).
- **Browser budgets (BR-13):** Core Web Vitals "good" at p75 on a throttled mobile profile in
  CI — LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1; initial JavaScript ≤ 250 KB gzip, graph view and
  editor lazy-loaded; session answer feedback ≤ 300 ms p95 including server; next item
  ≤ 100 ms (prefetched).
- **Security policy (BR-14):** short `.github/SECURITY.md` (takes precedence over
  `docs/SECURITY.md` on GitHub): private vulnerability reporting, latest release supported,
  best-effort acknowledgement within 14 days; `CONTRIBUTING.md` links it.
- **CODEOWNERS verification (BR-15):** acceptance criterion of the v0.1.0 CODEOWNERS card — one
  sensitive-path and one ordinary PR on `develop` and `main`. The owner's own sensitive-path PRs
  merge via the PR-only admin bypass (D-008); D-061 fallback applies only if enforcement fails.
- **Affects:** D-008, D-061, D-066, NFR-PERF-*, NFR-ACC-*, `UX_REQUIREMENTS.md`, `TESTING_STRATEGY.md`, `SECURITY.md`, `CONTRIBUTING.md`, `GIT_WORKFLOW.md`, `IMPLEMENTATION_ROADMAP.md`.

### D-079 · 2026-12-08 · Remaining baseline dispositions (resolves BR-18…BR-27)

- **Claim `supports` (BR-22):** directed claim→claim `supports` is a core relationship type,
  presentational only (no algorithmic meaning); distinct from the citation stance `supports`.
  Amends D-018's enumerated list.
- **Libraries (BR-23):** remaining libraries/pins (OAuth server, Argon2id, image/sanitization
  tooling, FSRS adapter, CI tools) are chosen during implementation within D-007, multi-arch
  (D-010) and primary-source evidence; only exceptions or architecture changes return to the owner.
- **Contract completion (BR-18…21, BR-24):** the recommended directions in `BASELINE_REVIEW.md`
  are approved. Exact contracts are completed as specification cards, each producing a spec PR
  with conformance vectors approved by the owner before the dependent implementation starts:
  BR-19 REST conventions and BR-24 Markdown/AST + provenance before v0.2.0; BR-19 MCP part and
  BR-21 merge/unmerge/revert edge cases before v0.3.0; BR-18 sync contract before v0.4.0;
  BR-20 security profiles before acceptance of each affected feature, complete ASVS evidence by v0.8.0.
- **Automation (BR-25):** the agent GitHub App creates back-merge PRs (so CI triggers); no
  automated approvals; the agent merges ordinary task PRs after an approved review and green
  required checks; release PRs to `main` are merged only by the owner. Supersedes the earlier
  S-05 "Off" proposal.
- **PR #1 review (BR-26):** one-time exception — the independent cross-document review plus the
  owner's review of `BASELINE_REVIEW.md` constitute the review of the planning PR; D-061 applies
  from v0.1.0.
- **`AGENTS.md` (BR-27):** owner-approved narrow refresh (precedence, review, DCO, CODEOWNERS).
- **Affects:** D-018, D-057, D-060, D-061, `BASELINE_REVIEW.md`, `IMPLEMENTATION_ROADMAP.md`, `GIT_WORKFLOW.md`, `CI_CD.md`, `RELEASE_MANAGEMENT.md`, `DOMAIN_MODEL.md`, `KNOWLEDGE_MANAGEMENT.md`, `AGENTS.md`.

### D-080 · 2026-12-08 · Section B defaults and implementation authorization

- **Section B (`BASELINE_REVIEW.md`):** the proposed details introduced in the drafts become
  **adjustable defaults**. Agents may implement them; specification cards (D-079) and code
  reviews may refine them without a new owner decision. **Still owner-approved:** anything
  security-relevant, changes to the `spec/` v1 contract after the v0.5.0 freeze (D-068), and
  dependencies requiring a D-007 licence exception. Where Section A decisions (D-068…D-079)
  differ, they prevail.
- **Implementation authorized (ends CON-012 planning phase):** implementation and Kanban/GitHub
  task creation are authorized per `IMPLEMENTATION_ROADMAP.md` (D-060). Agents work only from
  assigned Kanban cards; the card list for each milestone is shown to the owner before creation.
- **Review path:** the PR recording this decision uses the owner-approval path of D-079/BR-26
  once more (owner approves on GitHub, Axiom merges); D-061 applies to all following PRs.
- **Affects:** CON-012, D-060, D-061, D-079, `AGENTS.md`, `PROJECT_SCOPE.md`, `README.md`, `docs/README.md`, `BASELINE_REVIEW.md`.

### D-081 · 2026-12-09 · Noetelia-Markdown parser policies: empty constructs, inline nesting, empty display math

- **Context:** the parser card (v0.1-9, PR #23) met three points where the dialect specification
  (D-079, `spec/markdown/`) was silent. The owner approved the recommended rules on 2026-12-09
  (PR #23 comment 7533701684; Kanban card `t_e8e19c46`). Bounded owner authorization for the
  corresponding post-freeze edits of `spec/` only (v1 is not frozen before v0.5.0, D-068).
- **(a) Empty constructs are omitted from the normalized AST.** A construct without content after
  parsing — empty quote, list item, callout, details or claim container, a paragraph, emphasis,
  strong, `link` or `internal_link` with nothing to show — produces no node and no error. A list
  whose items are all omitted is omitted. Required-label validation is unchanged (an empty
  `claim`/`details` label stays `missing_label`), errors inside omitted constructs are still
  reported, and a block citation never re-anchors across an omitted immediate sibling: it reports
  `citation_missing_anchor`.
- **(b) Inline nesting is bounded.** Emphasis, strong, links and text directives nested deeper than
  16 levels are rejected with `limit_exceeded` (`details.limit` `nesting_depth`, `max` 16). The
  depth is counted per inline content, separately from the container depth of §2.5.
- **(c) `$$` around nothing is literal text.** An opening `$$` line and a closing `$$` line with
  no content (or only blank lines) between them are not a math block; the two delimiter lines
  become one paragraph of literal text.
- **Alternatives rejected:** treating empty constructs, over-deep inline nesting or empty display
  math as new errors (more error codes in a contract not yet released); re-anchoring a citation
  to the nearest earlier block (it would silently support the wrong content).
- **Affects:** FR-KB-*, NFR-SEC-005, D-012, D-014, D-079, ADR-0001, `spec/markdown/noetelia-markdown-1.md`
  (§2.5, §3.5, §4.9, §6.1, §7.2, §7.4), `spec/markdown/provenance-1.md` §3.3, `spec/markdown/fixtures/`,
  `spec/CHANGELOG.md`, `packages/content/README.md`. **ADR:** none (no architecture change).

### D-082 · 2026-12-08 · SEC-P1 disposition: session, cookie, CSRF, throttling, password and link parameters

- **Decision:** the owner approved, in full and with these exact values, the SEC-P1 proposal made on
  card v0.1-8 (Kanban `t_001fd3b1`, issue #10); the approval is recorded on that card and refers
  to all ten items. Single interactive owner user (D-037); values are typed, validated
  configuration whose defaults are these (bounds in `docs/SECURITY.md` §2.2):
  1. **Session idle timeout** 24 h of inactivity.
  2. **Session absolute timeout** 30 days from login, never extended; the session identifier is
     new at every login and every session is individually revocable.
  3. **Cookie** `__Host-` prefixed name, `HttpOnly; Secure; Path=/; SameSite=Lax`, no `Domain`.
     `Lax` lets a link from another site (CLI login link, Hermes link) arrive signed in; request
     forgery protection rests on item 4, not on `SameSite`.
  4. **CSRF** per-session synchronizer token (returned by the session endpoints, sent as
     `X-CSRF-Token` on unsafe methods) plus an `Origin`/`Sec-Fetch-Site` check against the
     configured public origin; failure is 403 `csrf_failed`. Bearer-authenticated requests are
     exempt (`API_SPECIFICATION.md` §4.3).
  5. **Throttling** progressive delay, 429 `rate_limited` with `Retry-After`, applied before
     credential verification and identical for correct and wrong credentials. Per account: 3
     free consecutive failures, then a lockout of min(2^(n−3) s, 900 s); reset by a successful
     login or after 1 h without failures. Per source address: 10 free failures, then the same
     progression capped at 900 s. The source address is the trusted-proxy-resolved client address.
  6. **Password** minimum 15 (D-036), maximum 256 characters, no composition rules, no Unicode
     normalization (the UTF-8 bytes are hashed as given).
  7. **Argon2id** 19 MiB / t = 2 / p = 1 (D-036 baseline); parameters are stored in the PHC string
     and a changed target triggers a rehash at the next successful login.
  8. **Blocklist** bundled offline list generated from the MIT-licensed SecLists common-password
     lists (entries of at least 15 characters) plus project strings; checked whenever a password
     is established or changed; licence, source commit and checksums are recorded in the
     repository (`apps/server/src/auth/data/README.md`).
  9. **CLI setup/recovery** (D-036) `noetelia auth setup` creates the owner and `noetelia auth
     recover` re-issues access; each prints a single-use link valid for 15 minutes whose token is
     stored only as a digest. The token travels in the URL fragment, so it stays out of request
     logs and `Referer`; the web page posts it to the exchange endpoint. Issuing a link revokes
     nothing; using it requires setting a policy-conforming password and revokes every earlier
     session.
  10. **Trusted proxy** explicit `TRUSTED_PROXIES` (IPs/CIDRs, default none, so forwarded headers
      are ignored) and `PUBLIC_ORIGIN` (required; `https`, `http` only for localhost).
- **Does not waive:** independent review, exact-head CI, or the owner's GitHub approval of the
  owner-gated security PR. Library choice (Node's maintained `node:crypto` Argon2, no new
  dependency) and the design details not listed here are implementation decisions of card v0.1-8.
- **Affects:** FR-AUTH-002/006/008, NFR-SEC-001/004/008…010, D-036, D-037, D-079 (SEC-P1 closed),
  `SECURITY.md` §2, §7, §9, §10, `DEPLOYMENT.md` §4, `DATA_MODEL.md` §2/§9, `API_SPECIFICATION.md`
  §4.2/§4.3.

### D-083 · 2026-12-09 · Sign-in pages in v0.1.0 and their SEC-P4 header profile

- **Decision:** on review finding 2 of card v0.1-8 (Kanban `t_001fd3b1`, issue #10) the owner chose
  to deliver the pages in that card rather than defer them (the approval is recorded on the card).
  The server serves two minimal static pages, `/login` and `/auth/link` (the target of the CLI
  setup/recovery link), plus one same-origin script (`/auth/assets/auth.js`) and one style sheet
  (`/auth/assets/auth.css`). They add no framework or dependency and no application UI; the web
  application card brings the application UI and its own, wider browser-hardening profile.
- **SEC-P4, scoped to these four URLs (approved):**
  `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` (already sent on every
  response) and `Cache-Control: no-store`. No inline script or style; no external origin.
- **Behaviour (approved):** the pages submit through the existing REST API (`auth.login`,
  `auth.link.redeem`, `auth.session.get`, `auth.logout`); the setup/recovery token is read from the
  URL fragment and removed from the address bar before anything else happens, and is kept only in
  memory. The pages add no new credential, cookie or storage.
- **Does not decide:** the CSP/header profile of the application UI, KaTeX, media or video
  embedding, and the proxy header ownership contract: SEC-P4 stays *Proposed* for everything
  except these four URLs. It does not waive independent review, exact-head CI, or the owner's
  GitHub approval of the owner-gated PR.
- **Affects:** FR-AUTH-002/006, NFR-SEC-004/008, D-036, D-082 (item 9), `SECURITY.md` §2.1, §4.1,
  §9.1, `DEPLOYMENT.md` §4.

### D-084 · 2026-12-11 · Browser security profile of the application UI (SEC-P4, BR-20)

- **Decision:** the owner adopts `SECURITY.md` §4.3 (card v0.2-1, issue #32, PR #48) as the browser security profile of the application UI: safe rendering of the canonical AST, the Content-Security-Policy and the other response headers, proxy header ownership, the outbound-request boundaries, the CodeMirror style mechanism (nonce, no `'unsafe-inline'`) and the theme bootstrap (blocking same-origin script). It completes SEC-P4 for the application UI; the four sign-in page URLs keep D-083.
- **Browser matrix (§4.3.6), with the owner's refinements:** pinned Chromium, Firefox and WebKit run automatically on every PR (Tier 1). Before each minor release real Safari on macOS and on iOS/iPadOS is smoke-tested manually; Chrome on Android is included only if Android support is promised. Previous-major desktop versions are best-effort until consistently verified; unverified coverage is not promised.
- **Link checker (§4.3.3):** approved only as the *minimum policy* of a possible future owner-opt-in link checker. Before any server-side fetching of URLs derived from content, a separate security review and an owner-approved spec PR are required. v0.2 stores and displays source URLs and never fetches them.
- **CI:** `Browser security tests` becomes a required check on `develop` only after PR #48 has been merged and the context has been verified on a docs-only PR that targets `develop`; no ruleset change before that evidence. This decision does not make it required on `main`.
- **Ownership:** card v0.2-11 owns fail-closed handling of the production `publicOrigin`.
- **Does not waive:** independent review, exact-head CI or the owner's GitHub code-owner approval of the owner-gated PR. A CSP reporting endpoint and Trusted Types remain unspecified.
- **Affects:** BR-20, SEC-P4, D-041, D-078, D-079, D-083, `SECURITY.md` §4.3/§9, `CI_CD.md`, `TESTING_STRATEGY.md` §7, `UX_REQUIREMENTS.md` §5, `DEPLOYMENT.md` §5.

### D-085 · 2026-12-11 · Media storage and purge safeguards: owner decisions O-1…O-9 (SEC-P5, BR-20)

- **Decision:** on the specification card v0.2-2 (Kanban `t_82833b50`, issue #33, PR #46; the
  approval is recorded on the card) the owner decided the nine open points of
  `MEDIA_STORAGE.md` §11:
  - **O-1 (collection):** seven days is the **default minimum age** for collection. Collection is
    run by an **owner-triggered host CLI** (`noetelia media gc`) with a **dry run** that reports
    counts and reclaimable bytes. A **schedule** is a later addition, **opt-in and off by
    default**. This resolves the wording of D-016 ("on owner trigger") and D-073 ("deleted after a
    7-day grace period"): age makes a copy eligible, the owner's trigger removes it.
  - **O-2 (purge, security):** **no expedite in v0.2.** A copy with no retained reference is
    withdrawn immediately at purge and physically unlinked at the next owner-triggered collection
    after the grace period. The purge confirmation discloses both times.
  - **O-3 (copies):** **Option A, separate copies:** no adoption or deduplication in v0.2; every
    upload has its own never-reused copy ID and files. The invariants, examples, vectors, tests and
    documents are reconciled accordingly.
  - **O-4 (REST):** the proposed additions are approved (`attachment_unavailable`,
    `upload_expired`, `upload_timeout` with 408 in `transient`, `media_file_missing`; members
    `attachments` and `limit`), with **per-outcome idempotency and retry behaviour**. A retry is
    **user-initiated**; a client does not replay these requests blindly or automatically.
  - **O-5 (visibility):** private source copies are **excluded from export**. The designation API
    for non-PDF private source copies is **deferred to the media endpoint card** (v0.2-7).
  - **O-6 (backups):** backup retention is kept. Purged media can remain in backups **up to six
    months** and can come back if a backup taken before the purge is restored; this is disclosed.
    The restore procedure is **deferred to the backup card** (BR-02 remainder).
  - **O-7 (sync):** sync clients must **drop withdrawn media IDs at the logical purge**; a copy that
    is still referenced gets **no tombstone**. The wire format is **deferred to the sync contract**
    (BR-18).
  - **O-8 (AV metadata):** unstripped MP4/M4A metadata is **accepted for v0.2**, with a **visible
    warning, including on export**.
  - **O-9 (numeric defaults, security):** the §2 numeric limits are approved as **adjustable
    starting defaults**. **Endpoint acceptance** must verify the reference-hardware bounds and that
    reservation holds under concurrent uploads, a missing `Content-Length` and generated
    renditions (SEC-P5).
- **Does not waive:** independent review, exact-head CI or the owner's GitHub code-owner approval
  of the owner-gated PR (`spec/**`, SEC-P5); the specification is not final until that approval.
  Defers, without deciding: the non-PDF private-copy designation API (v0.2-7), the media
  tombstone wire form (sync contract), the restore procedure after a pre-purge backup (backup
  card) and the purge confirmation wording (v0.2-9).
- **Affects:** BR-20, BR-02 (remainder), SEC-P5, D-016, D-044, D-053, D-073, D-076, D-077, D-079,
  D-080, `MEDIA_STORAGE.md`, `SECURITY.md` §5/§7/§9, `DATA_MODEL.md` §2, `API_SPECIFICATION.md`
  §8/§9, `DEPLOYMENT.md` §3/§7, `KNOWLEDGE_MAINTENANCE.md` §5, `spec/openapi/media-policy.json`,
  `spec/vectors/media/lifecycle.json`.

### D-086 · 2026-12-11 · REST wire form of the dry-run confirmation (D-6) and claim writes (G-1) for the v0.2.0 contract

- **Decision:** on the specification card v0.2-14 (Kanban `t_e62bf48f`, issue #45, PR #50; the
  approval is recorded on the card) the owner accepted the recommendations for two points:
  - **D-6 (REST wire form of the R7 safeguards, security):** the `confirmation_token` of a dry run
    and the free-text `reason` of a `DELETE` stay **out of URLs and query strings**; both travel in
    **request headers** (`X-Confirmation-Token`, `X-Delete-Reason`). There is **no security
    exception**. The token is bound to the operation, the target, the `If-Match` revision, the
    authenticated session and a fingerprint of the exact request that was previewed (including
    `change_class` where applicable). The form is for the session principal; the agent type stays
    excluded from these operations (R7) until the MCP wire card.
  - **G-1 (claim writes):** `claim.create`, `claim.update` and `claim.delete` are **removed** from
    the v0.2 scope matrix; `claim.list` and `claim.get` stay. Claim edits go through the
    authoritative section Markdown, and the derived claim data is updated in the revision
    transaction.
- **Does not waive:** independent review, UX sign-off, exact-head CI or the owner's GitHub
  code-owner approval of the final `spec/**` changes of PR #50. It is not approval of the
  whole-article document (P-1), of the claim-removal rule that follows from G-1 (P-2) or of the
  purge disclosure; those stay proposals in `API_SPECIFICATION.md` §14.4 until that approval.
- **Affects:** FR-API-001/004, NFR-SEC-004, D-013, D-014, D-051, D-055, D-077, `SECURITY.md`
  (ASVS V14.2.1), `API_SPECIFICATION.md` §4.2 R7 and §14, `spec/openapi/scope-matrix.json`,
  `spec/openapi/v1.yaml`, `spec/vectors/rest/scope-decisions.json`.

### D-087 · 2026-12-18 · Bounded pre-v1 policy for `spec/` code ownership (amends D-061)

- **Decision:** the owner requested (Kanban card `t_01d06c19`) that routine pre-v1 contract
  changes stop requiring the owner's code-owner approval, without weakening review of the
  changes that matter:
  - The blanket `/spec/` entry of `.github/CODEOWNERS` is **removed until the v1 contract
    freeze**. `/spec/LICENSE` and `/spec/openapi/scope-matrix.json` stay explicit `CODEOWNERS`
    paths; every other existing pattern (workflows and `.github/`, `CODEOWNERS`, `LICENSE`,
    `AGENTS.md`, authentication/audit modules and their migrations) is unchanged.
  - A **routine, compatible** spec change (additive, clarifying or corrective, with no effect on
    authorization, security or data exposure) may land with its implementation and tests in one
    PR, subject to the independent `reviewer`-agent review and every required CI check on the
    exact head.
  - **No blanket exception for security or compatibility changes.** Authorization/scope
    changes, security-sensitive changes, data exposure, breaking changes to a published contract
    and `spec/LICENSE` keep the owner's explicit approval. Outside the two paths that
    `CODEOWNERS` enforces this is a procedural gate: the PR requests the owner's review, the
    reviewer agent verifies the classification and does not release the merge before the owner
    has approved, and a doubtful change is never classified as routine.
  - **v1 contract-freeze checklist step:** the milestone that freezes the v1 contracts (`v0.5.0`,
    D-068; no later than before `1.0.0`) restores the blanket `/spec/` entry and verifies it
    (`RELEASE_MANAGEMENT.md` §3).
- **Does not change:** the branch rulesets, required checks, DCO, the reviewer-agent requirement
  (D-061), or the D-079 specification cards for new contract areas (sync, MCP wire conventions,
  merge/unmerge/revert, security profiles), which keep the owner's approval before the dependent
  implementation starts.
- **Effective:** on the owner's code-owner approval and merge of the PR that records it (the PR
  edits `.github/CODEOWNERS` and so needs that approval). `CODEOWNERS` is read from the base
  branch, so that PR is itself still evaluated under the old rules.
- **Affects:** D-061, D-079, D-080, `.github/CODEOWNERS`, `GIT_WORKFLOW.md` §5,
  `RELEASE_MANAGEMENT.md` §3, `API_SPECIFICATION.md` §14.1 and §14.6,
  `IMPLEMENTATION_ROADMAP.md`, `TESTING_STRATEGY.md`, `SECURITY.md`, `CONTRIBUTING.md`.
