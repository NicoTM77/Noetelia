# ADR-0005: Use citeproc-js under AGPL-3.0-or-later for citation formatting

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision log:** D-045
- **Requirements:** FR-SRC-001…009, FR-EXP-001…005, NFR-MAINT-001, NFR-SEC-007
- **Policy:** D-007 (AGPL dependencies require an ADR), D-011 (project licence AGPL-3.0-or-later)

## Context

Human-readable citations and bibliographies (web display, Markdown and PDF export) are rendered
from CSL-JSON source data (D-015). citeproc-js (Juris-M) is the established CSL processor for
JavaScript (used e.g. by Zotero; npm package `citeproc`, v2.5.0, actively maintained).

Licence verification (2026-12-08, `LICENSE` in `Juris-M/citeproc-js`): the software may be used
under **EITHER** the Common Public Attribution License, version 1 or any later version, **OR** the
GNU Affero General Public License, **version 3 or any later version**. The npm metadata
`CPAL-1.0 OR AGPL-1.0` is inaccurate with respect to the AGPL version; the licence file governs.

## Decision

Noetelia uses citeproc-js under the **AGPL-3.0-or-later** option, which is the same licence as
the application (D-011). CSL style and locale files are taken from the official CSL repositories
(CC-BY-SA-3.0 styles; attribution retained) and bundled only with the application, never in
`spec/` (Apache-2.0). The licence choice and attribution are recorded in the third-party notices.

## Alternatives considered

- `@citation-js/plugin-csl` (MIT) — wraps citeproc-js; same underlying licence.
- Built-in formatter for one or two styles — retained as fallback if citeproc-js becomes unusable.

## Consequences

- Permissible under D-007 by this ADR; no impact on contract artifacts in `spec/`.
- CI licence check must allow-list `citeproc` with this ADR reference.
