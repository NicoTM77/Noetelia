# REST API specification

> **Status:** In review (spec card v0.1-5, BR-19 REST part, D-079); §14 and `spec/openapi/v1.yaml` are a draft of spec card v0.2-14 (issue #45). The REST wire conventions are complete; sections marked **[Specified: BR-19]** become binding when the owner approves the spec PR that introduces them (D-079, D-061). Machine-readable counterparts and conformance vectors live in `spec/` (see §11). MCP wire conventions are a separate card (before v0.3.0).
> **Owns:** REST API conventions, independent API versioning and compatibility, pagination, filtering, errors, concurrency, idempotency, the operation/scope matrix, OpenAPI dialect and contract testing. Resource schemas are owned by their domain specifications and `spec/` artifacts; synchronization semantics are owned by `OFFLINE_SYNC_PROTOCOL.md`.
> **Requirements:** FR-API-001…006, FR-SRCH-003/005, FR-MOB-001…017, NFR-INT-002/003, NFR-SEC-003, NFR-SYNC-001, NFR-CONS-001, PRC-REL-004.

## 1. Purpose and boundaries

[Established] The REST API is a documented, versioned interface for independent clients, including the separately developed mobile companion. It is not an undocumented web-frontend-only interface. Clients must not need backend implementation details (FR-API-001/003/006).

[Approved: D-040, D-041, D-047] REST handlers use the shared application/use-case layer and centralized authorization as the web and MCP interfaces; they must not implement or bypass business rules. The web application is served on the same origin as the API; no CORS requirement is introduced.

[Established: CON-003, CON-009, CON-010] This document specifies contracts only, not mobile code. The product is initially single-user, self-hosted, and must not require AI services. Agent behavior or approval policy is not implemented as an API-specific workflow; technical permissions are enforced by the application.

Endpoint paths, verbs and resource payload schemas are not defined here: each owning domain specification defines its resources, and the generated OpenAPI document (§3.4) is the authority for routes. This document fixes everything those definitions must share. Capabilities are identified by **operation keys** (§4.2), which are not routes.

## 2. Conventions

[Specified: BR-19] Deployments terminate TLS at the configured reverse proxy; the application honours forwarded headers only from configured trusted proxies (NFR-SEC-010).

| Topic | Rule |
|---|---|
| Media types | Requests with a body use `application/json` (charset UTF-8 only; `PATCH` uses `application/merge-patch+json`, RFC 7396). Success responses are `application/json`; every error response is `application/problem+json` (§8.1). Other request media types are rejected with 415. The two operations with a binary payload, `media.upload` and `media.read`, are the only exception (§8.5.1). |
| Encoding | UTF-8; JSON text without BOM. Object member order is not significant. |
| Identifiers | Entity identifiers are lowercase canonical UUIDv7 text (D-042); inputs with upper-case letters or a different version are validation errors. Identifiers never change when an entity is edited or moved (FR-KB-009). |
| Timestamps | RFC 3339 UTC with a literal `Z` and exactly three fractional digits (`2026-12-08T14:03:09.120Z`), for server-produced and client-supplied values alike. Offsets other than `Z` are rejected. Time-zone-dependent concepts (the learning day boundary) are owned by the learning specifications. |
| Absent vs null | Optional members with no value are omitted. `null` appears only where the schema declares a nullable member. In a merge patch, `null` clears a nullable member and is a validation error elsewhere; arrays are replaced as a whole. |
| Requests are strict | Request schemas are closed: an unknown member or query parameter is a validation error (`unknown_field`, `unknown_parameter`), never silently ignored. This is the mass-assignment defence (API3:2023); protected fields such as principal, grants or projection state are never accepted. |
| Responses are open | Clients must ignore unknown members in responses and tolerate unknown values of response enumerations, unknown entity types and unknown error codes (falling back to the error `category`) — the binding forward-compatibility rule of D-068. Request enumerations are closed. |
| Representations | Resource representations do not expose internal database structure. Every mutable entity representation carries `id` and `revision` (§8.3). |
| Determinism | A response is a deterministic function of the persisted state and the request parameters, except explicitly time-varying derived values; collections follow §7 ordering. |
| Request correlation | The server generates a request ID for every request, returns it as `X-Request-Id` and in every error body, and records it in operational logs (D-048). An inbound `X-Request-Id` is never trusted or echoed (log-injection defence). |
| Default headers | All API responses carry `X-Content-Type-Options: nosniff`. Authentication, session, credential and error responses carry `Cache-Control: no-store`; content `GET` responses carry `Cache-Control: private, no-cache` so clients revalidate with `ETag`. |
| Default status codes | `GET` 200 (304 on a matching `If-None-Match`); creating `POST` 201 with `Location` and `ETag`; update, soft delete, restore and revert 200 with the resulting representation and its new `ETag`; purge and logout 204. OpenAPI states any deviation per operation. |

[Approved: D-042] Entity identifiers are UUIDv7. Resource representations and schemas must not expose internal database structure.

Machine-readable scalar definitions (UUID, timestamp, revision token, idempotency key, cursor, request ID, scope, principal type, error category/code) are in `spec/schemas/rest/common.schema.json`.

## 3. Base path and API versioning

[Approved: D-057] REST major versions are independent of application versioning. The route prefix is `/api/v1`. Sync protocol versioning is also independent and is documented with its contract. Three operational paths sit outside the version prefix and are stable across majors: `/health/live`, `/health/ready` (D-048) and `/api/meta` (D-057); all three are described in the OpenAPI document (tag `operational`).

### 3.1 Compatibility policy

[Approved: D-057, D-059] Breaking changes require a new API major version. While `/api/v1` is supported, its schemas and contract remain available and old schema versions are retained. Contract changes are recorded in `spec/CHANGELOG.md`; CI performs breaking-change detection against the last release.

[Specified: BR-19] Within a major, the following are **compatible** and need only a changelog entry: new operations; new optional request members or query parameters; new response members; new values of response enumerations; new error codes within an existing category and status; new validation item codes; relaxed validation; raised limits. The following are **breaking**: removing or renaming an operation, member, parameter or error code; making an optional request member required or adding a required one; narrowing a type, range or limit; changing a status code, error category or code of an existing outcome; adding a scope to an operation's required set (§4.2) or removing a principal type from it; changing the meaning of a member, the ordering of a collection or the revision/`ETag` semantics.

[Approved: D-068] From the v0.5.0 milestone no breaking change is made to v1; later features are additive minor versions of the contract.

[Specified: BR-19] Until then v1 is not frozen, and a breaking change is allowed only if `spec/CHANGELOG.md` flags it as breaking and the affected conformance vectors change in the same PR.

### 3.2 Deprecation and support

[Specified: BR-19] Deprecation is signalled in three places at once: `deprecated: true` in OpenAPI, the response header `Deprecation: @<unix-seconds>` (RFC 9745) on every response of the deprecated operation, and an entry in `spec/CHANGELOG.md`. Nothing is removed within a major. When a new major is released the previous major keeps being served for at least 12 months (the same period as the minimum deprecation notice), announced by `Sunset: <HTTP-date>` (RFC 8594) on every response of the old major from the day the new major is released, with a `Sunset` date at least 12 months later. The 12-month figure is independent of the application version and of pre-1.0 SemVer (D-057).

### 3.3 Contract artifacts

[Approved: D-059] The machine-readable OpenAPI contract is `spec/openapi/v1.yaml`; JSON Schemas are under `spec/schemas/`. They are generated from TypeBox definitions and committed; CI detects drift. Until the generator exists (cards v0.2-4 onwards) `v1.yaml` is hand-maintained and checked by `packages/contract-tests` (§14). Contract artifacts are Apache-2.0 licensed. The REST convention constants are in `spec/openapi/rest-conventions.json`, the operation/scope matrix in `spec/openapi/scope-matrix.json`; both are hand-maintained references (§11).

### 3.4 OpenAPI dialect

[Specified: BR-19] The contract is **OpenAPI 3.1.2** (the latest patch of the 3.1 line; patch releases do not change semantics). Its `jsonSchemaDialect` is JSON Schema 2020-12 (`https://json-schema.org/draft/2020-12/schema`), identical to the dialect of every `spec/schemas/` file (D-059), so schemas are shared without translation. OpenAPI 3.2 is not adopted: it adds no feature the contract needs, and the TypeBox → `@fastify/swagger` generation path targets 3.1. A later move is a documented contract change with its own changelog entry.

Every operation in `v1.yaml` follows these rules, enforced by the CI contract checks:

- `operationId` is the operation key of §4.2. A route absent from the matrix fails CI; a matrix entry may be bound to a route that merges several operations only if the route requires the AND-union of their scopes.
- Extension members: `x-noetelia-scopes` (the AND-set), `x-noetelia-principals`, `x-noetelia-precondition` (`none` | `if-match`), `x-noetelia-idempotency` (`none` | `key-supported`), `x-noetelia-safeguards` (the D-051/D-055 safeguards of rule R7, absent when none), `x-noetelia-payload` (`binary` for the media operations, absent for JSON), `x-noetelia-conditional-scopes` (the R4 conditions, absent when none) and, where a larger body limit applies, `x-noetelia-max-body-bytes` (§8.5). Their values must equal the matrix entry. Two further extensions are informative: `x-noetelia-deviations` (per status, a response that deviates from the default of §2, for example the dry-run answer) and the document-level `x-noetelia-item-codes` (the domain item codes of §8.4 with their status).
- Security schemes: HTTP `bearer` for agent and device tokens and a session-cookie scheme for the interactive web session (cookie name and CSRF mechanism are defined by the authentication implementation).
- Error responses use `application/problem+json` and reference `spec/schemas/rest/error.schema.json`; each operation documents every status it can produce from §8.2 (always 400 unless it has no input, 401 unless public, 403, and 404/409/412/413/415/428/429 where applicable).
- Collections use the page envelope and parameters of §7; mutable entities declare `ETag` response and `If-Match` request headers.
- OpenAPI `examples` reuse the representative cases of the conformance vectors (§11): success, validation, authorization, stale revision, key reuse, duplicate/rejected events and conflicts.

## 4. Authentication and authorization

### 4.1 Principals and scopes

[Approved: D-034, D-035, D-036] Native mobile clients use the system-browser Authorization Code + PKCE flow against Noetelia's authorization endpoint, then Noetelia-issued short-lived access tokens and rotating per-device refresh tokens. Initial interactive login is local password; OIDC/Authentik follows after the initial release. Offline study does not require a valid token; a client re-authenticates before syncing after expiry. Agent bearer tokens are individually revocable and may also authorize REST calls with the same scopes as MCP.

[Approved: D-037, D-038] v1 has one user and explicit client principals of three types: `session` (interactive owner web session), `device` and `agent`. Every REST operation declares and enforces its required scopes in the shared application layer:

| Scope | Intended capability |
|---|---|
| `knowledge:read` | Read knowledge and related resources |
| `knowledge:write` | Create/update knowledge, classifications and verification results |
| `knowledge:delete` | Reversible soft delete, merge and retire operations |
| `learning:read` | Read learning state, statistics and history |
| `learning:write` | Submit learning events, update reading state and activation/suspension |
| `admin` | Settings, credentials/devices, recovery and permanent purge; interactive owner sessions only |

Device preset: `knowledge:read`, `learning:read`, `learning:write`. Agent preset: `knowledge:read`, `knowledge:write`, `learning:read`, with `knowledge:delete` optional and off by default. `admin` is never grantable to devices or agent tokens; agents cannot mint credentials, escalate scopes, or permanently purge data. Authentication flows, token lifecycle details, and security controls are owned by `SECURITY.md`.

[Approved: D-033] API v1 mobile writes are limited to learning events, reading/learning state, and personal configuration as detailed in the sync contract; content, exercises, importance/volatility, learning settings, relationships, tags, and paths are read-only to mobile. REST/MCP clients do not submit review events on behalf of an agent; learning data originates from user clients.

### 4.2 Operation/scope matrix (v0.1.0–v0.2.0)

[Specified: BR-19; closes SEC-P3 for these operations] The authoritative machine-readable form is `spec/openapi/scope-matrix.json` (schema `spec/schemas/rest/scope-matrix.schema.json`); this section states its rules and a readable summary. Keys are operation keys, not routes; OpenAPI binds them to routes (§3.4). Operations of later milestones (learning, sync, export, merge/unmerge, feedback, tokens, devices) enter the matrix by spec PR together with their milestone, before their routes are registered.

Rules:

- **R1 — explicit AND-set.** An operation requires every scope listed for it. No scope implies another: `knowledge:write` does not imply `knowledge:read`, `learning:write` grants nothing on knowledge, and `admin` is not a wildcard. Because preconditions, referenced entities and returned representations expose existing state, every operation that changes knowledge lists `knowledge:read` next to its write or delete scope.
- **R2 — principal types are part of the contract.** Each operation lists the principal types allowed to call it. The principal type is checked before scopes, so an ungrantable combination (a device with `knowledge:write`, an agent with `admin`) is refused as `principal_not_permitted` however its token was minted.
- **R3 — interactive session.** The interactive owner session holds all six scopes by definition (D-038); this is the only principal whose scope set is not taken from a token.
- **R4 — conditional scopes.** An operation may add scopes when a named condition holds. `search.query` adds `learning:read` when the request filters or orders by a learning-derived attribute (reading state, mastery; D-043).
- **R5 — soft delete and restore.** Soft delete and restore of any knowledge entity use `knowledge:delete` (D-038/D-053), so `knowledge:write` can neither delete nor undo an owner's deliberate deletion. Purge is `admin` for the interactive session only (D-053/D-076).
- **R6 — evaluation order** is authentication, CSRF, principal type, scopes (§8.6); the scope check precedes target resolution so a missing scope cannot be turned into an existence oracle.
- **R7 — write safeguards for operations that change or remove existing knowledge.** These carry the shared safeguards of D-051 (`change-class`: change class and reason, deterministic rejection of `editorial` for answer-model changes, dry run for `superseded`) or D-055 (`dry-run-confirmation`: dry run, revision-bound confirmation token that expires after 10 minutes, blast-radius limit). They are properties of the shared application layer, not of a transport: the matrix lists them per operation in `safeguards`, and the members that express them (class, reason, dry-run flag, confirmation token) are defined with the owning endpoints and, for the dry-run/token mechanism that REST and MCP share, with the MCP wire conventions (separate card, before v0.3.0). Until that wire form exists, the `agent` principal type is **not permitted** (R2) on any operation that lists a safeguard, so that REST cannot be used to bypass what MCP enforces (SECURITY.md §1, "Compromised curator → mass destruction"; D-035 gives agent tokens the same scopes as MCP, not more operations). Through REST an agent therefore reads, creates top-level entities (article, source, folder, tag, relationship, media), updates folders and tags (no revision snapshots or change class, D-052) and restores from the trash (reversible, has an MCP tool, D-054); it changes or deletes content through MCP. Adding the agent type to such an operation later is a compatible change (§3.1) made by spec PR together with the wire form. There is no REST operation for agent-side bulk change, merge or purge.

Field-level rule: a request member that exists in the entity schema but may not be written by the caller's principal type (D-033) is refused with `field_not_permitted` (403) and its path; a member that does not exist in the schema at all is `unknown_field` (400).

**Non-entity operations**

| Operation key | Scopes (AND) | Principal types | Precondition | Idempotency key |
|---|---|---|---|---|
| `health.live`, `health.ready` | none; unauthenticated | — | none | no |
| `meta.get` | none; authenticated | session, device, agent | none | no |
| `auth.login`, `auth.link.redeem` | none; unauthenticated (throttled) | — | none | no |
| `auth.logout`, `auth.session.get` | none; authenticated | session | none | no |
| `auth.password.change`, `session.list`, `session.revoke` | `admin` | session | none | no |
| `media.upload` | `knowledge:write` + `knowledge:read` | session, agent | none | yes |
| `media.read` | `knowledge:read` | session, device, agent | none | no |
| `revision.list`, `revision.get` | `knowledge:read` | session, device, agent | none | no |
| `revision.revert` | `knowledge:write` + `knowledge:read` | session, agent | `If-Match` | no |
| `change.list`, `trash.list` | `knowledge:read` | session, agent | none | no |
| `trash.restore` | `knowledge:delete` + `knowledge:read` | session, agent | `If-Match` | no |
| `trash.purge` | `admin` | session | `If-Match` | no |
| `search.query` | `knowledge:read` (+ `learning:read` under R4) | session, device, agent | none | no |

**Entity operations** apply to the entities `article`, `section`, `claim`, `source`, `folder`, `tag` and `relationship` (operation key `<entity>.<verb>`; relationships have no `update`; claims have only `list` and `get`, because a claim is derived from the section body and changes only with it — `[Approved, owner, G-1]`):

| Verb | Scopes (AND) | Principal types | Precondition | Idempotency key |
|---|---|---|---|---|
| `list`, `get` | `knowledge:read` | session, device, agent | none | no |
| `create` | `knowledge:write` + `knowledge:read` | session, agent (narrowed by R7) | none | yes |
| `update` | `knowledge:write` + `knowledge:read` | session, agent (narrowed by R7) | `If-Match` | no |
| `delete` (soft, to trash) | `knowledge:delete` + `knowledge:read` | session, agent (narrowed by R7) | `If-Match` | no |

**Rule R7 narrowing** — these operations list a safeguard and are open to the `session` principal type only:

| Operations | Safeguard | Principal types |
|---|---|---|
| `article.update`, `section.update`, `source.update`, `section.create`, `revision.revert` | `change-class` | session |
| `article.delete`, `section.delete`, `source.delete`, `folder.delete`, `tag.delete`, `relationship.delete` | `dry-run-confirmation` | session |

`section.create` is in the first row because it adds content to an existing revisioned article; `article.create`, `source.create`, `folder.create`, `tag.create`, `relationship.create` and `media.upload` create new top-level entities and carry no safeguard. `revision.revert` is an owner oversight action (D-051); the MCP tool surface (D-054) has no revert tool.

Devices are absent from every mutating knowledge operation (D-033) and from `change.list`/`trash.list` (deletions reach devices as sync tombstones). Token administration, device administration, OAuth endpoints, settings and recovery are specified with their own milestones; CLI setup and recovery are not REST operations.

Conformance: `spec/vectors/rest/scope-decisions.json` (executable by a reference evaluator) and `spec/vectors/rest/authentication.json` cover missing scopes, wrong principal type, existence-oracle order, ungrantable combinations and the R7 exclusions; the repository tests check matrix invariants (no `admin` outside the session, devices never write, delete/restore bound to `knowledge:delete`, no agent on an operation with a safeguard) and parse the tables of this section to check that they equal `spec/openapi/scope-matrix.json` row for row, so prose and machine-readable matrix cannot drift apart.

### 4.3 Authentication error behaviour

[Specified: BR-19] These rules implement API2:2023 and the uniform-error requirement of D-036 (NFR-SEC-001, SEC-C06/C07).

- **Credential sources.** An agent or device token is sent as `Authorization: Bearer <token>`; the web session is an `HttpOnly` cookie (D-036). If `Authorization` is present it is the only credential evaluated, whatever its scheme: an invalid token is not rescued by a valid cookie, and a valid token is not affected by an invalid cookie (and CSRF does not apply to it). A scheme other than Bearer (Basic, Digest, …) is an invalid credential, answered like any other invalid credential below; a valid cookie sent alongside does not rescue it. Tokens are never accepted in the URL, a cookie other than the session cookie, or a request body.
- **One failure answer.** A missing, malformed, unknown, expired, revoked or wrong-type credential (for example a refresh token used as an access token) yields the same response: 401, category `forbidden`, code `unauthenticated`, no information about the reason. The `WWW-Authenticate` header is `Bearer realm="noetelia"`, with `error="invalid_token"` added when a bearer token was presented (RFC 6750 §3.1). An expired cookie session yields the same 401, never a redirect. The failed-login answer of `auth.login` is the same 401 and does not distinguish an unknown account from a wrong password. The precise reason is recorded only in the audit/operational log, redacted of the credential (D-048).
- **Throttling.** Throttling applies before the credential is verified and answers 429 `rate_limited` with `Retry-After`, identically for correct and incorrect credentials; the limits are the SEC-P1 values of SECURITY.md §2.2 (D-082). `auth.link.redeem` is throttled per source address with the same progression.
- **Authorization failures.** 403 with `insufficient_scope` (body `required_scopes` lists the complete AND-set; bearer callers also receive `WWW-Authenticate: Bearer realm="noetelia", error="insufficient_scope", scope="<scopes>"`), `principal_not_permitted`, `field_not_permitted` or `csrf_failed`. A cookie session without a valid CSRF defence never authorizes an unsafe method (NFR-SEC-004); the mechanism is the per-session synchronizer token (`X-CSRF-Token`) plus an `Origin`/`Sec-Fetch-Site` check against the public origin (SECURITY.md §2.2, D-082); the token is returned by `auth.login`, `auth.link.redeem` and `auth.session.get` as `csrf_token`.
- **No oracles.** Authentication, CSRF, principal type and scope checks complete before the target is resolved or the body is parsed (§8.6). Unauthenticated callers of authenticated operations get 401 without their body being read.
- **Sync.** Authentication failure is a transport-level 401 for the whole request, produced before any event is examined; it is never expressed as a per-event result, so no event is acknowledged or dropped because a token expired (SECURITY.md §2.3, D-072).
- **No secrets in errors.** Error bodies, logs and audit entries never contain tokens, passwords, cookies, recovery links or content excerpts (NFR-SEC-008/009).

Conformance: `spec/vectors/rest/authentication.json` (executed against a server once endpoints exist; the repository tests check its internal consistency, including that every credential state of a group has a byte-identical expected answer).

## 5. Resource surface

[Established] The API supports the complete mobile learning experience: retrieve structured content and citations, local-search source data, exercise definitions, learning state/statistics, and synchronization/reconciliation without requiring server-side real-time session generation or answer evaluation (FR-API-002, FR-MOB-006/007).

The following resource groups describe capability areas, not route names or schemas: knowledge (articles, sections, claims, sources/citations, folders, tags, relationships, paths, attachments and revisions); learning (objectives, exercise representations, reading states, learning events, derived schedules/statistics and session configurations); search and bounded graph; maintenance (verification state and feedback flags where authorized); identity and client administration (as specified in `SECURITY.md`); sync (as specified in `OFFLINE_SYNC_PROTOCOL.md`).

The owning domain and access-control contracts determine supported operations, lifecycle, validation and response fields; the list above is not an approval of CRUD for each resource. The API exposes complete provenance where applicable (FR-SRC-008) and the revision/version references needed by synchronization.

## 6. Search and bounded graph retrieval

[Approved: D-043] Conventional PostgreSQL full-text search is exposed through a shared application search service; no embedding model or AI service is required. Search covers articles, sections, claims, objectives, exercises, tags, sources and paths, with applicable filters for folders/descendants, tags, reading state, mastery, importance, volatility, verification status and relationship neighbourhood. The service uses cursor pagination (§7). Mobile sync data includes extracted search text and language; tokenization rules are documented in the relevant knowledge/sync contracts. Mobile ranking may differ from server ranking. Filters on learning-derived attributes additionally require `learning:read` (§4.2, R4).

[Established: FR-SRCH-001…005] REST search is available alongside web and MCP and returns structured content suitable for local mobile search.

[Approved: D-046] Graph retrieval is bounded: start entity, depth (default 1–2), filters, and node limit (default 150), with incremental expansion. The API must not require or return an unbounded whole-graph view.

## 7. Pagination, filtering and ordering

[Approved: D-043, D-054] Cursor pagination is used for search and for every collection that can grow without a fixed bound. The cursor is opaque to clients.

[Specified: BR-19] Machine-readable: `spec/schemas/rest/page.schema.json`; values: `spec/openapi/rest-conventions.json`; vectors: `spec/vectors/rest/pagination.json`.

- **Parameters.** `limit` (integer, default 50, minimum 1, maximum 200) and `cursor` (opaque string of at most 1024 characters from `[A-Za-z0-9_-]`; omit it to request the first page). Integers use canonical decimal syntax (no sign other than `-`, no leading zeros, no whitespace, no decimals). An out-of-range `limit` is rejected, not clamped. A repeated single-valued parameter is rejected (`duplicate_parameter`). Unknown query parameters are rejected (`unknown_parameter`), so a mistyped filter cannot return an unfiltered page. An operation may lower the maximum or declare a different default in OpenAPI but never raise the maximum.
- **Envelope.** `{ "items": [...], "next_cursor": "<cursor>" | null }`. `next_cursor` is `null` on the last page; servers look ahead so a non-null cursor means at least one further item existed when the page was built. A total count is returned only where an operation documents one. An empty result is `200` with `items: []` and `next_cursor: null`.
- **Ordering.** Every collection documents its default order, and every order is total: it ends with the entity `id` as the final tiebreaker. A `sort` parameter, where offered, takes one value from an enumeration declared per operation (a leading `-` means descending).
- **Stability.** Paging is keyset-based, never offset-based: an item present for the whole traversal is neither skipped nor repeated, and items created or deleted during a traversal may appear or not. Relevance-ordered results (search) are best-effort: an item may be skipped or repeated only if concurrent changes moved its rank.
- **Binding.** A cursor is bound to the operation, filter and sort parameters it was issued for (and to the principal). Presenting it with different parameters is rejected with item code `cursor_parameter_mismatch`; a tampered, foreign or undecodable cursor with `invalid_cursor` (both `400 invalid_request`, location `query`, path `/cursor`). Cursors carry no time-based expiry; they become invalid only through a server key rotation or a new API major, and the client then restarts from the first page.
- **Filters.** Filter parameter names, types and semantics are declared per operation in OpenAPI as flat query parameters; multi-valued filters repeat the parameter. Folder filters state whether descendants are included (FR-ORG-002).
- **Sync.** Sync change-log cursors follow `OFFLINE_SYNC_PROTOCOL.md`; this section governs all other collections.

## 8. Errors, validation and conflicts

### 8.1 Error body

[Specified: BR-19] Every non-2xx response other than 304 carries `Content-Type: application/problem+json` and a body shaped as an RFC 9457 problem document, schema `spec/schemas/rest/error.schema.json`. Exceptions: failures produced by the HTTP server before routing (414 and 431, §8.5) and by an intermediary may use a minimal body.

| Member | Meaning |
|---|---|
| `type` | `urn:noetelia:error:<code>` (stable identifier; the URI base of contract `$id`s remains a separate decision of D-059 and is not needed here). |
| `title` | Fixed English summary per code (the registry in `spec/openapi/rest-conventions.json`); not for programmatic use. |
| `status` | The HTTP status. |
| `category` | One of `validation`, `not_found`, `conflict`, `forbidden`, `transient` — the categories shared with MCP (D-054). |
| `code` | Stable machine-readable code from §8.2. |
| `detail` | Optional short, safe message; never a stack trace, SQL, secret, token or content excerpt. |
| `retryable` | Whether the same request may be retried unchanged (§8.2). |
| `retry_after_seconds` | Optional; mirrors the `Retry-After` header. |
| `request_id` | The request ID (§2). |
| `errors`, `errors_truncated` | Validation items (§8.4). |
| `accepted_media_types` | `[Specified: v0.2-14]` On a media upload's `unsupported_media_type`: the allow-listed types (`MEDIA_STORAGE.md` §2.1). |
| `current` | `{ "id", "revision" }` of the conflicting entity on `stale_revision`, where the caller may read it. |
| `required_scopes` | Complete AND-set on `insufficient_scope`. |
| `attachments` | `[Specified: v0.2-2]` On `attachment_unavailable`: every unusable referenced media as `{ "id", "reason" }`, `reason` one of `not_published`, `retired`, `file_missing` (`MEDIA_STORAGE.md` §7). |
| `limit` | `[Specified: v0.2-2]` On a media upload's `payload_too_large`: the bound exceeded — `bytes`, `decoded` or `processing_budget` (`MEDIA_STORAGE.md` §2.2). |

### 8.2 Categories, codes and status mapping

[Approved: D-054] The categories are exactly the five shared with MCP; REST introduces no sixth category. There is no category for authentication: an unauthenticated request is `forbidden` with code `unauthenticated`, mirroring how MCP authenticates at the transport. `[Specified: BR-19]` Codes are stable within a major and additive (§3.1); clients that meet an unknown code act on `category` and `status`.

| Category | Status | Code | Retryable | Used when |
|---|---|---|---|---|
| `validation` | 400 | `invalid_request` | no | Malformed or invalid request; carries `errors[]` (§8.4). |
| `validation` | 405 | `method_not_allowed` | no | Method not supported on the resource; `Allow` header lists the methods. |
| `validation` | 413 | `payload_too_large` | no | Body above the limit (§8.5). |
| `validation` | 415 | `unsupported_media_type` | no | Wrong or missing request media type (§8.5). |
| `validation` | 428 | `precondition_required` | no | A conditional write lacks `If-Match` (§8.3). |
| `not_found` | 404 | `not_found` | no | The addressed entity does not exist (or is not visible to the caller). |
| `not_found` | 404 | `route_not_found` | no | No such route. |
| `conflict` | 412 | `stale_revision` | no | `If-Match` does not match the current revision. |
| `conflict` | 409 | `state_conflict` | no | The request conflicts with current state (unique constraint, folder not empty, cycle, dependents requiring reassignment); details in `errors[]`. |
| `conflict` | 409 | `attachment_unavailable` | no | `[Specified: v0.2-2]` A save references media that is not published, was retired between the caller's read and the commit (the stale case), or has no file; `attachments[]` names each (`MEDIA_STORAGE.md` §7). |
| `conflict` | 409 | `upload_expired` | yes, user-initiated | `[Specified: v0.2-2]` A media upload's pending lifetime ended before publication; nothing was published; the user may start a whole new upload (a new copy ID); no `Retry-After`, no automatic replay (`MEDIA_STORAGE.md` §7). |
| `conflict` | 409 | `idempotency_key_reused` | no | Idempotency key reused with a different request (§9). |
| `conflict` | 409 | `idempotency_in_progress` | yes | A request with this key is still executing (§9). |
| `forbidden` | 401 | `unauthenticated` | no | Missing or invalid credential (§4.3). |
| `forbidden` | 403 | `insufficient_scope` | no | Required scope missing (§4.2). |
| `forbidden` | 403 | `principal_not_permitted` | no | The principal type may not perform the operation (§4.2, R2). |
| `forbidden` | 403 | `field_not_permitted` | no | A supplied member may not be written by this principal type (§4.2). |
| `forbidden` | 403 | `csrf_failed` | no | A cookie-session request without a valid CSRF defence (§4.3). |
| `transient` | 408 | `upload_timeout` | yes, user-initiated | `[Specified: v0.2-2]` A media upload body stalled past the idle timeout or the request deadline; the connection is closed; the user may start a whole new upload (a new copy ID); no `Retry-After`, no automatic replay (`MEDIA_STORAGE.md` §7). |
| `transient` | 429 | `rate_limited` | yes | Throttled; `Retry-After` set. |
| `transient` | 500 | `internal_error` | no | Unexpected failure; no internal detail. |
| `transient` | 500 | `media_file_missing` | no | `[Specified: v0.2-2]` A published media record whose stored file is absent or fails its integrity check; no path or hash is disclosed (`MEDIA_STORAGE.md` §8.2). |
| `transient` | 503 | `unavailable` | yes | Temporarily unavailable (maintenance, readiness); `Retry-After` optional. |

`[Approved, D-085]` For the media codes `upload_timeout` and `upload_expired` (registry member `retry_mode: user`), and for media upload throttling and unavailability (`MEDIA_STORAGE.md` §7), `retryable: true` means that the **user** may start the retry; the client never replays the request on its own. `retryable: false` means the client must not retry the same request unchanged and expect a different answer. A retry is nevertheless safe after an uncertain outcome (network failure, `500`, `503`, timeout) for `GET`, for creating operations that carried an `Idempotency-Key` (§9), and for conditional `PUT`/`PATCH`/`DELETE` (a repeated, already-applied write answers `412 stale_revision`, after which the client reads the entity to learn the outcome). `HEAD`/`OPTIONS` and CORS are not part of the contract (§1).

### 8.3 Optimistic concurrency: `ETag` and `If-Match`

[Approved: NFR-INT-003] Mutable content updates use optimistic concurrency; concurrent writers (web, agent) cannot silently overwrite each other. `[Specified: BR-19]` The mechanism, shared with MCP's `expected_revision` (D-054):

- Every mutable entity has an opaque **revision token** (`[A-Za-z0-9_-]`, 1–64 characters). The `ETag` response header of `GET`, creating `POST`, update, delete, restore and revert is the strong entity tag `"<revision token>"`; the same token is the `revision` member of the representation and the value MCP calls `expected_revision`. Clients treat the token as opaque. Entities without revision history (tags, folders; D-052) still carry a version token.
- `PUT`, `PATCH`, `DELETE` and the revision/trash write operations marked `if-match` in the matrix **require** `If-Match` with exactly one quoted strong entity tag. Absent: `428 precondition_required`. Present but malformed — `*`, a weak tag (`W/"…"`), a list, an unquoted or illegal token, an empty value: `400 invalid_request` with item code `invalid_if_match`. Well formed but not the current revision: `412 stale_revision` with `current` (id and revision) and the current `ETag` header; the client reads the entity, merges and retries. Wildcards are refused because they would defeat the purpose.
- `GET` supports `If-None-Match`: a matching tag (weak comparison) answers `304` without a body.
- Creating `POST`s and event pushes carry no `If-Match`; their retry safety comes from §9 and from event IDs respectively.
- Evaluation order: header presence/syntax first (they need no state), then the target is resolved (`404`), then the tag is compared (`412`). A write conflicting on domain state rather than revision answers `409 state_conflict`.

Whether an operation requires `If-Match` is decided solely by its `precondition` annotation in the matrix (§4.2), not by its HTTP method: the POST operations `revision.revert` and `trash.restore` are conditional, creating POSTs are not.

Conformance: `spec/vectors/rest/preconditions.json` (executable by the reference evaluator, which reads the matrix annotation; every verb group — update, delete, revert, restore, purge — has missing, malformed and stale cases).

### 8.4 Validation errors

[Approved: D-054, NFR-SEC-003] All input is validated at the interface boundary, including agent-generated data. Validation reports **all** detected problems at once, path-addressed: `400 invalid_request` with `errors[]`, each item `{ "location": "body" | "query" | "path" | "header", "path": "<JSON Pointer>", "code": "<item code>", "message": "<safe text>" }`. For `body` the path is an RFC 6901 pointer into the request body; for the other locations it is a single segment naming the parameter or header (`/limit`, `/If-Match`). `[Specified: BR-19]` At most 100 items are reported (`spec/openapi/rest-conventions.json`, `validation_errors_max`); beyond that `errors_truncated` is `true` with exactly 100 items, and the client fixes those and resubmits.

`[Specified: v0.2-14]` An item may carry the optional members `span` (`start` and `end` positions with `line`, `column`, `offset`, as in `spec/schemas/content/validation-error.schema.json`), `rule` (the parser rule, for instance `NMD-E005`), `hint` and `details` (an object whose keys are documented per item code). A located Markdown error of a request body uses its parser code as the item code and `span` for the position (§14.3).

Item codes (open set; new codes are compatible additions): `required`, `invalid_type`, `invalid_format`, `out_of_range`, `too_short`, `too_long`, `too_many_items`, `not_one_of`, `unknown_field`, `unknown_parameter`, `duplicate_parameter`, `invalid_reference`, `invalid_cursor`, `cursor_parameter_mismatch`, `invalid_if_match`, `invalid_idempotency_key`, `idempotency_unsupported`, `malformed_json`, `nesting_too_deep`, `domain_rule`. Domain specifications add specific codes for their own rules and use `domain_rule` only as a fallback.

[Approved: D-033] Event-push results distinguish `accepted`, `duplicate`, `accepted_not_applied` (with reason), and `rejected` (with validation error). Events are never silently dropped; rejected events must remain recoverable by the client. These are results inside a successful `2xx` push response, not HTTP errors; detailed reconciliation and acknowledgement rules are owned by `OFFLINE_SYNC_PROTOCOL.md`.

### 8.5 Request size limits and media types

[Specified: BR-19] Resource consumption is bounded (API4:2023) by limits enforced before the body is parsed; values are in `spec/openapi/rest-conventions.json` and exercised by `spec/vectors/rest/limits.json`.

| Limit | Value | Outcome |
|---|---|---|
| JSON request body, default | 1048576 bytes (1 MiB) | 413 `payload_too_large` |
| JSON request body, operation override | declared per operation (`x-noetelia-max-body-bytes`), never above 16777216 bytes (16 MiB) | 413 |
| Media upload body | declared per media type (`x-noetelia-max-body-bytes`), values in `spec/openapi/media-policy.json` (SEC-P5, `MEDIA_STORAGE.md` §2); not bound by the JSON ceiling (§8.5.1) | 413 |
| Body of an operation that needs no authentication | at most 16384 bytes (also bounds any override) | 413 |
| Request target (path and query) | 8192 bytes | 414 from the HTTP layer |
| Total header size | 16384 bytes | 431 from the HTTP layer |
| JSON nesting depth | 32 | 400 `invalid_request`, item `nesting_too_deep` |
| Array length | the schema's `maxItems`; 1000 where a schema declares none | 400 (`too_many_items`) |
| Page size | 200 items (§7) | 400 |
| Validation items per response | 100 (§8.4) | `errors_truncated` |

A declared `Content-Length` above the limit is refused before reading; without it the server counts streamed bytes and aborts with 413 (closing the connection) when the limit is crossed. A body whose `Content-Type` is not `application/json` (or `application/merge-patch+json` for `PATCH`) with charset UTF-8 or none is refused with 415; requests without a body need no `Content-Type`. Unauthenticated callers of authenticated operations are answered 401 before their body is evaluated (§4.3).

### 8.5.1 Media exception (D-016, D-077)

[Specified: BR-19] The operations marked `payload: binary` in the matrix, exactly `media.upload` and `media.read`, carry raw bytes instead of JSON. Every other rule of this document applies to them unchanged: authentication and scopes (§4), `application/problem+json` errors (§8.1), the evaluation order (§8.6), `Idempotency-Key` (§9) and `ETag`/`If-None-Match` (§8.3). Constants: `media` in `spec/openapi/rest-conventions.json`; vectors: the `media-*` cases of `limits.json`, `preconditions.json` and `idempotency.json`.

- **Upload request.** The body is the raw bytes of one file (no multipart, no base64). `Content-Type` must be one of the allow-listed types of D-016 — `image/png`, `image/jpeg`, `image/webp`, `image/gif`, `image/svg+xml`, `video/mp4`, `audio/mp4` (M4A), `application/pdf` — compared case-insensitively and without parameters; any other type, a parameter, or no type is 415. An empty body is `400 invalid_request` (item `required`, location `body`, path `""`). The server also sniffs the content (D-016); a body that does not match the declared type is `400 invalid_request` with item `invalid_format` and the same location and path. The upload carries no metadata: alt text, caption and attribution (D-016) are set through the media metadata members defined with the media endpoints.
- **Upload limit.** The JSON limits (1 MiB default, 16 MiB ceiling) do not apply. Each allow-listed type has an upload byte limit declared in OpenAPI as `x-noetelia-max-body-bytes`; the values, and the decoded-resource limits (pixels, frames, elements, duration), are `[Specified: v0.2-2]` in `spec/openapi/media-policy.json` (SEC-P5, `MEDIA_STORAGE.md` §2; D-016: configurable up to a ceiling). The outcome is the generic 413 path: a declared `Content-Length` above the limit is refused before reading; otherwise streamed bytes are counted and the connection is closed with 413 when the limit is crossed. A decoded-size bound or the processing budget answers the same `413 payload_too_large` with the `limit` member naming it. Authentication still precedes body evaluation.
- **Upload timing and expiry.** `[Specified: v0.2-2]` A body that stalls (30 seconds without data) or exceeds the request deadline answers `408 upload_timeout`; an upload whose pending lifetime ended before its record could be published answers `409 upload_expired`. Both are retryable only as a **user-initiated** retry (the registry marks them `retry_mode: user`): the user starts a whole new upload, which gets a new copy ID. A client must **not** replay the upload automatically, and the responses carry no `Retry-After`. The retry is safe: nothing was published, and a recorded `Idempotency-Key` outcome exists only for a success, so the key is free and the retry may reuse it (a retry whose first attempt had in fact succeeded replays the recorded `201`). An expired upload never creates a readable record. Per-outcome retry and idempotency behaviour: `MEDIA_STORAGE.md` §7 (D-085).
- **References and unavailable media.** `[Specified: v0.2-2]` A write that references media saves only if every referenced media is published: an unknown ID is `400` (item `invalid_reference`); media that is not published, was retired by a collection or purge, or whose file is missing is `409 attachment_unavailable` listing each in `attachments`. A read of media that is not published or no longer exists is `404 not_found`; a published record whose file is absent is `500 media_file_missing`. The full outcome table is `MEDIA_STORAGE.md` §7.
- **Upload response.** `201` with an `application/json` representation, `Location` and `ETag` (the tag of the stored file, as below). The stored file is immutable and content-addressed (D-016).
- **Upload fingerprint.** See §9: the `body` member is a descriptor of the bytes, so the byte stream itself is never canonicalized.
- **Read response.** `200` whose body is the stored (re-encoded or sanitized, D-077) bytes, with the `Content-Type` of the served file instead of `application/json`; errors remain `application/problem+json`. All media responses carry `X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy` for direct navigation; `application/pdf` carries `Content-Disposition: attachment` (D-077).
- **Read `ETag`.** A strong tag over the lowercase hexadecimal SHA-256 of the served bytes (64 characters, within the revision-token alphabet of §8.3); `If-None-Match` answers `304` as for other content, and `Cache-Control` is `private, no-cache` (§2). Media identifiers address immutable files, so a tag never changes for the same bytes.
- **Ranges.** Byte-range requests are not part of the v1 contract: responses are always complete (`200`) and carry no `Accept-Ranges`. Adding range support is a compatible change (§3.1).

### 8.6 Evaluation order

[Specified: BR-19] A request is processed in this order, so that each failure answer depends only on information the caller is entitled to: (1) HTTP-layer limits (414/431); (2) authentication (401); (3) CSRF for cookie sessions on unsafe methods (403); (4) principal type, then scopes (403); (5) declared body size (413) and media type (415); (6) missing required precondition header (428); (7) body parsing and schema validation together with header syntax (`If-Match`, `Idempotency-Key`), reported at once (400, or 403 `field_not_permitted`); (8) target resolution (404); (9) revision comparison (412) and idempotency lookup (§9); (10) execution: the write safeguards of §4.2 R7 and domain conflicts (409).

## 9. Idempotency and retries

[Approved: D-032, D-033] Learning events carry unique UUIDv7 event identifiers and are idempotently accepted/deduplicated. Acknowledgement occurs only after durable commit. Retry and interrupted-sync recovery are repeat-safe under the sync protocol. Idempotency keys are not a substitute for event IDs, nor for optimistic concurrency.

[Specified: BR-19; Approved for MCP: D-054] Creating operations that may be retried accept an `Idempotency-Key` header. Machine-readable: `spec/openapi/rest-conventions.json`; vectors: `spec/vectors/rest/idempotency.json` (fingerprint golden values hand-computed; scenarios executed by the reference model).

- **Covered operations** are those marked `key-supported` in the matrix: the `create` operations and `media.upload`. The key is optional there; without it the request has no replay protection. On any other operation the header is refused with item code `idempotency_unsupported`.
- **Key format.** 16–64 characters from `[A-Za-z0-9_-]`; a UUID is a good choice. Anything else: item code `invalid_idempotency_key`. The client generates a fresh key per logical operation and reuses it only for retries of that operation.
- **Scope.** A key is scoped to the triple (authenticated principal, operation key, key): another principal or another operation reusing the same string neither replays nor conflicts.
- **Request fingerprint.** SHA-256, lowercase hex, over the RFC 8785 (JCS) canonical form of `{ "operation", "path_params", "query", "body" }` (query values as arrays in received order; absent body = `null`). Headers are not part of it. For `media.upload` the `body` member is the descriptor `{ "content_type", "length", "sha256" }`: the media type lower-cased without parameters, the byte length, and the lowercase hex SHA-256 of the raw bytes (§8.5.1).
- **Outcomes.** First use: executed. Same key and fingerprint after completion: the original `2xx` status and body (including `Location`/`ETag`) are replayed without executing again, marked `Idempotent-Replayed: true`; the replay still requires a currently valid credential and scopes, and returns the originally created representation even if the entity has since changed. Same key, different fingerprint: `409 idempotency_key_reused`. Same key and fingerprint while the first request is still executing: `409 idempotency_in_progress` with `Retry-After: 1`.
- **Only `2xx` outcomes are recorded.** After a `4xx`/`5xx` the key is free again, so a client can correct a rejected request and reuse the key.
- **Retention.** A completed record is replayable for 86400 seconds (24 hours) after completion; from that instant the key is free and may carry a different request. The window exceeds the longest retry back-off a client is expected to use; it is not a long-term uniqueness guarantee (use stable identifiers for that).
- **Atomicity.** The key record is written in the same database transaction as the effect, so a crash leaves either both or neither; "in progress" exists only while that transaction is open and never persists.

## 10. Synchronization contract boundary

[Approved: D-032, ADR-0003] The sync architecture is a custom commit-ordered change log with cursor-based repeat-safe pull of selected content, tombstones and resync fallback; idempotent event push with durable acknowledgements; server-recomputed projections; push before pull; server replay authoritative. There is no maximum offline period. Late events are ordered by occurrence time per objective with plausibility checks.

[Approved: D-033] Client-writable registers use latest occurrence time wins for section reading state and objective activation/suspension/resumption; server-terminal states cannot be overridden. Saved session configurations use latest change wins per record, with deletion beating older edits. Sync selection is device-local and also stored server-side per device. See `OFFLINE_SYNC_PROTOCOL.md` for exact wire-level endpoints, cursors, payloads, ordering, conflict/reconciliation rules and examples; the conventions of §§2–9 apply to them except where that document states otherwise.

## 11. Machine-readable contract and testing

[Approved: D-059] `spec/openapi/v1.yaml` is the published REST contract, with schemas in `spec/schemas/{content,exercises,events,sync}/`. Generated contract files are drift-checked in CI; breaking changes are checked against the last release. Hand-maintained fixtures and vectors remain the reference for client/server deterministic behaviour.

[Specified: BR-19] The REST conventions add these hand-maintained artifacts (layout extension recorded in `spec/README.md`):

| Artifact | Content |
|---|---|
| `spec/schemas/rest/*.schema.json` | JSON Schema 2020-12: common scalars, error body, page envelope, scope matrix, conventions file, vector-file envelope. `$id`s are relative and versioned (`rest/v1/…`); the absolute URI base remains open (D-059). |
| `spec/openapi/rest-conventions.json` | Constants of §§2–9: limits, media exception, pagination bounds, idempotency retention and fingerprint, deprecation periods, error-code registry. |
| `spec/openapi/scope-matrix.json` | The operation/scope matrix of §4.2, including the `safeguards` (R7) and `payload` (§8.5.1) annotations. |
| `spec/openapi/v1.yaml` | `[Specified: v0.2-14]` The OpenAPI 3.1.2 contract of the operations of v0.1.0 and v0.2.0, validated and checked against the matrix by `packages/contract-tests` (§14). |
| `spec/openapi/media-policy.json`, `spec/schemas/media/*.schema.json`, `spec/vectors/media/lifecycle.json` | `[Specified: v0.2-2]` Per-type upload and decoded limits, timings, the media state machine, audit keys, response headers and media outcomes (`MEDIA_STORAGE.md`); lifecycle conformance vectors executed by the reference model in `packages/contract-tests`. |
| `spec/vectors/rest/{errors,authentication,preconditions,idempotency,pagination,limits,scope-decisions}.json` | Conformance vectors with the TEST-P3 envelope: case ID, requirement/decision references and expected result. `reference` cases are executable from the case alone; `implementation` cases describe an HTTP exchange to run against a server once the endpoint exists. Golden values are hand-written, never produced by the implementation under test (`TESTING_STRATEGY.md` §2.1). |

[Established: FR-API-004, FR-MOB-015, PRC-TEST-002] Contract tests validate API examples and schemas; Noetelia CI validates the language-independent learning and sync test vectors against the server implementation. `packages/contract-tests` validates every artifact above against its schema and runs the reference evaluators (`pnpm test`); the server's own HTTP tests will execute the `implementation` vectors. The separate mobile project may consume the released contracts and vectors; this repository does not implement or test the Swift client.

## 12. Decisions made by this specification

This section lists the choices that BR-19 left to the specification card, so that the owner approves them explicitly with the spec PR; none changes an approved decision of D-033…D-038, D-054, D-057, D-059, D-068 or D-072.

1. Error body: RFC 9457 problem document with the five shared categories and a stable code registry; authentication failures are category `forbidden`, code `unauthenticated` (§8.1–8.2).
2. HTTP status mapping and the single-answer authentication behaviour, including no credential oracle, no redirects and Bearer challenges (§4.3, §8.2).
3. Strong `ETag` = opaque revision token, `If-Match` mandatory on conditional writes, distinct 428/400/412 outcomes, wildcard refused (§8.3).
4. `Idempotency-Key` format, scope, fingerprint, 2xx-only recording and a 24-hour retention for creating operations (§9).
5. Keyset cursor pagination: `limit` 1–200 (default 50), strict parameters, parameter-bound cursors (§7).
6. Request limits: 1 MiB default JSON body (16 MiB ceiling, 16 KiB unauthenticated), depth 32, 100 reported validation items (§8.4–8.5).
7. Versioning and deprecation: compatible/breaking catalogue, 12-month deprecation notice and previous-major support, `Deprecation`/`Sunset` headers (§3).
8. OpenAPI 3.1.2 with the 2020-12 dialect, operation keys as `operationId`s and `x-noetelia-*` annotations (§3.4).
9. Scope matrix rules R1–R7 and the v0.1–v0.2 table, in particular: write and delete operations also require `knowledge:read` (R1); restore uses `knowledge:delete` (R5); folder, tag and relationship removal use `knowledge:delete`; `meta.get` requires authentication but no scope; the health endpoints are unauthenticated (§4.2).
10. **Agent principals and the D-051/D-055 safeguards (R7, security-relevant).** Operations that change or remove existing knowledge carry the change-class or dry-run/confirmation safeguards, whose REST wire form for the session principal is fixed in §14.3 (decision D-6, D-086); until the MCP wire card specifies the shared mechanism for agents, agents are **not** offered those operations over REST: every `delete`, every `update` of article, section and source, `section.create` and `revision.revert`. Agents keep reads, top-level creates (article, source, folder, tag, relationship, media), folder/tag updates and `trash.restore`. The alternative — admitting agents with a REST dry-run/token mechanism defined now — would pre-empt the MCP wire card; adding agents later is a compatible change (§4.2 R7, §3.1).
11. **Media exception (§8.5.1).** `media.upload` takes raw bytes with an allow-listed `Content-Type` (D-016) under a per-type limit whose values stay with SEC-P5; `media.read` returns the stored bytes with a strong SHA-256 `ETag`; the upload fingerprint uses a `{ content_type, length, sha256 }` descriptor; byte ranges are deliberately outside v1 (video seeking in some browsers needs them, so a compatible addition is expected with the editor/media work).
12. Authentication refinement: an `Authorization` header with any non-Bearer scheme is an invalid credential, never a fallback to the cookie (§4.3).
13. **Media storage outcomes (card v0.2-2, owner-gated `spec/**` change).** Four registry codes — `attachment_unavailable` (409), `upload_expired` (409, retryable by the user), `upload_timeout` (408, retryable by the user; 408 joins the `transient` category) and `media_file_missing` (500) — the error members `attachments` and `limit`, the optional registry member `retry_mode: user`, and the per-type limits of `spec/openapi/media-policy.json` replacing the placeholder of item 11. The lifecycle behind them (pending expiry, conditional publication, collection and purge) is `MEDIA_STORAGE.md`; the owner approved these additions with per-outcome retry and idempotency behaviour on 2026-12-11 (O-4, D-085, `MEDIA_STORAGE.md` §7 and §11).

14. **v0.2.0 knowledge contract (card v0.2-14, owner-gated `spec/**` change).** `spec/openapi/v1.yaml`, the routes and fields of the knowledge operations, the located validation items, the REST wire form of dry run and confirmation for the session principal (D-6, approved by the owner, D-086), the whole-article document (P-1), the claim-removal rule (P-2) and the resolution of the UI checklist (§14).

### Owned elsewhere

- Endpoint inventory, paths, verbs and request/response schemas: the domain specifications and the generated OpenAPI document; no endpoint map is defined here.
- Exact sync request/response schemas, cursor/selection/snapshot bounds and clock policy: `OFFLINE_SYNC_PROTOCOL.md` (BR-18, before v0.4.0).
- Native login/token endpoint details, throttle and session values, CSRF mechanism and remaining security profiles: `SECURITY.md` §2 and SEC-P1…P6 (BR-20).
- MCP wire conventions (tool schemas, limits, idempotency semantics for MCP): `MCP_SPECIFICATION.md` and `spec/mcp/` (separate BR-19 card, before v0.3.0); the REST values above are the shared baseline that card starts from.

## 13. Source references

- `docs/README.md` — status labels and document ownership.
- `docs/PROJECT_SCOPE.md` — CON-001…012, especially CON-003, CON-009, CON-010 and CON-012.
- `docs/FUNCTIONAL_REQUIREMENTS.md` — FR-API-*, FR-SRCH-*, FR-MOB-*, FR-AUTH-*.
- `docs/NON_FUNCTIONAL_REQUIREMENTS.md` — NFR-INT-*, NFR-SEC-*, NFR-SYNC-001, NFR-CONS-001, PRC-REL-004 and PRC-TEST-002.
- `docs/DECISION_LOG.md` — D-032…039, D-042…043, D-046, D-053, D-054, D-057, D-059, D-068, D-072, D-079 and D-080.
- `docs/BASELINE_REVIEW.md` — BR-19.
- `docs/adr/0003-sync-architecture.md` — approved synchronization architecture.
- `docs/SECURITY.md`, `docs/OFFLINE_SYNC_PROTOCOL.md`, `docs/MCP_SPECIFICATION.md`, `docs/RELEASE_MANAGEMENT.md`, `docs/MOBILE_INTEGRATION_REQUIREMENTS.md`, `docs/TESTING_STRATEGY.md` — owning detailed contracts and integration obligations.
- `spec/README.md` — approved machine-readable contract layout and licensing.

## 14. v0.2.0 knowledge contract and UI gap ledger (card v0.2-14)

> **[Specified: v0.2-14] — DRAFT.** Not binding until the gates of §14.6 are met: UX sign-off recorded, independent reviewer sign-off, owner approval of the `spec/**` paths, exact-head CI. Every row of §14.4 and §14.5 with status `open` blocks the merge.

### 14.1 What the contract covers

`spec/openapi/v1.yaml` (OpenAPI 3.1.2, §3.4) is the published REST contract of the operations of v0.1.0 (operational and authentication) and v0.2.0 (knowledge): 51 operations bound one-to-one to the operation keys of `spec/openapi/scope-matrix.json`, including fields, pagination, documented empty states and every applicable error for the cards v0.2-4 … v0.2-11. Scopes, principals, preconditions, idempotency, safeguards and the media limits are copied from the matrix and `spec/openapi/media-policy.json` and are checked for equality by `packages/contract-tests` (`openapi-contract.test.ts`); the examples of the document are validated against its schemas. Claims have no write operations: the owner removed `claim.create`, `claim.update` and `claim.delete` from the matrix (decision G-1, §14.4), so the document binds every operation of the matrix. The handler cards v0.2-4 … v0.2-10 implement against this document and must not change it in a handler PR: a UI-facing amendment is a separate, independently reviewed PR with UX sign-off (§14.6).

### 14.2 Operation and route table

The table is checked against `v1.yaml` by the repository tests. Paths are relative to the server URL `/api/v1`, except the three operational paths.

| Operation key | Route | Success |
|---|---|---|
| `health.live` | `GET /health/live` | 200 |
| `health.ready` | `GET /health/ready` | 200 |
| `meta.get` | `GET /api/meta` | 200 |
| `auth.login` | `POST /api/v1/auth/login` | 200 |
| `auth.link.redeem` | `POST /api/v1/auth/link/redeem` | 200 |
| `auth.logout` | `POST /api/v1/auth/logout` | 204 |
| `auth.session.get` | `GET /api/v1/auth/session` | 200 |
| `auth.password.change` | `POST /api/v1/auth/password/change` | 204 |
| `session.list` | `GET /api/v1/sessions` | 200 |
| `session.revoke` | `DELETE /api/v1/sessions/{session_id}` | 204 |
| `folder.list` | `GET /api/v1/folders` | 200 |
| `folder.create` | `POST /api/v1/folders` | 201 |
| `folder.get` | `GET /api/v1/folders/{folder_id}` | 200 |
| `folder.update` | `PATCH /api/v1/folders/{folder_id}` | 200 |
| `folder.delete` | `DELETE /api/v1/folders/{folder_id}` | 200 |
| `tag.list` | `GET /api/v1/tags` | 200 |
| `tag.create` | `POST /api/v1/tags` | 201 |
| `tag.get` | `GET /api/v1/tags/{tag_id}` | 200 |
| `tag.update` | `PATCH /api/v1/tags/{tag_id}` | 200 |
| `tag.delete` | `DELETE /api/v1/tags/{tag_id}` | 200 |
| `article.list` | `GET /api/v1/articles` | 200 |
| `article.create` | `POST /api/v1/articles` | 201 |
| `article.get` | `GET /api/v1/articles/{article_id}` | 200 |
| `article.update` | `PATCH /api/v1/articles/{article_id}` | 200 |
| `article.delete` | `DELETE /api/v1/articles/{article_id}` | 200 |
| `section.list` | `GET /api/v1/articles/{article_id}/sections` | 200 |
| `section.create` | `POST /api/v1/articles/{article_id}/sections` | 201 |
| `section.get` | `GET /api/v1/sections/{section_id}` | 200 |
| `section.update` | `PATCH /api/v1/sections/{section_id}` | 200 |
| `section.delete` | `DELETE /api/v1/sections/{section_id}` | 200 |
| `claim.list` | `GET /api/v1/claims` | 200 |
| `claim.get` | `GET /api/v1/claims/{claim_id}` | 200 |
| `source.list` | `GET /api/v1/sources` | 200 |
| `source.create` | `POST /api/v1/sources` | 201 |
| `source.get` | `GET /api/v1/sources/{source_id}` | 200 |
| `source.update` | `PATCH /api/v1/sources/{source_id}` | 200 |
| `source.delete` | `DELETE /api/v1/sources/{source_id}` | 200 |
| `relationship.list` | `GET /api/v1/relationships` | 200 |
| `relationship.create` | `POST /api/v1/relationships` | 201 |
| `relationship.get` | `GET /api/v1/relationships/{relationship_id}` | 200 |
| `relationship.delete` | `DELETE /api/v1/relationships/{relationship_id}` | 200 |
| `media.upload` | `POST /api/v1/media` | 201 |
| `media.read` | `GET /api/v1/media/{media_id}` | 200 |
| `revision.list` | `GET /api/v1/revisions` | 200 |
| `revision.get` | `GET /api/v1/revisions/{revision_id}` | 200 |
| `revision.revert` | `POST /api/v1/revisions/{revision_id}/revert` | 200 |
| `change.list` | `GET /api/v1/changes` | 200 |
| `trash.list` | `GET /api/v1/trash` | 200 |
| `trash.restore` | `POST /api/v1/trash/{entity_id}/restore` | 200 |
| `trash.purge` | `DELETE /api/v1/trash/{entity_id}` | 200 |
| `search.query` | `GET /api/v1/search` | 200 |

### 14.3 Mechanisms the contract defines for the knowledge operations

- **Representations.** Every entity carries `id`, `revision` (the `ETag` token), `created_at` and `updated_at` (UN-X-06). Collections use the §7 envelope; each documents its default order, which always ends with `id`. An empty result is `200` with `items: []` and `next_cursor: null`; the document carries an example for the library, the article list, the trash and a search without hits. There is no `total` (§7: only where an operation documents one).
- **Content as source plus AST.** A body is `{ source, ast }`: the canonical Noetelia Markdown and the normalized AST of `spec/schemas/content/ast.schema.json` (D-012). No member carries HTML. `article.get` embeds the whole section tree (at most 500 sections) and an `included` bundle with the resolved link targets, the cited sources and the media descriptors of the returned content, so a reading view needs no N+1 requests (UN-READ-02/05/06/08). Unknown or purged link targets and unavailable media are stable markers (`state: unavailable`, absent descriptor), not errors.
- **Located validation errors.** A violation of the Markdown dialect is reported in `errors[]` with the ordinary `location`/`path`/`code`/`message` plus `span` (`start`/`end` with `line`, `column`, `offset`), `rule` and `details` of the parser's located error (`spec/schemas/content/validation-error.schema.json`), all at once (UN-EDIT-03). A reference the parser cannot check alone (unknown ID, media not published) is `400` `invalid_reference` or `409` `attachment_unavailable`.
- **Soft delete.** `DELETE` of an entity answers `200` with the `TrashItem` (§2: the resulting representation). Folders refuse deletion while non-empty (`folder_not_empty`); other entities with dependents need a confirmation (below).
- **Dry run and confirmation (rule R7, session principal only; decision D-6, `[Approved, owner]`).** `dry_run=true` on `article.update`, `section.update`, `source.update`, `revision.revert` and every `*.delete` validates exactly like the real call, **including the precondition** (a dry run whose `If-Match` is stale answers `412 stale_revision`, so a dialog reloads instead of confirming a stale preview), writes nothing (no revision, no audit success record) and answers `DryRunResult`: warnings (for instance changed numbers or units under `editorial`, D-051), the dependents, `affected_objectives` (always empty in v0.2.0) and a `confirmation_token` with `expires_at`. The token travels in the request header **`X-Confirmation-Token`** on every operation that takes it (never in the URL or in the body; ASVS V14.2.1, `SECURITY.md`), and the free-text reason of a delete in the header **`X-Delete-Reason`** (UTF-8, percent-encoded, at most 500 characters counted in Unicode code points, which is at most 6000 encoded octets; also never in the URL). A `superseded` write, a delete with dependents and a section write that removes a claim with dependents ("Claim removal" below) carry the token, otherwise `409 state_conflict` (`confirmation_required`, `dependents_require_confirmation`). The agent principal type stays excluded from these operations (§4.2 R7) until the MCP wire card fixes the shared mechanism; this form is session-only and may be superseded compatibly. The blast-radius limit of D-055 (25 objectives) is an MCP rule and has no effect without a learning engine.
- **Confirmation token (match rule, D-055, D-6).** A token confirms a write only if **all** of these hold: (1) the same operation key; (2) the same target ID; (3) the `If-Match` revision of the write equals the revision the dry run was evaluated at, and the target is still at it; (4) the same authenticated session (a token is never valid for another session, and never for an agent or device); (5) the same request fingerprint: SHA-256 over the RFC 8785 canonical form of `{ "operation", "path_params", "query", "body" }` as in §9 with `dry_run` removed from the query, so the body (including `change_class` and `reason`) and the other parameters of the real call are exactly those previewed (headers are not part of the fingerprint: the optional `X-Delete-Reason` is recorded with the trash entry, does not change what is previewed and may therefore differ between the dry run and the write); (6) at most 10 minutes have passed (`expires_at`). A token that fails the match answers `409 state_conflict` with item **`confirmation_invalid`** (location `header`, path `/X-Confirmation-Token`) and `details.reason`: `expired` (6), `void` (3: the target's state changed after the dry run in a way that does not change its revision, for instance a new relationship on a claim or a change of a dependent; a changed revision is `412` before the token is examined, so a `void` is rare) or `mismatch` (1, 2, 4 or 5; the answer never says which part differs, so it is no oracle); an unknown or malformed value is `mismatch` or `400 invalid_format` respectively. A write whose `If-Match` is stale is `412` before the token is examined (§8.6). The client repeats the dry run on `confirmation_invalid`, shows its result again and never retries the write with the old token. Because a successful write changes the revision, a token is effectively single-use.
- **Change class (D-051, D-055).** `reason` is required for `refined` and `superseded`. For an existing entity (`article.update`, `section.update`, `source.update`, `revision.revert`) a `superseded` write needs the `X-Confirmation-Token` of a matching dry run, otherwise `409 confirmation_required`. `section.create` adds a section that supersedes nothing, so `superseded` there is `400` item **`change_class_not_applicable`** at `/change_class`; `article.create` and the other creates carry no change class. The rule is the same on every one of these request schemas (`ChangeClass` in `v1.yaml`).
- **Claim removal (D-014, G-1; proposal P-2).** A claim has no write operation (G-1); it is created, changed and removed only through the section Markdown. A write **removes a claim** when a claim ID that exists before the write is absent from the claim directives of the whole knowledge base after it (a claim whose directive moves to another section in the same write keeps its ID and is not removed). The rule applies to every write that can change a section body: `section.update`, the document save of `article.update` and `revision.revert` of a section or an article (`trash.restore` never removes a claim). A removed claim **has dependents** when a `disputes` or `supports` relationship has it as an endpoint or a citation is attached to it (objectives and verifications arrive with the learning milestone, so they never count in v0.2.0). Without the `X-Confirmation-Token` of a matching dry run such a write answers `409 state_conflict` with item **`dependents_require_confirmation`** (location `body`, path `""`), `details.claim_ids` (the removed claims that have dependents) and `details.dependents` (`DependentSummary` entries of entity type `claim` and kind `relationship` or `citation`, with their counts), and writes nothing; an unusable token is `confirmation_invalid` as everywhere. The dry run of the same request lists the same `dependents` and returns a token. With the token the write goes ahead in one transaction and **the relationships whose endpoint was a removed claim are soft-deleted with it**: they appear in the trash as separate `relationship` items, are never left dangling and are never silently kept, and they can be restored with `trash.restore` once the claim exists again, for instance after `revision.revert` of the section (D-053). Citations of the removed claim reattach by position to the enclosing claim or else to the section, or disappear with their text (`provenance-1.md` §1, D-014). D-014 names "reassignment"; v0.2.0 has no operation that reassigns a claim, so the explicit confirmation is the reassignment the contract offers. A claim without dependents is removed without confirmation. After the write `claim.list` and `claim.get` no longer return the claim. The item and the rule are the same on each of the three writes; the example `ErrorClaimDependents` of `v1.yaml` shows the shape.
- **Article revisions (D-013, P-1).** The revision of an article is the manifest token of its section versions. **Every write that changes a section changes the revision of every affected article**: `section.create`, `section.update` (content, summary, title or position), `section.delete`, `trash.restore` of a section and `revision.revert` of a section; a section moved from one article to another (`section.update` with `article_id`) changes **both** articles. A section write itself is conditional only on the revision of the section (D-013), so edits of different sections never conflict. A whole-article document save is conditional on the article `If-Match`; because it carries the text of every section, a concurrent section write makes it a true `412 stale_revision` (the client reads and merges; the server never overwrites the section edit). The caller's own section writes cause no false `412`, because their responses return the new article token (below). **Every such response returns the new article token(s)** as `affected_articles` (`ArticleRevisionRef`: `article_id`, `revision`, `previous_revision`; at most two entries) in the `Section` of `section.create` and `section.update`, in the `TrashItem` of `section.delete`, in the `RestoreResult` of a section restore and in the restoring `Revision` of a section revert. `previous_revision` is the revision of the article immediately before that write. **Adoption rule:** a client that holds the article in an editor adopts `revision` as the `If-Match` of its next save **only if `previous_revision` equals the baseline token it holds**; this is the case for its own consecutive writes (each response's `previous_revision` is the token adopted from the previous one), for instance the P-1 two-step removal (delete the section, then save the document again), which is therefore not a false `412`. If `previous_revision` differs, another session changed the article in between and the response token already includes that change, which the client's copy lacks: the client does **not** adopt the token, it re-reads the article (`article.get`) and merges, so that its next save can never overwrite the foreign edit unseen. A replay of an idempotent `section.create` (`Idempotent-Replayed: true`) returns the `affected_articles` of the original answer, which may be stale; the client re-reads the article instead of adopting them. The examples `SectionCreated`, `SectionMoved` and `SectionDeleted` of `v1.yaml` show the shape; tests check the schemas, the examples and this rule.
- **Document grammar (P-1; located, named errors).** The grammar of the whole-article document is implemented **once**, in `packages/content`: one parser (source to TL;DR and heading sections) and one composer (the document source from a stored article or from an article snapshot). The server (save, `dry_run`, `include=document`, revision snapshots) and the web client (live diagnostics, history compare) use the same code, so `include=document` and the composed document of an `ArticleSnapshot` of the same revision are identical and the compare view shows no phantom changes. Rules: the text before the first heading is the TL;DR (`summary` profile, at most 4000 characters counted in Unicode code points); a heading is an ATX line `#`…`######` outside fenced code and math blocks; **the first heading is level 1**; each following heading is at most one level deeper than its predecessor (it may be any level up to that, shallower or equal); the heading text is the section title, taken verbatim as plain text (no inline Markdown is interpreted), 1 to 200 characters counted in Unicode code points. Violations are `400 invalid_request` items with the parser-style members `span`, `rule` and `details`, all reported at once; the grammar rules use the document-grammar rule namespace `NDG` (the Markdown dialect's own rules stay `NMD`, `noetelia-markdown-1.md` §7): `first_heading_level` (NDG-E001), `heading_level_jump` (NDG-E002), `tldr_too_long` (NDG-E003), `section_ids_mismatch` (NDG-E004, path `/document/section_ids`, `details.headings` and `details.section_ids`), `duplicate_section_id` (NDG-E005), `empty_heading` (NDG-E006) and `heading_too_long` (NDG-E007). Section texts are validated with the `body` profile and report their ordinary Markdown codes, with spans relative to the document source; an ID that is not a section of the article is `invalid_reference`. `span` offsets count Unicode code points (`noetelia-markdown-1.md` §4); the web editor converts them to its own units. The example `ErrorDocumentGrammar` shows the shape.
- **Whole-article document (proposal P-1).** `article.get?include=document` returns the whole-article editing view (`source` plus the heading-to-section-ID mapping `headings`); `article.create` and `article.update` accept a `document` (`source`, `section_ids`) that maps headings to existing section IDs or creates sections for new headings (D-019). Grammar and its named errors: "Document grammar" above; a heading line opens a section whose depth is the heading level, whose title is the heading text and whose body is the text up to the next heading; section summaries stay outside the document. A document save never removes a section: an omitted existing section is `409` `section_removal_not_allowed` and is deleted with `section.delete` (whose answer carries the new article token, "Article revisions" above). The save answers with the new `Article` including `save` (`revision_id`, `revision_number`, `warnings`, the new `headings`; UN-EDIT-07).
- **Revisions.** `revision.list` and `revision.get` address the revisioned entities article, section and source by entity type and ID; a snapshot carries canonical sources and ASTs (an article snapshot is the manifest of its section snapshots, D-013). `revision.revert` takes the **entity's** `If-Match`, a `change_class` and `reason`, and answers the new restoring `Revision` with the new entity `ETag`; there is no bulk revert (D-077). `change.list` filters by `principal_type` (`session` is the owner, `agent`), `change_class`, `entity_type` and period.
- **Trash.** `trash.list` items carry `revision` (the `If-Match` value), `deleted_by`, `reason`, `parent`, `restorable` and the reasons a restore is blocked. `trash.restore` answers the restored entity and the number of restored relationships (and `affected_articles` for a section). `trash.purge` is `admin`/session-only with CSRF and `If-Match`; `dry_run=true` answers the `PurgeImpact` (counts only; decision D-4) and the real purge answers `200` with the `PurgeResult`, never an empty `204`. Both carry the disclosures that `MEDIA_STORAGE.md` §6.3 item 4 requires of the purge confirmation (D-085): `counts.media_withdrawn` (media withdrawn and no longer served), `counts.media_retained` (media that stay because another retained revision references them, no tombstone), the **withdrawal time** (`PurgeImpact.media_withdrawal: at_confirmation`; `PurgeResult.media_withdrawn_at`, equal to `purged_at`), `gc_grace_seconds` and the **earliest unlink time** `earliest_unlink_at` (withdrawal plus `gc_grace_seconds`; in the dry run a lower bound computed from the instant of the answer). Bytes are unlinked only by the next owner-triggered `noetelia media gc` after that instant; the confirmation wording, including the backup consequence of `MEDIA_STORAGE.md` §6.4 (O-6), belongs to the purge UI card v0.2-9. A purge is atomic: after a failure the item, its revisions and its search visibility are unchanged, there is no success audit record and there is no partial-success response.
- **Search.** `search.query` takes `q`, `match` (`text` | `title_prefix`), the folder scope (`folder_id`, `descendants`, `home_only`), `tag_id`, `entity_type`, `language` and cursor parameters. A hit carries a plain-text `snippet` with `highlights` as UTF-16 `[start, end)` ranges, never HTML. Syntax errors are `400` items at `/q`. A first page without hits carries up to three `suggestions`. Learning-derived filters (and with them the R4 conditional scope) are added by a compatible change when the learning milestone ships.
- **Media.** The upload and read outcomes are those of `MEDIA_STORAGE.md` §7; `413` names the exceeded `limit`, `415` lists `accepted_media_types`, `408`/`409` expiry are user-retryable (`retryable: true`, no `Retry-After`). Media metadata (alt text, caption, attribution, licence) is part of the media directive in the section body (`spec/markdown/noetelia-markdown-1.md` §3); v0.2.0 has no media metadata member or write operation.
- **Domain item codes.** The item codes of the knowledge operations (`would_create_cycle`, `folder_not_empty`, `name_taken`, `relationship_exists`, `dependents_require_confirmation`, `confirmation_required`, `confirmation_invalid`, `change_class_not_applicable`, `section_removal_not_allowed`, `parent_trashed`, `folder_trashed`, `endpoint_trashed`, `self_relationship`, `invalid_endpoint_type`, `unbalanced_quote`, `exclusions_only`, and the document-grammar codes of "Document grammar" above) are listed with their status, their `rule` where they have one, and the keys of their `details` in `x-noetelia-item-codes` of `v1.yaml`; the set is open (§8.4). `details` objects are free-form in the schema and documented per code in that list (finding L3 of the review, accepted).

### 14.4 Decisions, proposals and gaps

| ID | Subject | Resolution | Status |
|---|---|---|---|
| D-1 | Upload limits before the upload (UN-EDIT-11) | Not part of `meta.get`: the limits are published in `spec/openapi/media-policy.json`; a violation answers `413` (`limit`) or `415` (`accepted_media_types`). The UI works error-only. | decided |
| D-2 | Reading state in the knowledge contract (UN-LIB-06, UN-READ-04) | Omitted from v0.2.0: it is learning data (D-024) and arrives with the learning operations (`learning:read`/`learning:write`); adding members and operations later is compatible (§3.1). | decided |
| D-3 | A trashed article opened by direct URL (UN-READ-12) | The same `404 not_found` as a missing one; the Trash page is the way back. | decided |
| D-4 | Purge impact summary (UN-TRASH-03) | `dry_run=true` on `trash.purge` answers `PurgeImpact`; no new operation key. | decided |
| D-5 | Principal filter of the change feed (UN-REV-07) | `principal_type` with the values `session` (labelled owner by the UI) and `agent`. | decided |
| D-6 | REST wire form of the R7 safeguards for the session principal | `dry_run=true`; the `X-Confirmation-Token` header (never URL or body) and, for DELETE, the `X-Delete-Reason` header; the token is bound to operation, target, `If-Match` revision, authenticated session and the fingerprint of the exact request previewed (including `change_class`); `confirmation_invalid` with `details.reason`; as in §14.3. Security-relevant: the owner approved this form without a security exception (recorded as D-086). | decided (owner approved, D-086) |
| P-1 | Whole-article document grammar and section-removal rule | As in §14.3 (D-019 leaves the heading mapping to this contract), with the named grammar errors and the rule that section writes change the revision of every affected article and return the new token with the revision it replaced (adoption rule, UX R4). | decided (proposal; UX and owner approve with the PR) |
| P-2 | Removing a claim by editing the section body (D-014 after G-1) | As in §14.3, "Claim removal": a write that removes a claim with dependents (`disputes`/`supports` relationships, citations) answers `409 dependents_require_confirmation` with `details.claim_ids` and `details.dependents` unless the matching `X-Confirmation-Token` is sent; the dry run lists the dependents; with the token the relationships are soft-deleted with the claim and restorable from the trash. Applies to `section.update`, the document save of `article.update` and `revision.revert`. | decided (proposal; owner and UX approve with the PR) |
| G-1 | Claim writes: `claim.create`, `claim.update`, `claim.delete` | Claims, citations and their locators are derived from the section body in the revision transaction (`provenance-1.md` §1), so the body is the only authoritative statement. The three keys are removed from the v0.2.0 matrix (`scope-matrix.json`, §4.2, the R7 vectors); the contract binds `claim.list` and `claim.get`. Claim edits go through the section Markdown (`section.update`, a document save) and the derived claim data is updated in the revision transaction. v1 is not frozen before v0.5.0 (§3.1). The removal of a claim by editing the body is governed by P-2. | decided (owner approved, D-086) |
| G-2 | Derived backlinks (UN-READ-10) | Internal links create derived mentions, not relationships (D-018); the matrix has no operation for them. v0.2.0 offers explicit relationships only; the UI hides the backlink slot. | deferred |
| G-3 | Revision `entity_type` for relationships and claim metadata (D-052) | `revision.list`/`revision.get` cover article, section and source. Relationship creation/removal and claim metadata are listed by D-052 as revisioned, but claims are derived from the section body (G-1) and a relationship is created or soft-deleted with its own operations, which the trash and the audit log record. Adding the entity types is a compatible change when a screen needs them. | deferred |
| G-4 | Per-code `details` schemas | The `details` object of an item is free-form in `error.schema.json`; its keys are documented per code in `x-noetelia-item-codes`. Typed `details` per code is a compatible tightening when handlers exist. | deferred |

### 14.5 Ledger: every row of the UI checklist (`docs/design/knowledge-ui/DATA_NEEDS.md`)

| ID | Resolution in the contract | Status |
|---|---|---|
| UN-X-01 | `SessionState` of `auth.session.get` gains `principal` with `scopes` next to `csrf_token` (additive; the v0.1.0 handler does not return it yet). The handler change has no owner yet: the orchestrator assigns it to a card (proposal: the first knowledge handler card v0.2-4, which first needs the scopes); until it ships the UI handles `403` (UN-TRASH-05). | resolved |
| UN-X-02 | Page envelope; no total. | resolved |
| UN-X-03 | `Problem` schema with examples; the UI branches on `code` and `retryable`. | resolved |
| UN-X-04 | `412` documents `current`; example `ErrorStaleRevision`. | resolved |
| UN-X-05 | `401` and `403` are documented on every authenticated operation. | resolved |
| UN-X-06 | `id`, `revision`, `created_at`, `updated_at` on every entity. | resolved |
| UN-X-07 | Empty page examples for library, article list, trash, search. | resolved |
| UN-X-08 | `language` on article summaries, section override, search hits. | resolved |
| UN-X-09 | `429`/`503` with `Retry-After`; user-initiated retry only. | resolved |
| UN-X-10 | No API for the theme preference (device-local). | resolved |
| UN-LIB-01 | `Folder` with `parent_id`, `path`, `child_count`, `article_count`, `article_count_with_descendants`; flat list ordered parent, name, id. | resolved |
| UN-LIB-02 | Every article needs `home_folder_id`; no unfiled bucket. | resolved |
| UN-LIB-03 | `Tag` with `article_count`, `aliases`; sort `name` or `-article_count`. | resolved |
| UN-LIB-04 | `ArticleSummary` with `home_folder` breadcrumb, `cross_listed`, `tags`, `language`, `updated_at`, `revision`. | resolved |
| UN-LIB-05 | `folder_id`, `descendants`, `home_only`, `tag_id` (AND), `language`, `sort`; cursor bound to the filters. | resolved |
| UN-LIB-06 | Reading state omitted in v0.2.0 (D-2). | decided |
| UN-LIB-07 | `ArticleCreate` requires `title`, `language`, `home_folder_id`; errors per field. | resolved |
| UN-LIB-08 | `folder_not_empty` with `details`; delete with dependents and the dry run. | resolved |
| UN-LIB-09 | Plain empty pages. | resolved |
| UN-READ-01 | `Article` with metadata, `tldr`, sections with `{source, ast}`, `revision`/`ETag`. | resolved |
| UN-READ-02 | Whole section tree embedded (at most 500 sections); `section.list` pages it. | resolved |
| UN-READ-03 | `summary` and `body` are separate members. | resolved |
| UN-READ-04 | Per-section reading state and completion omitted in v0.2.0 (D-2). | deferred |
| UN-READ-05 | `included.link_targets` with title and `state` (`live`, `trashed`, `unavailable`). | resolved |
| UN-READ-06 | `included.sources` (summary) and `source.get`; bibliography formatted client-side (citeproc-js, D-045). | resolved |
| UN-READ-07 | `coverage` (`eligible`, `cited`, `uncited`, `state`) on sections and the article. | resolved |
| UN-READ-08 | `included.media` with type, dimensions, renditions; same-origin URL `media.read`; alt, caption, attribution from the directive. | resolved |
| UN-READ-09 | Missing or unpublished media is `404`; a missing file is `500 media_file_missing`, not retryable. | resolved |
| UN-READ-10 | `relationship.list` with `entity_id`, `direction`, `type`, titles and state; derived backlinks deferred (G-2). | decided |
| UN-READ-11 | `latest_revision` on `Article`. | resolved |
| UN-READ-12 | Same `404` (D-3). | decided |
| UN-EDIT-01 | `include=document`: `source` and the `headings` mapping (P-1). | decided |
| UN-EDIT-02 | `change_class` and `reason` members of the update; the UI defaults to `editorial`. | resolved |
| UN-EDIT-03 | `errors[]` items with `span`, `rule`, `details`; the document grammar errors are named (`first_heading_level`, `heading_level_jump`, `tldr_too_long`, `section_ids_mismatch`, …; §14.3 "Document grammar"). | resolved |
| UN-EDIT-04 | `dry_run=true` validates server-side without saving; the client parser still gives live diagnostics. | decided |
| UN-EDIT-05 | Warnings, `confirmation_token` in the `X-Confirmation-Token` header, the match rule and the item `confirmation_invalid` (`expired`, `void`, `mismatch`); stale dry run is `412` (D-6, §14.3). | decided |
| UN-EDIT-06 | Client-side diff. | resolved |
| UN-EDIT-07 | `save` member with revision number and the new `headings`; section writes return the new article token in `affected_articles` (§14.3 "Article revisions"). | resolved |
| UN-EDIT-08 | `search.query` with `match=title_prefix` and `entity_type`. | resolved |
| UN-EDIT-09 | `source.list` `q`, `tag_id`, `type`; `claim.list` `article_id`. | resolved |
| UN-EDIT-10 | Registry codes with `retryable`; `415` lists `accepted_media_types`; `413` names `limit`; alt text is enforced by the directive grammar (located `missing_attribute`). | resolved |
| UN-EDIT-11 | Error-only (D-1). | decided |
| UN-EDIT-12 | No server drafts in v0.2.0. | resolved |
| UN-EDIT-13 | `Idempotency-Key` on every create. | resolved |
| UN-EDIT-14 | Typed conflict with `details.dependents` and the dry run; the token and the delete reason travel in headers (D-6). | decided |
| UN-SEARCH-01 | Parameters as in §14.3; learning-derived filters absent in v0.2.0. | resolved |
| UN-SEARCH-02 | `Snippet` with UTF-16 `highlights`; `matched_field`, `article`, `section`, `path`, `tags`. | resolved |
| UN-SEARCH-03 | Items at `/q`: `unbalanced_quote`, `exclusions_only`, `too_long`, `required`. | resolved |
| UN-SEARCH-04 | `suggestions` (at most three) on an empty first page. | resolved |
| UN-SEARCH-05 | Trash and purged content never match; restored content matches again. | resolved |
| UN-SEARCH-06 | No total; the UI says "Results". | decided |
| UN-SEARCH-07 | No contract need. | resolved |
| UN-REV-01 | `RevisionSummary` with number, `principal`, `change_class`, `reason`, `restores`, `changed`. | resolved |
| UN-REV-02 | `revision.get` snapshot with source and AST. | resolved |
| UN-REV-03 | `revision.revert` body and entity `If-Match`; stale is `412`. | resolved |
| UN-REV-04 | No effects list in v0.2.0. | decided |
| UN-REV-05 | `change.list` with principal, class, entity type, period; `entity` link. | resolved |
| UN-REV-06 | Trashed entities listed with `state: trashed`; purged ones absent. | resolved |
| UN-REV-07 | `principal_type` filter (D-5). | decided |
| UN-TRASH-01 | `TrashItem` with `revision`, `deleted_by`, `reason`, `parent`, `restorable`, `restore_blocked`. | resolved |
| UN-TRASH-02 | `RestoreResult`; blocked restore is `409` with `parent_trashed` and similar items. | resolved |
| UN-TRASH-03 | `dry_run=true` on `trash.purge` (D-4) answers `PurgeImpact`; the purge answers `PurgeResult`; both disclose withdrawn and retained media, the withdrawal time and the earliest unlink time (`MEDIA_STORAGE.md` §6.3 item 4, D-085). | decided |
| UN-TRASH-04 | `412` and `404` documented; the UI does not retry automatically. | resolved |
| UN-TRASH-05 | `403 principal_not_permitted` and `insufficient_scope` documented on `trash.purge`. | resolved |
| UN-TRASH-06 | Retention policy not exposed in v0.2.0. | deferred |
| UN-MEDIA-01 | No `media.list` in the matrix; the picker offers upload and paste-by-ID. | deferred |
| UN-MEDIA-02 | No used-in counts on media. | deferred |
| UN-MEDIA-03 | Failure presentation is built from `code` and `retryable` (`408`, `409 upload_expired`, `413`, `415`). | resolved |

### 14.6.1 Implementation status (card v0.2-4)

Handlers of `article.list`, `article.get`, `article.create`, `section.list`, `section.get` and `section.create` conform to the merged contract (`apps/server/src/knowledge/`; the operation table and scope check equal `spec/openapi/scope-matrix.json`, verified by a unit test). Authentication, CSRF, principal type and scope are checked before the request body, the query or the target is looked at (§8.6; no existence oracle). `Authorization` headers are an invalid credential until the token milestone issues bearer tokens; the integration tests exercise the agent and device paths with an injected resolver. Tags and folders are implemented by card v0.2-8 (§14.6.3); until the card that owns it exists, `latest_revision` is the article manifest revision. Sources, claims and citations are implemented by card v0.2-5 (§14.6.2). Pagination cursors are opaque, signed (HMAC with a key derived from the instance ID) and bound to the operation, the parameters and the principal.

### 14.6.2 Implementation status (card v0.2-5)

Handlers of `source.list`, `source.get`, `source.create`, `claim.list` and `claim.get` conform to the merged contract (`apps/server/src/knowledge/`; the operation table equals `spec/openapi/scope-matrix.json`, verified by the same unit test, and the integration tests validate every response against the schemas of `v1.yaml`). The order of checks is that of §14.6.1: authentication, CSRF, principal type and scope precede the query, the body and the target. Claims have no write operation (G-1): they are read-only views of the claim directives of live section bodies, and a claim of a trashed section or article is the same `404` as a missing one (D-3).

- **Derived rows.** Every revision write of a section body (the shared writer of `save.ts`; `section.create`, `article.create` with a document, and the edit and move path that `section.update` will use) replaces the claim, citation and citation-source rows of that section in the revision's own transaction, from the stored AST (`provenance-1.md` §1). A claim keeps its `created_at`, and its `updated_at` changes only when its own text or its citations change. The `Claim.revision` token is a digest of the claim representation, so it changes exactly then (claims have no revisions of their own, G-3). `ast_position` is stored as `{pointer, start, end}`.
- **Validation at write time** is the two-layer validation of the Markdown dialect: a citation of an unknown or trashed source is `400 invalid_reference` (`unknown_reference` of the parser), a malformed locator, a quote without passage, a wrong source count and an anchor-less citation are located `invalid_locator`, `citation_passage`, `citation_sources_count` and `citation_missing_anchor` errors, a claim with more than 100 citations (`Claim.citations` has `maxItems` 100; a server default, nothing is truncated) is a `too_many_items` item located by `path` (the text member) and `details.claim_id` and `details.pointer` (the AST pointer of the first citation over the limit), and a claim or citation ID that another section owns is `id_conflict` (also when two writes race for it: the unique key turns the loser into the same `400`, never a `500`). A refused write leaves no row, no pin and no revision.
- **Pins.** Every section revision stores `source_pins`: the source revision in force for each cited source, sorted by source ID, read under a share lock on the source rows so that a concurrent source edit cannot leave a stale pin (`provenance-1.md` §5). `historicalProvenance` (`apps/server/src/knowledge/provenance.ts`) answers, for one stored section revision, its claims and citations from that revision's own body and each source at the pinned revision (`pinned: true`), or at the current revision flagged `pin_unavailable` (the pinned revision was purged) or `not_pinned`. Its REST exposure is `revision.get` (card v0.2-6).
- **Sources.** `source.create` stores the supplied CSL-JSON and derives `title`, `authors`, `year`, `url` and `language`. The server never fetches a URL or a DOI and builds no link preview; every response is JSON data with no HTML. The CSL validation profile is not pinned in `spec/schemas/` yet (`SOURCE_PROVENANCE.md`), so the server applies the small profile documented there. A `private_copy_media_id` is recorded as a `media_reference` of the source revision (owner type `source`) with the media outcomes of `MEDIA_STORAGE.md` §7 (unknown ID `400 invalid_reference`, not published or retired `409 attachment_unavailable`); the designation of non-PDF private copies is card v0.2-7. `tag_ids` are validated and assigned (card v0.2-8, §14.6.3); a source shows its live tags and `source.list` filters by every given tag. `source.get` and `source.list` return `ETag` (the ID of the latest source revision), `304` for a matching `If-None-Match`, and the counts `citation_count` and `claim_count` of the live sections' current bodies. `article.get` fills `included.sources` with the summaries of the cited sources and resolves `noetelia:source/…` links in `included.link_targets` (`live`, `trashed`, `unavailable`).
- **Left to the cards that own them.** `source.delete` (soft delete and trash: card v0.2-9, §14.6.5); `source.update` is card v0.2-6 (§14.6.4). The section writer refuses a body that removes claims with attached citations or live `disputes`/`supports` relationships unless the caller passes the confirmation of a matching dry run (`409 state_conflict`, item `dependents_require_confirmation`, `details.claim_ids` and `details.dependents`; dependents of kind `citation` and `relationship` since card v0.2-8). `Claim.disputed` is true for a `contradicts` citation or a live `disputes` relationship that targets the claim (§14.6.3).

### 14.6.3 Implementation status (card v0.2-8)

Handlers of `folder.list|get|create|update`, `tag.list|get|create|update` and `relationship.list|get|create` conform to the merged contract (`apps/server/src/knowledge/folders.ts`, `tags.ts`, `relationships.ts`, `routes-organization.ts`; migration `0007_organization`). The order of checks is that of §14.6.1; the integration tests of the three resources validate every response against `v1.yaml` and test, per operation, a missing and an invalid credential, principal and scope denial, an invalid CSRF token on session writes and `404` for a missing or trashed target. Nothing under `spec/openapi/` changes.

- **Names** follow `spec/markdown/names-1.md`: NFC display form with collapsed spaces and case kept, an NFKC-lowercase comparison key, `invalid_name` with the reason `empty`, `control_character` or `too_long`. Sibling folders are unique by key under one parent (`409 name_taken`); tag names and aliases share one namespace of keys (`tag_key`, primary key on the key), so a collision is impossible even under concurrency, and `details.with` says whether a tag or an alias owns the name. An alias equal to the tag's own name is `alias_equals_target`. Renaming a tag does not keep the old name as an alias; `aliases` of a merge patch replaces the whole set.
- **Folders** nest up to 32 levels (the breadcrumb `path`); a move below the folder itself or a descendant is `409 would_create_cycle` with `details.cycle`, decided under one advisory lock so concurrent moves cannot close a cycle. `article_count` counts homed live articles, `article_count_with_descendants` every live article homed in or cross-listed in the subtree once. Folders and tags have no revision history: their `ETag` is a digest of the representation (path and counts included), so a new child or article makes an earlier `If-Match` stale (`412`, with `current`). Creating and updating are audit-logged with identifiers only.
- **Tags** are flat; `article_count` counts live articles. `tag_ids` of `article.create` and `source.create` are checked together with the folders (`invalid_reference`, every unusable ID listed, nothing written); the tag filter of `article.list` and `source.list` requires every given tag, and an unknown or trashed tag matches nothing.
- **Relationships** link articles, sections and claims; `disputes` and `supports` link two claims and nothing else does (D-018, D-079). Invalid ends are reported per end: a self-loop `self_relationship`, a wrong end type `invalid_endpoint_type`, a missing, trashed or purged end `invalid_reference`, `strength` exactly for `prerequisite_of`, a duplicate `409 relationship_exists` (the symmetric `related` and `contrasts_with` are one edge in both directions). Essential `prerequisite_of`, `specializes` and `part_of` stay acyclic (D-031): the closing edge is `409 would_create_cycle` with the cycle and, for prerequisites, `suggested_type: related`; checked under an advisory lock. `relationship.get` and `relationship.list` show every end with its title and state (`live`, `trashed`, `unavailable`). The relationship trash, restore and purge operations belong to card v0.2-9.

### 14.6.2 Implementation status (card v0.2-7)

`media.upload` (`POST /api/v1/media`) and `media.read` (`GET /api/v1/media/{media_id}`) conform to §8.5.1 and the scope matrix (`apps/server/src/media/`; the operation table equals `spec/openapi/scope-matrix.json`, verified by the existing unit test). The guard runs first: authentication (`401`), CSRF of a cookie session (`403 csrf_failed`), principal type and scopes (`403`), and only then the declared size (`413`, from `Content-Length`, connection closed), the declared type (`415` with `accepted_media_types`) and the header and query syntax; the body is a raw stream that is counted, hashed and bounded by the idle timeout and the request deadline while it is received. Reads answer the same `404` for an unknown ID, a `pending`, `retiring` or `withdrawn` copy and an unknown rendition, check existence and size of the file on every read and answer `500 media_file_missing` (no path, hash or stored name) with one `media.integrity.failed` audit entry on first detection. `Idempotency-Key` is supported on the upload; its fingerprint is the declared type, the length and the SHA-256 of the received bytes, a failed attempt records nothing, and a concurrent request with the same key answers `409 idempotency_in_progress`. A refused upload leaves at most one `media.upload.rejected` audit entry per principal and reason per hour.

### 14.6.4 Revisioned editing and revert (card v0.2-6)

`article.update`, `section.update`, `source.update`, `revision.list`, `revision.get`, `revision.revert` and `change.list` are live. Implementation notes beyond the contract text:

- **One write path.** Every edit and every revert runs in one transaction on the shared revision writers (`saveArticleChange`, `saveSectionChange`, `saveSourceChange`): the target is locked, its token is compared under the lock (a race has exactly one winner; the loser is `412 stale_revision` with the current token and `ETag`), the derived claim, citation, pin and media rows are rewritten together, and the audit entry is appended. Writes that change nothing create no revision, keep the token and write no audit entry. Request order: authentication, CSRF, principal type and scope, media type, `428` for a missing `If-Match`, request validation (including the `If-Match` and `X-Confirmation-Token` syntax, `400`), `404`, `412`, `409`.
- **Change class.** `change_class` is required for every revisioned member; `refined` and `superseded` need a `reason`; `superseded` also needs the confirmation token of a matching dry run. A tags-only article patch is not revisioned and needs no class. `editorial` writes that change a number or a unit between the old and the new text carry a `numbers_changed` or `units_changed` warning (compared as multisets; deterministic, nothing is classified by the server).
- **Confirmation token.** Stateless and HMAC-signed (no table, no cleanup): it binds operation, target, the `If-Match` revision, the session, the request fingerprint and a digest of the dependents, and expires after 10 minutes. Any other outcome is `409 confirmation_invalid` (`details.reason`: `mismatch`, `expired` or `void`); a missing one is `409 confirmation_required`. A claim removal with dependents additionally needs it (`dependents_require_confirmation`). The dependents are the citations of the removed claims and the live `disputes` and `supports` relationships that name them (kind `relationship`, card v0.2-8); with the confirmation the removal goes to the trash together with those relationships (§14.6.5, "Claim removal").
- **Document save.** `document.section_ids` is required; a heading without an ID creates a section, an ID maps a heading to an existing one, and an existing section missing from the document is `409 section_removal_not_allowed` (never an implicit delete). A claim or citation ID that moves between sections in the same write keeps its ID and creation time; an ID owned by a section outside the write is `id_conflict`. The article token is compared, so a save after a concurrent section edit is a real `412`.
- **Revert.** `revision.revert` is conditional on the entity's current token and writes a new restoring revision (`restores` set); older revisions are never changed. A source revert restores the whole snapshot and a section revert the snapshot's content. An article revert restores the article's own members, the content of every section of the revision's manifest that is still a live section of the article, **and the structure the manifest recorded** (D-052: section order and parents are members of an article revision): each such section goes back to its manifest parent (a parent that is no longer a live section of the article hoists its children to the top level) and to its place in the manifest order. A section added since, a section that moved to another article and a trashed section are never deleted, moved between articles or restored by it; an added section keeps its parent and, as far as the sibling list allows, its index, so a revert with nothing to restore moves nothing. A section whose content or place changes gets a section revision that names the manifest revision it restores (`restores`). A restoration whose texts need a reference that no longer exists is refused with `400 invalid_reference`, one whose structure would nest a section deeper than six levels with `409 domain_rule`, and nothing is written. A revert of content and structure that is already current is `409 domain_rule`. There is no bulk form.
- **Principals.** The four writes are session-only (change-class safeguard, R7); the history reads allow session, device and agent with `knowledge:read`, except `change.list`, which is session and agent.
- **Source CSL.** The `csl` member of `source.update` is a merge patch (RFC 7396) of the stored CSL-JSON: members it does not name are kept, an object member merges into the stored one, `null` deletes a member and an array replaces the stored one. The patch is bounded (a JSON object, 8 levels, 64 KiB) and the merged result is validated as the CSL of a created source under the source row lock, so `{"title": "Corrected"}` never drops authors, year, URL or DOI and `{"title": null}` is `400` with the item at `/csl/title`. An unknown tag is reported together with the other validation items of the request.
- **Tags.** `tag_ids` of `article.update` and `source.update` replace the live tag set of the target (tags: §14.6.3). An unknown or trashed tag is `400 invalid_reference` per ID, reported with the other validation items; a change of the set alone creates no revision and is audit-logged (`tags_added`, `tags_removed`; D-052). Links to trashed tags are kept.

### 14.6.5 Trash, restore and purge (card v0.2-9)

The six soft deletes (`article.delete`, `section.delete`, `source.delete`, `folder.delete`, `tag.delete`, `relationship.delete`), `trash.list`, `trash.restore` and `trash.purge` are live (`apps/server/src/knowledge/trash*.ts`, `routes-trash.ts`; migration `0008_trash`; `DATA_MODEL.md`). Nothing under `spec/` changes. Request order is that of §14.6.1 (authentication, CSRF, principal type and scope, then the header and query syntax, the path ID, the target, the revision). Notes beyond the contract text:

- **One transaction.** Every delete, restore and purge runs in one transaction with its audit entry; a dry run executes the full delete in a transaction that is rolled back, so it validates exactly like the real call (stale `If-Match` is `412`, `folder_not_empty` and the other `409` items are reported by it). No operation has a partial-success response: after any failure the target, its revisions and the visibility of its content are as before and no success audit entry exists.
- **Entry token.** `TrashItem.revision` (the `If-Match` of restore and purge) is a digest of the deletion's generation (new at every deletion of the same entity) and of the set of entities that went to the trash with it. A token of an earlier deletion, of another entry or of a changed member set is `412 stale_revision` with `current`. An entity that is live, restored, purged or unknown is `404` for restore and purge.
- **What goes with an entity.** An article takes its relationships and those of its sections and claims; a section takes its live subsections and the relationships of itself and its claims. They are recorded as members of the entry (`trash_member`) and come back with it (`relationships_restored`), as far as they can: a relationship whose other end is still in the trash stays there until that end is restored, and one that is blocked at restore time (an end in the trash, a live twin, a cycle) is left in the trash and listed on its own with its blocker. A relationship the owner deleted separately is never restored by the restore of an end. A section that goes to the trash or comes back writes the article revision of §2 (`affected_articles`); siblings are renumbered and a restored section returns to its former position (the end if fewer siblings remain).
- **Claim removal.** A write that removes claims with dependents and carries the confirmation of its dry run (§14.3 "Claim removal"; P-2) soft-deletes, in the same transaction, every live `supports` and `disputes` relationship that has a removed claim as an end. Each becomes an entry of its own in the trash (`entity_type: relationship`, deleted by the acting principal, without a reason; a `relationship.trashed` audit entry with `cause: claim_removal`), so none is left dangling or silently kept. Its restore is blocked with `endpoint_trashed` (the claim end has state `unavailable`) until the claim exists again, for instance after `revision.revert` of the section, and then follows the normal restore rules. A dry run changes nothing.
- **Section tree.** Subsections in the trash keep their parent. A move of a section (`section.update`) therefore carries its trashed descendants with it, also into another article, and counts them in the height that must fit under the six-level cap, so a restore finds its parent in the same article and within the cap. `trash.restore` checks both again under the article lock: a section that moved to another article while the restore waited is `409 domain_rule`, and so is a restore that would exceed the cap (reachable only through a structure restore of an article revision, which counts live sections) or the 500-section limit.
- **Dependents.** `dependents_require_confirmation` lists, with `DependentSummary`, the live relationships (grouped by the entity type of the end that goes), the citations of the claims that go and, for a section, the number of subsections (`child_section`). A source is `dependents_require_confirmation` while live section bodies cite it (`kind: citation`); the citations keep the revision they pinned. The token binds the dependents shown, so a relationship or citation that appears after the dry run makes it `confirmation_invalid` (`void`). A folder is refused while anything is homed in it, cross-listed under it or filed below it, in the trash or not (`folder_not_empty` with `child_folders`, `articles`, `cross_listed_articles` and the trashed counts), because a trashed entity is restored into its folder and a purge of the folder must never drop the cross-listing of a live article.
- **Reason.** `X-Delete-Reason` is percent-decoded and recorded with the entry (`TrashItem.reason`); the delete's own audit entry only says whether one was given (`has_reason`). The purge copies it into its audit entry (below), because the entry that held it goes with the purge (D-076).
- **Restore blockers** are computed live and listed in `restore_blocked` and in the `409 state_conflict` items: `parent_trashed` (section: article or parent section; folder: parent folder), `folder_trashed` (article: home folder), `endpoint_trashed`, `name_taken` (folder, with `details.with`), `relationship_exists`; a relationship that would close a cycle is `would_create_cycle`. A tag's name stays reserved while it is in the trash, so a tag restore is never blocked by its name.
- **Purge.** Interactive owner session with the `admin` scope; an agent or device is `403 principal_not_permitted` even if it holds every scope. One transaction removes the entity, its revisions, the sections and claims below it, every relationship with an end in what goes, its trash entry and members and the idempotency records that name it; leaves an ID-only `content_tombstone` row per removed entity (article, section, claim, source, folder, tag, relationship; no content, principal or reason); withdraws the media that no retained revision (of live or trashed content) references (`counts.media_withdrawn`, `withdrawn_at` = purge time; `counts.media_retained` for the others); and appends the audit entry `trash.purged` with scalar metadata only: the counts (`revisions`, `relationships`, `sections`, `claims`, `withdrawn_count`, `retained_count`) and, as D-076 requires, the `reason` the owner gave when deleting (their own text of at most 500 characters, `null` if none); never a title, body or other content. The audit is append-only, so the reason cannot be redacted afterwards. No file is read or unlinked; the bytes wait for the owner-triggered collection of card v0.2-13. `citation_source.source_id` has no foreign key since this card: the citations of live sections keep a purged source's ID and the read model reports it as absent. Earlier audit entries are not rewritten; an entry is `purged` when a tombstone for its entity exists.
- **Tests.** Integration tests validate every response against `v1.yaml` and test, per new operation, a missing and an invalid credential, principal and scope denial, an invalid CSRF token on session writes and `404` for a missing or non-visible target (`trash-guard.integration.test.ts`); the purge tests cover stale targets, denial to agents and devices, the metadata-only audit entry and the rollback after an injected database failure (rows, revisions, media state and visibility unchanged, no success audit record). `search.query` (card v0.2-10, §14.6.6) filters on exactly this visibility: its tests cover trashed content, the restore and the purge.

### 14.6.6 Full-text search (card v0.2-10)

`search.query` (`GET /api/v1/search`) is live (`apps/server/src/knowledge/search*.ts`, `routes-search.ts`; migration `0009_search`; `KNOWLEDGE_MANAGEMENT.md` §7; `DATA_MODEL.md` §2). Nothing under `spec/` changes. Request order is that of §14.6.1: authentication, principal type and scope (`knowledge:read`; session, device and agent), then the query string (every problem at once), then the search. The operation has no target, so there is no `404`; an unknown or trashed folder or tag in a filter matches nothing (an empty page, as the contract says). Notes beyond the contract text:

- **One service, no second copy.** The search service is `search.ts`; the route only translates the query string and the headers (CON-009). Visibility is decided at query time from the rows themselves: a row with `trashed_at` set, a section of a trashed article, a claim of a trashed section or article, and a trashed tag never match; a purged row no longer exists, so its search vector is gone with it. A restore needs no search work: the row is live again and matches again. The typo suggestions use the same visibility, so a trashed or purged title is never suggested.
- **Index.** `article`, `section`, `claim`, `source` and `tag` carry a stored, weighted `search_vector` with a GIN index, maintained by database triggers, so every write path (document save, section edit, revert, restore, tag rename and alias, source edit, language change) is covered without the handlers remembering it. Each text is indexed twice: with the configuration of its content language (`german` or `english`: the article language, overridden per section; the language of a claim is that of its section; a source follows its BCP 47 tag; tags are indexed in both) and unstemmed (`simple`). The text is extracted from the stored AST in SQL: text nodes, image alternative text and audio and video titles; **code is indexed unstemmed only and the source of a formula never**. Weights: title A; TL;DR, section summary and claim B; body C; description, authors, notes, container title and publisher D. A field is indexed up to 100,000 characters; a write never fails because of the index (an indexing error falls back to the title).
- **Query.** `q` is web-search syntax: words are AND-ed, `"a phrase"`, `OR`, and `-term` or `-"a phrase"` for exclusions. It is run in German, English and unstemmed form, so `Haus` finds `Häuser` and `running` finds `runs`. An exclusion holds in every form (`-katze` also removes a text that only says `Katzen`); it is a separate query, not a negation inside the OR of the forms. A query of only exclusions is `exclusions_only`, an odd number of quotation marks `unbalanced_quote`, an empty one `required`, more than 500 code points `too_long` and control characters or ill-formed Unicode `invalid_format` (items at `/q`). Stop words (`the`, `der`) are ignored by the stemmed forms and kept by the unstemmed one. `match=title_prefix` takes `q` as typed (operators are plain text; only the bounds above apply) and matches the beginning of an article, section, source or tag title (a tag by its name or an alias; NFKC, case-insensitive, `%` and `_` literal); claims have no title and are not matched; the hits are ordered by the length of the title, shortest first.
- **Filters.** `folder_id` (with `descendants`, default true, and `home_only`) and `tag_id` (all of them must be carried; AND) describe an article: its sections and claims **inherit** them, and cross-listings count unless `home_only` is set. A source has tags but no folder and a tag has neither: with `folder_id`, sources and tags are not returned; with `tag_id`, sources are filtered by their own tags and tags are not returned. `language` applies to the effective content language (section override or article language, a source's BCP 47 primary tag when it is `de` or `en`); a tag has no language and is not returned under it. `entity_type` restricts the branches searched. Learning-derived filters (and with them the R4 conditional scope) are added by a compatible change when the learning milestone ships.
- **Ranking and pages.** Hits are ordered by `ts_rank` with length normalization 1 (title > TL;DR, summary and claim > body > metadata; a short field outranks a long one), then by ID; the cursor holds the rank and ID of the last hit and is bound to the query, every filter and the principal (`cursor_parameter_mismatch`, `invalid_cursor`). Paging is keyset-based; a hit whose rank changed between two requests may be skipped or repeated (§7). There is no total.
- **Hit and snippet.** `matched_field` is the first of the entity's fields (article: `title`, `tldr`, `summary`; section: `title`, `summary`, `body`; claim: `claim`; source: `title`, `source` for authors, notes and container; tag: `title`, `alias`) that satisfies the whole query, otherwise the first that contains one of its terms. The `snippet` is a `ts_headline` fragment of that field (about 35 words, at most 600 UTF-16 units and 50 ranges, the window moved to the first range; a match beyond the first 50,000 characters of a field is not highlighted); the ranges are `[start, end)` in UTF-16 units of `snippet.text`, which is plain text. A section or claim hit names its `article` (and a claim its `section`); an article, source or tag hit has neither; `path` is the breadcrumb of the article's home folder (empty for a source or tag); `tags` are the live tags of the article or source. A claim's `title` is its text, clipped to 300 characters.
- **Suggestions.** A first page without hits carries up to three live article titles and tag names that are similar to the words of the query (`pg_trgm`, default threshold 0.3); a later page or a page with hits has none.
- **Performance.** Measured on a synthetic corpus of 1,812 articles, 61,388 sections and 66,975 claims (more sections than the D-066 design volume, fewer articles; the shared test VM, PostgreSQL 18, warm cache, application and database on separate machines): 3 ms to 194 ms per request for a page of 50 hits, the slowest being a word that occurs in many sections (`Haus`, in German and unstemmed form). This is a development measurement on generated text, not the load test of v0.8.0 (D-066), which uses realistic texts at the full design volume.
- **Tests.** `search.integration.test.ts` runs the real server on PostgreSQL 18 and validates every response against `v1.yaml`: German and English matching, the syntax and every syntax error, each filter, ranking and keyset paging, the writes that must change the index, the exclusion of trashed content with its sections and claims, its reappearance after a restore, the absence of every trace after a purge (hits, suggestions, rows), and per card v0.2-14 a missing and an invalid credential, scope and principal denial and the order of the guard before the query string (`search-query.test.ts` covers the query splitter and the snippet ranges). The operation has no write, so there is no CSRF case, and no target, so there is no `404` case.

### 14.6 Gates and amendments

The contract PR is merged only when **all** of these hold, each recorded on the PR and the Kanban card: the UX owner (`ux-designer`) has signed off that the contract answers every row of §14.5 for the screens of card v0.2-3; the independent `reviewer` profile has approved the exact head; the repository owner has approved the `spec/**` paths as code owner (D-061); the exact head has green CI; and no row of §14.4 or §14.5 has status `open`. Handler PRs of the cards v0.2-4 … v0.2-10 test the merged contract on their final head: for every new endpoint, missing and invalid authentication, operation-specific scope and principal denial, an invalid CSRF token on session writes and `404` for missing or invisible resources. A change of the contract that the UI can observe is made by a separate PR that the reviewer approves independently and the UX owner signs off; a handler PR never changes `spec/openapi/`.

> **[Approved, D-072]** Device refresh-token families: absolute lifetime 365 days (configurable 30–730) plus 180-day idle expiry; client notice 14 days before expiry; expiry never discards queued offline events.
