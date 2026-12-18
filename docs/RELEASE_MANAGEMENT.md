# Release management

> **Status:** Draft for baseline review (2026-12-08).
> Decisions cited below are approved in `DECISION_LOG.md`; this document does not authorize implementation or a release.

**Owns:** Application versioning, release and hotfix procedure, tagging, GitHub Releases, changelog, back-merge, and compatibility policy. CI workflow implementation is owned by `CI_CD.md`; branch conventions by `GIT_WORKFLOW.md`.

**Requirements in scope:** PRC-REL-001…004 (`NON_FUNCTIONAL_REQUIREMENTS.md`).

**Decision sources:** D-057 (versioning/release flow), D-058 (pipeline integrity and provenance), D-059 (contract versioning), D-065 (initial release scope/milestones), D-066 (performance targets), D-067 (accessibility and backup/restore targets). Release allocation is tracked in `IMPLEMENTATION_ROADMAP.md` and `REQUIREMENTS_TRACEABILITY.md`.

## 1. Versioning

- **[Approved, D-057]** The root `package.json` `version` is the authoritative application version. Workspace packages are private and have no independent versions; CI enforces this. Runtime metadata exposes version, commit and build time through `/api/meta` and the UI.
- **[Approved, D-057]** Use Semantic Versioning, beginning at `0.1.0`. Before `1.0.0`, minor releases may contain breaking changes; identify those explicitly in the changelog. `1.0.0` denotes completion of the initial-release scope in D-065, not merely a version-number decision.
- **[Approved, D-057]** After `1.0.0`, major versions indicate operator-incompatible changes (removed configuration, irreversible migration or API major); minor versions add features; patch versions contain fixes.
- **[Approved, D-057]** Application versions, Git tags (`vX.Y.Z`), stable image tags (`X.Y.Z` and `latest`), and release notes must agree. Do not publish floating `X.Y` or `X` image tags. The `develop` image uses `:dev` and each build also receives an immutable `sha-<short>` tag (D-058).
- **[Approved, D-057/D-059]** REST API and sync protocol version independently of the application (`/api/v1`). Contract schemas use major-versioned stable `$id`s; breaking contract changes require a new major, and the previous major is retained while API v1 is supported. Exercise and event types are versioned individually. CI checks contract compatibility against the last release.
- **[Requirement, PRC-REL-004; NFR-UPG-001]** Define and test supported upgrades between released versions. Database migrations are forward-only; test them on representative data. A release must have documented installation/upgrade instructions, and backup and restore coverage as required by NFR-DEP-006 and NFR-BAK-001. API and data migration details belong to `API_SPECIFICATION.md`, `DATA_MODEL.md`, and `DEPLOYMENT.md`.

## 2. Stable release procedure

1. **Owner authorization.** The owner explicitly determines readiness and assigns the version. No agent or automated workflow decides that a release is ready (PRC-REL-001; D-057).
2. **Prepare on `develop`.** Open a release-preparation PR to `develop`: update the root package version and finalize the corresponding changelog section. Validate the PR under the normal required CI checks; PR workflows do not publish images (PRC-CI-001…006).
3. **Promote.** Open a release PR from `develop` to `main`. The owner merges it; that merge is the release authorization. Release PRs use a merge commit (D-057). `main` contains approved stable releases only; do not push directly (PRC-GIT-001; `GIT_WORKFLOW.md`).
4. **Validate and publish from the released commit.** The `main` pipeline performs full validation, reads the version from the commit's `package.json` (not from a tag that may not yet exist), and stops if the `vX.Y.Z` Git tag or `X.Y.Z` image already exists for a different commit. It builds and smoke-tests `linux/amd64` and `linux/arm64` natively; if either fails, publish nothing. On success it publishes `X.Y.Z` and `latest` from the same image, creates Git tag `vX.Y.Z`, and creates the GitHub Release from the changelog. Tag events do not trigger duplicate publication. (D-010, D-057, D-058; PRC-CI-009/010.)
5. **Back-merge.** After each release, automation opens a `main` → `develop` back-merge PR, using a merge commit; resolve any conflicts through that PR (D-057). This keeps release changes and version metadata represented on the integration branch.

A rerun for the same released commit is idempotent: an existing image for that commit is accepted and reused, never rebuilt or re-pointed, and processing continues with tagging (so the recorded digests stay those of the published tags). A push to `main` whose version is already released for another commit must fail, not move the tag or replace the stable image (D-057/D-058). Repository release-tag and asset immutability is an owner-applied setting (S-13 in `GIT_WORKFLOW.md`).

**Implementation status.** Step 4 is implemented as `.github/workflows/release.yml` (skeleton, `CI_CD.md` §5.1): validation, version from the commit, tag/image/changelog guards, native builds, smoke tests and the image vulnerability scan (fixable critical findings block, before any tag), publication of `X.Y.Z`/`latest`/`sha-<short>` with attestations, Git tag and GitHub Release with image digests. A `workflow_dispatch` run and the pull-request check `Release dry run` execute everything except publication. A release needs a root `package.json` version of at least `0.1.0` and a `CHANGELOG.md` section `## [X.Y.Z]` (or `## X.Y.Z`), both prepared in the release-preparation PR; the workflow fails closed without them. Milestone closing and the back-merge PR (step 5) are not automated yet.

## 3. Readiness and validation

- **[Requirement, PRC-REL-001/002; PRC-CI-003/006]** Release only after explicit owner readiness/version approval, required validation passes on the exact release commit, and version/tag/image/release-note traceability is established.
- **[Approved, D-057/D-058]** Publication is gated on full validation, tag/image collision checks, successful native build and smoke test on both supported architectures. Supply-chain attestations (SLSA provenance and SBOM), image vulnerability scanning and workflow/security checks follow D-058 and are specified in `CI_CD.md`.
- **[Proposed operational checklist]** Before the owner merges the release PR, confirm the changelog and upgrade/operator documentation are complete, the supported migration path and recovery guidance have been exercised, and the milestone's acceptance evidence is linked. For `1.0.0`, verify D-065 scope and its hardening sequence, including ASVS L2 verification, performance targets (D-066), WCAG 2.2 AA audit, and backup/restore drill (D-067). This checklist organizes existing requirements and decisions; it does not add release scope.
- **[Approved, D-087] v1 contract-freeze checklist step:** in the release-preparation work of the milestone that freezes the v1 contracts (`v0.5.0`, D-068; no later than before `1.0.0`), restore the blanket `/spec/  @NicoTM77` entry in `.github/CODEOWNERS` (placed before the explicit `/spec/LICENSE` and `/spec/openapi/scope-matrix.json` entries, which stay), remove the bounded pre-v1 policy wording of `GIT_WORKFLOW.md` §5 and the matching references in `API_SPECIFICATION.md` §14.1 and §14.6 (restore "a handler PR never changes `spec/openapi/`"), `CONTRIBUTING.md`, `TESTING_STRATEGY.md` and `SECURITY.md`, and verify the effective rule: a test PR touching an ordinary `spec/` path must require the owner's code-owner review on `develop` (and on `main` once verified). The freeze is not complete until this step is done and recorded.

## 4. Failure handling

- A failed validation, architecture build, smoke test, collision/integrity guard or publication prerequisite blocks publication (PRC-CI-006; D-057/D-058). Fix the cause through the applicable PR and rerun validation; do not bypass checks or manually replace a stable tag/image.
- If publication partially completes, reruns for the same commit follow the idempotent behavior above. If an existing version points to a different commit, stop and require owner investigation; do not reuse that version for new content.
- **[Proposed, pending implementation detail]** Record the failed run and affected commit, identify which artifacts (if any) were published, and have the owner decide whether to resume the same release or prepare a new version. Do not describe a rollback or deletion mechanism as available: immutable releases and stable artifact integrity prohibit silently moving published references. Operational recovery mechanics belong in `CI_CD.md` and `DEPLOYMENT.md`.

## 5. Hotfix procedure

1. The owner determines urgency, readiness and the next patch version; no autonomous hotfix release.
2. Create `hotfix/X.Y.Z` from the current `main` release, apply the narrowly scoped fix, update the authoritative package version and changelog, and open a PR to `main`.
3. Run the same required validation as a normal release. The owner merges the hotfix PR with a merge commit as release authorization; the resulting `main` commit goes through the same collision/integrity guards, native multi-architecture builds, smoke tests and publication pipeline and is the tagged release state.
4. After publication, open and complete the automated `main` → `develop` back-merge PR. Verify the fix and release metadata are present on `develop`.

These steps follow D-057/D-058 and the `main` source-branch rule in `GIT_WORKFLOW.md`; hotfixes do not bypass release gates.

## 6. Changelog and release record

- Maintain user-facing release notes in the repository changelog; finalize each release section in the release-preparation PR. The GitHub Release is generated from that changelog (D-057).
- Explicitly flag pre-1.0 minor releases that include breaking changes (D-057). Include the released version and relevant migration, compatibility, security, and operator-impact information where applicable.
- GitHub Release notes list image digests (D-058). Images carry version and commit metadata (PRC-CI-010); attestations and SBOM are attached and verifiable as specified in D-058.
- Keep milestone-to-release grouping aligned with the roadmap: each planned version has a GitHub milestone and implementation issues are assigned at creation. After publication the release workflow closes the milestone; unfinished issues move explicitly to the next milestone, not silently to done. The Git tag plus GitHub Release on `main` represent the released state (D-062; `PROJECT_MANAGEMENT.md`).

## 7. Compatibility and release milestones

- **Application compatibility:** apply the SemVer rules above. For each release, state whether operator configuration, API contracts, persisted data/migrations, and clients are compatible; document breaking changes and required upgrade steps. Do not infer reversibility of a migration. Migration compatibility is owned in detail by `DATA_MODEL.md` and `DEPLOYMENT.md` (NFR-UPG-001).
- **API and sync compatibility:** independent of application version; evolve `/api/v1` and its versioned contracts under D-059. A breaking contract change requires a new major and retention of the prior major while API v1 is supported. Mobile clients pin a released spec version and run shared vectors (D-059; `MOBILE_INTEGRATION_REQUIREMENTS.md`).
- **Initial release sequence [Approved, D-065]:** `v0.1.0` Foundation; `v0.2.0` Knowledge base; `v0.3.0` MCP; `v0.4.0` Learning engine; `v0.5.0` Sync API; `v0.6.0` Learning depth; `v0.7.0` Maintenance and export; `v0.8.0` Hardening, then `v1.0.0` initial release after the defined release scope and checks are complete. The detailed feature allocation is owned by `IMPLEMENTATION_ROADMAP.md`.
- **Initial 1.0 exclusions [Approved, D-065]:** exercise wave 3, OIDC/Authentik login, MCP-spec OAuth, and user-triggered FSRS optimization remain in scope but are scheduled for 1.x. Do not silently treat these as removed requirements.

## Source references

- `docs/source/ORIGINAL_BRIEF.md` §20–21 (CI publication and release management).
- `NON_FUNCTIONAL_REQUIREMENTS.md`: PRC-REL-001…004, PRC-CI-001…010, NFR-DEP-006, NFR-BAK-001, NFR-UPG-001.
- `DECISION_LOG.md`: D-010, D-057…D-059, D-062, D-065…D-067.
- `GIT_WORKFLOW.md`, `CI_CD.md`, `PROJECT_MANAGEMENT.md`, `IMPLEMENTATION_ROADMAP.md`, `API_SPECIFICATION.md`, `DATA_MODEL.md`, `DEPLOYMENT.md`, `MOBILE_INTEGRATION_REQUIREMENTS.md`.

> **[Approved, D-079]** Release PRs to `main` are merged only by the owner; back-merge PRs are created by the agent GitHub App.
