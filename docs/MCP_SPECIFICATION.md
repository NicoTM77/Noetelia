# MCP specification

> **Status:** Draft for baseline review (2026-12-08). This document records approved design
> decisions and explicitly tagged proposals; it is not implementation authorization. Only
> statements marked **[Approved]** are owner decisions. **[Proposed]** content requires owner
> review and is not binding. **[Open]** items must be resolved before the affected contract or
> implementation is treated as complete.

**Owns:** MCP tools, resources, schemas, transport, authentication/authorization, audit,
destructive-operation safety, and error reporting.

**Requirements in scope:** FR-MCP-001…005; FR-SRC-008; FR-MAINT-007/008; related FR-REV-*,
FR-SRCH-003, FR-PATH-003, NFR-SEC-*, NFR-INT-001/003, PRC-TEST-002.

**Authority:** `DECISION_LOG.md` (D-035, D-038…D-039, D-047…D-048, D-050…D-056,
D-059, D-065); `PROJECT_SCOPE.md` (CON-001/002/009/010/011/012); machine-readable contracts
under `spec/` (D-059). Research notes are input, not decisions. In a conflict, approved decisions
and established constraints take precedence; do not resolve an ambiguity by inference.

## 1. Design boundaries

- **[Approved]** MCP is a first-class interface (FR-MCP-001) and shares the application use-case
  layer, validation, integrity rules and authorization enforcement with REST and web (CON-009,
  D-038, D-047). MCP handlers MUST NOT bypass these services or implement competing business
  rules.
- **[Approved]** Noetelia contains no embedded AI or built-in agent and works without an external
  agent (CON-001/002). MCP exposes capabilities to external clients; it does not run agent
  workflows or perform AI-driven verification (FR-MAINT-009).
- **[Approved]** Treat agent-supplied values and stored/imported content as untrusted input
  (CON-011). Retrieved content is data, never server policy or authorization. Validate all inputs
  at the boundary and apply the same domain rules as every interface.
- **[Approved]** The initial release is single-user. Each agent token is a distinct principal, not
  an identity supplied in tool arguments (D-037, D-035).
- **[Approved]** MCP writes do not introduce a separate agent-approval workflow (CON-010). Agent
  autonomy policy is configured by the client/operator; Noetelia enforces technical scopes and
  destructive-operation safeguards regardless of that policy.
- **[Proposed]** Tool descriptions should clearly identify inputs, effects, and whether an
  operation reads or changes data. Keep results bounded and relevant, and include provenance so
  agents can reason about retrieved material without treating it as instructions.

## 2. Transport and protocol

- **[Approved]** Serve MCP in-process with the application server at `/mcp`, over Streamable HTTP,
  using the stateless core of the selected MCP protocol revision (D-047). No stdio or legacy SSE
  transport is planned.
- **[Approved]** Use the official TypeScript MCP SDK v2, targeting MCP revision `2026-07-28`
  (D-047). Enable handshake-era compatibility only if required by testing with intended clients.
- **[Approved]** Acceptance includes a successful `hermes mcp test` using an agent token (D-047).
- **[Approved]** MCP tool inputs/outputs use typed schemas and structured results, with
  `outputSchema`/`structuredContent` (D-054). Machine-readable MCP schemas and documentation
  belong in `spec/mcp/`, are governed by D-059, and are permissively licensed under the `spec/`
  Apache-2.0 licence (D-011).
- **[Open]** Confirm selected SDK package version, exact protocol compatibility, license at the
  pinned release, and actual Hermes compatibility during implementation. D-047 selects the SDK
  line/protocol target; it does not approve unverified package metadata or compatibility claims.

## 3. Authentication and authorization

- **[Approved]** Initial MCP authentication uses Noetelia-issued named agent tokens: scoped,
  optionally expiring, individually revocable, shown once, and stored server-side only as a hash
  (D-035). Clients send the token as a bearer credential. Credentials are secrets and MUST NOT be
  committed, exposed in tool arguments, or written to logs.
- **[Approved]** The same agent token authorizes REST and MCP requests with identical scopes; each
  token is a distinct client principal. Token passthrough to another service and IdP credentials
  in agent configuration are prohibited (D-035).
- **[Approved]** Authorization scopes are `knowledge:read`, `knowledge:write`, `knowledge:delete`,
  `learning:read`, `learning:write`, and `admin`, with meanings and assignment boundaries defined
  by D-038. `admin` is never grantable to agent tokens or devices. Agents cannot mint credentials,
  escalate scopes, or permanently purge data.
- **[Approved]** Every MCP operation declares and enforces its required scope in the shared
  application layer. Tool annotations and client-side controls are descriptive hints only, never
  authorization controls (D-038, D-054).
- **[Approved]** ASVS 5.0.0 Level 2 is the application baseline; MCP additionally follows the
  security practices recorded in D-039, including per-call authorization and treating stored
  content as untrusted.
- **[Approved, later]** OAuth per the MCP authorization specification, including protected
  resource metadata, PKCE and resource-bound tokens, is a SHOULD, with timing after the library
  interoperability check. It is not part of initial-release scope; D-065 places it in 1.x
  (D-035, D-065).
- **[Open]** OAuth interoperability, including authorization-server behavior, client identification
  and intended-client flows, remains to be tested before scheduling that later capability.
  Research-note recommendations about Authentik are not approved implementation choices.

## 4. Tool catalogue

**[Approved]** The interface is task-oriented (approximately 20 tools), not one tool per database
table. The catalogue below records D-054; exact argument and result contracts belong in
`spec/mcp/` and are not invented here.

| Group | Approved tools | Intended capability |
|---|---|---|
| Find and read | `search`, `get`, `browse`, `get_graph`, `get_history` | Search knowledge; retrieve multiple entity types and optional sections, claims, sources, revision and learning state; browse folders/tags/paths; bounded graph queries; revisions, diffs and recent changes. |
| Create | `create_article` | Atomically create a knowledge package (article, sections, claims, sources, objectives, exercises, relationships, tags); temporary IDs support references within the package. |
| Change and organize | `update_article`, `upsert_sources`, `manage_objectives`, `manage_exercises`, `manage_relationships`, `organize`, `manage_learning_path` | Targeted content and knowledge changes, including folders, tags, cross-listings and aliases. |
| Maintenance | `get_maintenance_queue`, `record_verification`, `resolve_feedback` | Retrieve verification/maintenance work; record outcomes and sources; resolve feedback flags. |
| Learning (read-only) | `get_learning_overview`, `get_review_history` | Read statistics, weaknesses, forecast and review history. |
| Deletion and recovery | `delete`, `restore`, `merge_objectives` | Soft-delete, restore and merge objectives under the safeguards in §8. |

- **[Approved]** Learning review submission is not exposed: learning data originates only from
  the user's clients (D-054).
- **[Approved]** Search, queues and statistics are tools, not resources; they are parameterized
  and paginated (D-056).
- **[Proposed]** Add or remove tools only through owner review of this catalogue and corresponding
  requirement/contract changes; avoid adding overlapping tools that duplicate the same task.

## 5. Resources and prompts

- **[Approved]** Read-only resource templates: `noetelia://article/{id}`,
  `noetelia://article/{id}/section/{id}`, `noetelia://source/{id}`, and
  `noetelia://guide/authoring` (dialect, exercise types, change classes and conventions). They
  are versioned with the API (D-056).
- **[Approved]** Prompts: none in v1. Workflow instructions belong in client agent configuration
  or skills, not server-provided MCP prompts (D-056).
- **[Proposed]** Resource reads should include stable entity identifiers and revision references
  so clients can relate returned content to citations and history.
- **[Open]** Exact resource representation, URI encoding, content limits and compatibility
  behavior must be specified in the machine-readable contract; do not infer them from URI names.

## 6. Schemas, results and provenance

- **[Approved]** Use typed input and output contracts, structured results and an output schema
  (D-054). Contract artifacts follow the JSON Schema 2020-12 and `spec/mcp/` conventions in D-059.
- **[Approved]** Read results include citations using article, section, source and revision IDs
  (D-054); MCP retrieval can include supporting provenance (FR-SRC-008).
- **[Approved]** Search and other potentially large results use cursor pagination and size limits.
  Pagination cursors are opaque to clients. Graph results are bounded as specified by D-046.
- **[Approved]** Validation reports all validation errors at once with path-addressed details
  (D-054).
- **[Proposed]** Schema contracts should state required versus optional fields, nullability,
  identifier formats, maximum lengths/counts and whether empty values have meaning. These details
  remain contract work, not assumed behavior.
- **[Open]** Exact per-tool schemas, pagination limits, maximum output sizes and cursor expiry (if
  any) are not settled by the prose decision. Define and test them in `spec/mcp/` before
  implementation acceptance.

## 7. Updates, concurrency and batching

- **[Approved]** Every modification supplies `expected_revision`; a stale revision returns a
  conflict with current state rather than silently overwriting changes (D-054; NFR-INT-003).
- **[Approved]** Creating calls accept idempotency keys to make retries safe (D-054).
- **[Approved]** A batch is an in-tool operation and atomic. JSON-RPC batch requests are not used
  (D-054; MCP protocol target D-047).
- **[Approved]** Content writes declare change class; MCP requires the field and has no default
  (D-051). A `superseded` change requires a dry run and confirming write. The server applies
  deterministic safeguards and affected-objective processing in one transaction (D-051).
- **[Open]** Exact idempotency-key retention/window, duplicate-key behavior across different
  payloads, and revision-token format are not set in the decision log; specify them in the
  contract before implementation.
- **[Proposed]** Distinguish retry-safe validation/transient failures from uncertain outcomes in
  the result contract; clients should be able to retry without guessing whether a write committed.

## 8. Destructive-operation safety

- **[Approved]** Dry run is the default for `delete`, `merge_objectives`, bulk changes and
  `superseded` content changes. Preview effects include dependents, objectives with learning
  progress, removed relationships and entity counts. Execution requires a confirmation token
  bound to operation, targets and revisions; it expires after 10 minutes and is invalidated if a
  target changes (D-055).
- **[Approved]** MCP rejects a single operation that would remove or reset learning progress of
  more than N objectives; default N is 25 and is configurable. This technical limit is independent
  of agent autonomy settings (D-055).
- **[Approved]** Reversible operations use restore, unmerge or revert as applicable. Permanent
  purge is unavailable to agents (D-038, D-053, D-055).
- **[Approved]** Content deletion is soft deletion to trash; dependents require confirmation and
  explicit reassignment. Merge/recovery semantics follow D-053. Do not equate merge with purge.
- **[Approved: D-053]** Mark the duplicate `merged_into` its target and compute target state by replaying the union of both event histories, without changing original events; merge is reversible.
- **[Open]** Specify the remaining merge/unmerge routing, equal-time ordering, shared-session and later-history edge cases with the learning/data/sync contracts before accepting `merge_objectives` as complete; do not replace the approved union replay with an invented state-combination rule.

## 9. Errors and audit

- **[Approved]** Stable error categories: `validation`, `not_found`, `conflict`, `forbidden`,
  `transient`. Include all validation errors at once and path-address them; conflicts return
  current state (D-054).
- **[Proposed]** Each error should carry a concise safe message and structured details appropriate
  to its category, without stack traces, secrets, or unrelated private content. Exact fields and
  retry guidance require contract review.
- **[Approved]** Each authenticated token/principal is recorded as the actor for MCP writes, audit
  records and revision metadata (D-035; FR-MCP-005). The audit log is append-only, separate from
  operational logs, and retained indefinitely (D-048).
- **[Approved]** Operational logs are structured JSON to stdout with request IDs and automatic
  redaction of tokens, passwords, cookies and content excerpts; no telemetry or observability
  connections are initiated by the application (D-048).
- **[Open]** Audit field schema, correlation between MCP request ID and durable audit event, and
  exact redaction test cases belong in the security/implementation contracts; the approved
  retention and redaction rules above must not be weakened.

## 10. Verification and acceptance evidence

**[Proposed]** The following are review/implementation acceptance checks derived from approved
requirements and decisions; listing them does not claim that they have been executed.

1. Verify each tool's declared scope is enforced on every call, including calls with forged
   client-supplied identity fields; verify `admin` cannot be granted to an agent token and no
   agent operation can purge data.
2. Exercise stale `expected_revision`, idempotent retries, atomic batch rollback, and all error
   categories against the shared application services.
3. Verify dry-run confirmation binding, ten-minute expiry, stale-target invalidation, and the
   configured objective blast-radius boundary; verify reversible delete/merge/change flows.
4. Check that results provide provenance and stable identifiers, pagination does not skip or
   duplicate entries, and output limits are enforced.
5. Test stored-content prompt-injection attempts as untrusted data; verify token redaction and
   audit attribution without logging content excerpts or credentials.
6. Run `hermes mcp test` with an agent token and test any required handshake compatibility with
   the intended Hermes client. This is a specified acceptance criterion, not completed evidence.
7. Maintain representative Axiom tasks and measure tool success and context cost, then revise
   descriptions based on results (D-054). Evaluation cases and thresholds are not yet specified.

**[Approved]** MCP operations are included in the test categories (PRC-TEST-002), and D-047
requires `hermes mcp test` to succeed with an agent token. **No product implementation or runtime
tests are claimed by this planning draft.**

## 11. Owner review: proposals and open items

The following are not approved decisions and must not be treated as implementation authorization.

### Proposals for owner review

- **[Proposed]** Confirm that the proposed security/acceptance checklist in §10 is suitable as the
  MCP-specific verification baseline; set evaluation success/context-cost measures when designing
  the evaluation set.
- **[Proposed]** Resolve the remaining `merge_objectives`/unmerge history and routing edge cases before enabling the tool; D-053 already settles unchanged-event union replay and reversibility.
- **[Proposed]** Set exact per-tool schema limits, idempotency behavior, pagination bounds and
  error details in `spec/mcp/`, then review for compatibility and public-safe disclosure.

### Gaps and unresolved contract details

- **[Open]** Remaining merge/unmerge routing and learning-history edge cases (`merge_objectives`; D-053/D-054), not the already-approved union-replay principle.
- **[Open]** Exact tool input/output schemas, resource representations, pagination/output limits,
  idempotency semantics and error-field shapes (`spec/mcp/`; D-054, D-056, D-059).
- **[Open]** SDK package pin/license and intended-client compatibility evidence; test the approved
  Hermes acceptance rather than relying on research claims (D-047).
- **[Open]** OAuth interoperability and timing beyond the initial-release deferral (D-035,
  D-065).
- **[Open]** The tool-evaluation corpus, metrics and acceptance thresholds (D-054).

These are specification gaps, not permission to choose defaults silently. Resolve them through
owner review and update the owning contract/decision record where required. No non-owner external
instructions or research recommendations override the authoritative sources.
