# Learning engine

> **Status:** Not started — placeholder declaring ownership. Do not implement from this document.

**Owns:** Scheduler (algorithm, parameters, versions), evidence model and mastery dimensions, lifecycle/activation, sessions, remediation data, prerequisite logic, statistics; language-independent specification.

**Requirements in scope:** FR-OBJ-*, FR-ENG-*, FR-LIFE-*, FR-SES-*, FR-REM-*, FR-PATH-004/005, FR-MOB-014

**Blocking questions:** Q-020…Q-031 (see `OPEN_QUESTIONS.md`)

## Approved inputs

- Scheduling foundation: ADR-0002 (D-020).
- One state per objective, evidence dimensions, stage-dependent representation selection: D-021.
- Outcome → grade mapping policy v1: D-022.
- Importance → desired retention, prioritization, max interval: D-023.
- Objective lifecycle, reading state, activation rules: D-024.
- Out-of-schedule practice, practice-only mode: D-025.
- Parameter optimization (post-initial release; CON-001 clarification): D-026.
- Mastery model and display: D-027.
- Relearning after material change: D-030.
- Prerequisite handling and derived paths: D-031.

## Planned outline

1. Scheduler specification
2. Evidence and grading model
3. Mastery estimation
4. Lifecycle and activation
5. Session generation
6. Prerequisite analysis
7. Versioning and test vectors
