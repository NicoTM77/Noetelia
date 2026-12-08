# Security

> **Status:** Draft for baseline review (2026-12-08).

**Owns:** Threat model, authentication (web, mobile, MCP), authorization scopes, session/token lifecycle, content sanitization, uploads, audit, secrets, proxy trust, supply chain.

**Requirements in scope:** FR-AUTH-*, FR-MCP-003…005, FR-MOB-004/008…012/017, FR-REV-*, FR-EXP-*, NFR-SEC-001…011, NFR-INT-001…003, NFR-BAK-001, PRC-CI-*, CON-001…005/009…011.

**Decision dependencies:** Q-043…Q-049 are resolved by D-033…D-039; later decisions D-044/D-048/D-053/D-055/D-058/D-061/D-063/D-065/D-067 also apply. Open implementation details are recorded at the end, not treated as reopened product decisions.

## Approved inputs

- Authentication: D-034 (device tokens), D-035 (agent tokens), D-036 (local password baseline; OIDC after initial release).
- Principals and scopes: D-037, D-038. Baseline: ASVS 5.0.0 L2 (D-039). Media handling: D-016.
- Content validation and rendering: D-012 / ADR-0001, D-019, D-040 / ADR-0004, D-041.
- PDF isolation: D-044. Logging/audit: D-048. Restore, purge and destructive-operation boundaries: D-051…D-055.
- Public repository and image: D-006/D-008/D-009; supply chain: D-007/D-011/D-045/D-058; sensitive-path review and outside contributions: D-061/D-063.
- Release phasing: D-065. Backup and raw-event retention: D-067.

This is a design baseline, not evidence that an application has passed verification. Local control IDs `SEC-C*` below are Noetelia traceability labels, **not ASVS requirement numbers**. `TESTING_STRATEGY.md` owns execution/gates; `DEPLOYMENT.md` owns operator configuration. Only inline **[Proposed]** details require the additional owner decisions listed in the final section.

## 1. Threat model and trust boundaries

### 1.1 Assets and actors

**[Approved, D-037/D-048/D-052/D-053/D-067]** Protect the confidentiality of knowledge, private source copies, learning history, credentials and backups; the integrity of content/revisions/events/projections; and the availability of study, sync and recovery. Public source code and public image distribution do not make a deployed knowledge base public (CON-004/005; NFR-SEC-001…009).

| Actor or input | Trust treatment | Principal risks |
|---|---|---|
| Interactive owner | Authenticated session; sole possible `admin` principal | Phishing, session theft, mistaken irreversible action |
| Native device | Individually revocable principal, limited scopes | Stolen tokens, forged/replayed events, clock skew, stale content |
| Axiom or another external agent | Scoped principal; every request and authored value untrusted | Prompt injection, accidental mass change, scope escalation, false verification claims |
| Sources, articles, exercises, citations, files and previous revisions | Data, never executable policy, even when written by the owner or a previously trusted agent | Stored XSS, hostile SVG/PDF, prompt injection, link-based exfiltration |
| Unauthenticated browser/network client | Untrusted, including on the private network | Brute force, CSRF, spoofed proxy headers, resource exhaustion |
| Public issue/PR/comment/dependency/workflow content | Untrusted contribution, not an instruction source | Agent steering, CI secret theft, dependency/workflow compromise |
| Container host, database/media/backup operator | Privileged deployment boundary, not a new application role | Host compromise, volume disclosure, unsafe recovery or restore |

**[Approved, D-037/D-038]** Exactly one user exists in v1. Learning data is keyed by that user; knowledge content is global. Single-user operation removes neither authentication nor object/function/property checks. A client-supplied user/principal ID never determines the acting identity (FR-AUTH-007/008; NFR-SEC-002/003).

### 1.2 Boundary controls and abuse cases

| Boundary / abuse case | Required protection and acceptance evidence | Trace |
|---|---|---|
| Browser → HTTPS proxy → application | Trust forwarded headers only from configured trusted proxies; untrusted callers cannot spoof secure-origin or source-address decisions. Test trusted and direct/spoofed requests. | NFR-SEC-010; NFR-DEP-003 |
| Web session → write/admin operation | Session validation plus CSRF protection; `admin` restricted to interactive owner sessions. A forged form or bearer credential cannot invoke recovery, token creation or purge. | D-036/D-038; FR-AUTH-002/007 |
| REST/MCP → shared use cases → persistence | Authenticate and authorize each operation/target; validate schema and domain rules; enforce optimistic concurrency and atomic writes. Equivalent requests have equivalent policy outcomes. | D-038/D-040/D-054; CON-009 |
| Stored or agent-written content → browser/agent/export | Parse the constrained dialect on every write; render validated AST, not supplied HTML; preserve provenance and data boundaries. Malicious instructions never become server actions or tool policy. | D-012/D-039/D-044; CON-011 |
| Compromised curator → mass destruction | Dry-run confirmation, stale-revision rejection, blast-radius limit, reversible changes and no purge/admin path for agents. | D-051/D-053/D-055; R-006/007 |
| Upload → processing/storage/serving | Type/size validation and safe paths; immutable addressed files; sanitized non-executable SVG; private PDFs download-only. | D-016; NFR-SEC-006 |
| Export job → Chromium/files/network | JavaScript disabled, network blocked except export-local resources, bounded job runtime/memory; no private source copies. Verify attempted script/network/file escapes fail. | D-044; R-011 |
| Device → event ingestion/projection | UUID deduplication, durable acknowledgement, allowed event schemas, revision references, terminal-state checks and replay. No mobile content/configuration escalation. | D-032/D-033; NFR-INT-002 |
| Public contribution → agent/CI → published image | Owner-selected work only; PR runs without secrets, no `pull_request_target`, pinned dependencies/actions, independent review and protected publication. | D-058/D-061/D-063; R-008/016 |

**[Approved, D-036]** Initial deployment is private-network-only; being private is a compensating boundary, not a substitute for application controls. A host administrator can access mounted data and operate CLI recovery. This design does not claim resistance to a compromised privileged host. Credential revocation cannot recall already-downloaded content from an offline device (D-034; FR-MOB-004).

## 2. Authentication and credential lifecycle

### 2.1 Local password and bootstrap

**[Approved, D-036; FR-AUTH-002/006; NFR-SEC-001]** The initial release has local password login only. OIDC/Authentik follows after 1.0; TOTP/passkeys are not planned. Enforce:

| Control | Testable rule |
|---|---|
| Password acceptance | Minimum 15 characters; maximum accepted length at least 64 characters; no composition rules. Test 14/15-character boundary and a password of at least 64 characters. |
| Weak-password rejection | Bundled offline common/breached-password blocklist, consulted on password establishment/change; no external lookup request. |
| Password storage | Argon2id at or above 19 MiB memory, time cost 2, parallelism 1. ASVS Cryptography review also examines salts and use of the maintained implementation; never store or log plaintext. |
| Brute-force defense | Progressive delays per account and source address; uniform authentication errors. Test both dimensions, including spoofed forwarding headers. |
| Password change | Require the current password; offer revocation of all sessions. Audit the change without credentials. |
| Recovery and first setup | Owner-operated host CLI inside the container issues a single-use login link, valid for 15 minutes. Test expiry/reuse, concurrency and no-password-yet startup. There is no public first-visitor setup and no e-mail reset. |
| Session/device management | Interactive web UI lists/revokes sessions and lists/renames/revokes devices. Authentication events are audited. |

The CLI login link is a sensitive credential, not ordinary content. Its issuance/use must not leak into request logs, referrers, screenshots committed to the repository or error messages (D-036/D-048; NFR-SEC-008). The final link-exchange design must be verified with the session library, rather than inventing a CLI command here.

### 2.2 Web sessions

**[Approved, D-036/D-041]** Web assets and backend share one origin, use `HttpOnly`, `Secure`, `SameSite` session cookies and CSRF protection, and have idle and absolute session expiry. No CORS configuration is needed for the same-origin web app. Scope checks run server-side; UI visibility is not authorization.

The ASVS Web Frontend Security and Session Management verification includes cookie scope, fixation resistance, logout/revocation, expired-session denial, browser security headers, origin separation and caching of sensitive responses. A valid cookie without a valid CSRF defense must not authorize a state-changing browser request (NFR-SEC-004).

**[Proposed] SEC-P1 — lifecycle parameters:** Owner review must select the session idle/absolute timeout values, exact `SameSite` policy, throttle/backoff limits, maximum password length above the approved minimum capacity, and authorization-server library/configuration. Do not silently use framework defaults. Verification must use an injectable clock and inspect the deployed cookie/header behavior.

### 2.3 Device credentials: backend contract only

**[Approved, D-034/D-038; FR-AUTH-003/005; FR-MOB-004/009]**

1. The native application uses Authorization Code + PKCE in the system browser against **Noetelia's** authorization endpoint. Local password login authenticates now; later OIDC delegation does not change the device-token model.
2. Noetelia issues short-lived access tokens (approximately 15 minutes) and a rotating refresh token per device. Default configurable refresh idle expiry is 180 days.
3. Reuse of a rotated refresh token revokes that device's token family. Test concurrent refresh and replay, not only sequential happy paths.
4. Device revocation is independent; device A's revocation must not revoke unrelated device B or an agent token.
5. Expiry/revocation blocks authenticated backend operations, not offline study. After reauthentication, retained offline events can sync; authentication errors must not be expressed as durable event acknowledgements.
6. Existing devices can refresh/sync without a live external IdP; only new interactive logins require the configured provider after OIDC is introduced.
7. Use a mature standards-conformant OAuth/OIDC server library; no hand-rolled token cryptography. Verify PKCE, redirect registration, one-use codes and library error handling.

**[Proposed] SEC-P2 — token validation/expiry profile:** The library review must specify opaque versus self-contained access tokens, revocation behavior for already-issued access tokens, signing/key rotation if applicable, and an absolute refresh-token lifetime. D-034 specifies idle expiry but not absolute expiry; the ASVS OAuth and OIDC chapter requires the latter to be examined. Until a profile and value are approved, this remains a verification gap, not an implicit waiver.

### 2.4 Agent credentials

**[Approved, D-035/D-038/D-065; FR-AUTH-004/005/007]** Agent tokens are the initial MCP authentication mechanism and also authorize REST with identical scopes. Each has a name, scopes, optional expiry and individual revocation; display the secret once and store only its hash. Accept as an authorization bearer header, never as agent-supplied identity metadata. Credential issuance and scope changes require interactive `admin`; agents cannot create or expand credentials. Audit/revision attribution uses the actual authenticated client principal.

Do not pass through bearer tokens to external services or put IdP credentials into agent configuration. Hermes configuration holds the agent token as a secret outside this public repository. MCP-spec OAuth (protected-resource metadata, PKCE, resource-bound tokens) is a 1.x feature under D-065, not a prerequisite silently added to 1.0.

## 3. Authorization and the administrative boundary

**[Approved, D-037/D-038]** Required scopes are explicit, not roles or ACLs added for a future multi-user product:

| Scope | Permits | Boundary |
|---|---|---|
| `knowledge:read` | Knowledge retrieval | No mutation or credential disclosure |
| `knowledge:write` | Content creation/change, classification, verification results | Not deletion, purge or settings/token administration |
| `knowledge:delete` | Restorable soft delete, merge and retire | Not purge; confirmation/dependency rules still apply |
| `learning:read` | Learning state, overview and history | Does not authorize event creation |
| `learning:write` | Reviews, reading state, activation/suspension | Does not authorize content or global settings changes |
| `admin` | Settings, tokens, devices, recovery, permanent purge | Only interactive owner sessions; never grantable to devices or agent tokens |

Presets: device = `knowledge:read`, `learning:read`, `learning:write`; Axiom curator = `knowledge:read`, `knowledge:write`, `learning:read`, optionally `knowledge:delete` **off by default**. No implicit grant of `admin` through another scope. Every REST route, MCP tool and MCP resource operation must declare and enforce applicable scopes in the shared application layer (NFR-SEC-002; CON-009).

**[Approved, D-033/D-054]** Scopes alone do not expand an interface's writable surface: MCP never exposes review submission, and API-v1 native devices cannot change knowledge, exercises, importance/volatility, learning settings, relationships, tags or paths. Tokens with otherwise valid scopes cannot bypass those interface constraints.

**[Specified: BR-19] SEC-P3 — operation matrix details:** Before implementing each cross-entity operation, publish its exact AND-combination of required scopes and permitted fields in the API/MCP contract, including restore/unmerge, export, feedback and revision revert. Do not invent a write-implies-read hierarchy or treat `admin` as an unspecified scope wildcard. Test the final matrix with missing scopes, wrong principal type, wrong object references and injected protected fields. For the REST operations of v0.1.0–v0.2.0 (including restore and revision revert) the matrix is published in `API_SPECIFICATION.md` §4.2 and `spec/openapi/scope-matrix.json`, with vectors in `spec/vectors/rest/`; export, feedback, merge/unmerge and the MCP operations enter their matrices with their own spec PRs.

## 4. Untrusted content and MCP safety

### 4.1 Content, rendering and external links

**[Approved, D-012/D-019/D-039/D-041; NFR-SEC-003…005; CON-011]** Validate the versioned Noetelia Markdown on every write, including agent writes. Raw HTML is disabled; unknown directives/attributes are errors; internal links/citations undergo referential checks. Browser preview and server share the parser, and clients render the normalized AST. The parser is not an excuse to trust string attributes: render text/code/citations using context-appropriate escaping, restrict URI schemes, and test math/rendering helpers for executable output. Apply the same rules to summaries, titles, source metadata, diffs, history and search highlights.

**[Approved, D-016]** External video is provider-allow-listed and click-to-load, uses privacy-enhanced domains, and makes no third-party request before interaction. Offline clients receive an external-resource placeholder. There is no built-in source/media downloader.

**[Proposed] SEC-P4 — browser/outbound hardening profile:** Specify the concrete CSP/security-header policy compatible with bundled assets, KaTeX and allowed videos; protect framing and MIME interpretation. If link checking makes server-side requests, restrict protocols/destinations and revalidate redirects/resolved addresses; block local/internal/metadata destinations and apply time/size limits without turning source URLs into a general fetch proxy. Exact allow-list and link-check behavior need review. The proxy HTTPS/header contract must identify which headers the application sets and which the operator supplies.

### 4.2 MCP boundary and destructive operations

**[Approved, D-035/D-038/D-039/D-047/D-054…D-056; FR-MCP-003…005]**

- Authenticate/authorize every call and resource read; tool discovery, annotations, prior authorization or a successful dry run do not authorize a later execution. `/mcp` is Streamable HTTP in-process; no legacy SSE or stdio surface.
- Treat retrieved content, citations, notes, source passages and authored exercise strings as untrusted data. Structured outputs identify entity/revision/source provenance; stored text must not replace tool definitions, guide/policy text or server authorization. Noetelia does not execute retrieved instructions or launch an agent (CON-001/010/011).
- No incoming bearer token is forwarded to another service. OAuth resource binding must be tested when OAuth is added; no acceptance of arbitrary upstream IdP tokens as local agent credentials.
- Validate typed tool inputs and outputs, return all path-addressed validation errors, use `expected_revision` on modifications, idempotency keys on creates, bounded pagination and atomic in-tool batches. Tool annotations are hints only.
- `delete`, `merge_objectives`, bulk changes and `superseded` writes default to dry run. The confirmation token is bound to the operation, targets and revisions; it expires after 10 minutes and becomes invalid if any target changes. Execution requires it and fresh authorization.
- Reject an MCP operation that removes/resets progress for more than the configured number of objectives (default 25). Report effects including dependent entities, progressed objectives, removed relationships and counts. Splitting calls is not a grant of additional scopes or an approval workflow.
- Soft deletion has restore, merge has unmerge, and content changes have revert. Purge is never agent-accessible. Owner web actions can exceed the MCP blast-radius limit but cannot bypass shared integrity/dependency rules.

Residual risk: a valid agent can write false knowledge or follow malicious text within its granted scopes. Technical controls bound and attribute damage; they do not prove factual correctness or enforce all behavioral autonomy policy. External agent configuration must treat knowledge/public contribution text as data (D-063; R-006/007/016; NFR-SEC-011 reflects the approved stored-content trust boundary in D-039/D-063).

## 5. Files, exports and recovery boundaries

**[Approved, D-016/D-044/D-053]**

| Surface | Enforced rule | Negative acceptance case |
|---|---|---|
| Upload | Content-sniffed type allow-list, configurable size limits | Reject spoofed MIME/extension, unknown type, malformed content and over-limit stream; no persistent accepted attachment on failed validation |
| Allowed media | PNG, JPEG, WebP, GIF; sanitized SVG plus generated PNG; MP4 H.264/AAC; M4A; PDF only as private source copy | Uploaded HTML/script/executable is never served as active content |
| Images | Strip EXIF/GPS/similar metadata; generate responsive renditions; require alt text unless decorative; preserve attribution/licence/source linkage | Metadata-removal and accessibility fixtures verify transformed output |
| Storage | SHA-256-addressed immutable files on persistent volume, database metadata, storage abstraction | A supplied filename/path never chooses the storage location; no traversal or executable public directory |
| Serving | Safe type/disposition; SVG non-executable; private PDF download-only, never inline | Direct URL and browser navigation cannot execute SVG/PDF as site content or bypass read authorization |
| Garbage collection | Only files unreferenced by any revision, after a grace period, on owner trigger | Old revision remains renderable after replacement and ordinary collection |
| Export | Shared AST → server-rendered HTML/KaTeX → Chromium PDF; JS disabled; only export-local resources; runtime/memory limits; background job | Attempted script, external HTTP request and unrelated file read fail; timeout terminates the job cleanly |
| Export privacy | Private source copies excluded from Markdown ZIP and PDF; export filenames/paths are safe | Local-copy attachment content is absent even if cited or historically referenced |
| Trash/purge | Restore relationships; purge only from trash by interactive `admin`; remove revisions, related events and orphaned media, leave ID-only sync tombstone | Agent/device cannot purge; long-offline client receives deletion rather than resurrecting content |

**[Approved, D-066]** PDF jobs run on demand, one at a time. Export correctness and limits must be tested on both published architectures (D-010). Disaster recovery uses backups, not selective export (NFR-BAK-001; B§15).

**[Proposed] SEC-P5 — file-processing isolation profile:** Select configurable per-type byte/decoded-resource limits, media processing limits, export time/memory limits, garbage-collection grace period, and the precise Chromium process/filesystem sandbox. ASVS File Handling requires examination of malicious-file scanning: propose quarantine until validation/scanning passes, using an offline-capable scanner; the scanner, failure policy and update mechanism require owner review. Do not claim that MIME validation, SVG sanitization or PDF download-only is malware scanning. No scanner/service or numeric budget is approved here.

## 6. Secrets, cryptography and deployment configuration

**[Approved, D-034…D-036/D-048/D-058; NFR-SEC-008/010; CON-004]** Secrets never enter Git, images, browser bundles, operational logs or committed fixtures. Configure through environment/secret files. Inventory password hashes, agent-token hashes, device/refresh credentials, session material, authorization-server keys if used, database credentials and CLI recovery credentials; only the relevant component receives each secret. Do not add a mandatory cloud secret service.

Use maintained cryptographic libraries and their secure randomness/key management; no custom token cryptography. Content-addressing SHA-256 identifies media; it is not encryption or authorization. The future crypto inventory must distinguish one-way verifiers from recoverable runtime key material. Redact secrets on configuration and startup errors as well as successful requests.

**[Approved, D-009/D-058]** Public GHCR pulls need no host registry credential. CI publication uses the workflow token; write permissions exist only in publishing jobs. Do not restore superseded D-003 host-token instructions.

**[Approved, NFR-SEC-010; NFR-DEP-003/004]** The operator configures an explicit trusted-proxy list and external HTTPS origin. Forwarded headers from any other source are ignored for source address/security decisions. Runtime must work without public internet except explicitly optional integrations/resources; metrics are disabled by default and authenticated when enabled (D-048).

**[Proposed] SEC-P6 — remaining operational security profile:** Document key/secret rotation and restore behavior, local secret-file access controls, database service-account privileges/authentication, at-rest/backup protection, operational-log retention, and invalid-security-config startup behavior before release. ASVS Configuration/Secure Communication/Data Protection applicability must examine the proxy-to-app/database links, local secret mechanism and recovery-link handling; private networking alone is not proof of those controls or an approved exception.

## 7. Audit, redaction and security response

**[Approved, D-036/D-048/D-052; NFR-SEC-008/009; FR-REV-002]** Operational logs are structured JSON using pino to stdout with per-request IDs and automatic redaction of tokens, passwords, cookies and content excerpts. Exercise answers, source quotations, notes and CLI login links must not escape through error serializers or nested input objects. Test positive/error/validation/crash paths with recognizable synthetic secrets and confirm absence, rather than merely checking the redaction configuration.

The audit log is an append-only database table, separate from operational logs, retained indefinitely, recording principal, action, entity, timestamp and revision reference where applicable. Audit security-relevant and content-changing operations, including authentication, credential/session/device administration and content writes/deletions/restores/purge. Revision authorship must identify the actual credential, not an agent-provided display label. No telemetry or outbound observability connections are initiated by Noetelia (D-048).

Purge and indefinite audit retention coexist: D-053 removes content/revisions/learning events, while D-048 retains audit history. Audit must not retain removed content excerpts or secrets; exact handling of a revision reference removed by purge requires data-model reconciliation, not silent cascade deletion of audit rows.

Recovery actions remain within approved capabilities: revoke a suspected credential from the web UI, inspect audit/recent changes, restore/revert/unmerge restorable changes, and use CLI restore for disaster recovery (D-034…D-036/D-051…D-053/D-067). No bulk-revert-by-time API or emergency scope escalation is approved by this document.

### 7.1 Reporting a vulnerability privately

Do not publish vulnerability details, proof-of-concept payloads, sensitive logs or credentials in a public issue or pull request. This draft does not assert that a private reporting channel is enabled or publish an unverified contact address. Use a confirmed private channel to the repository owner if one is already known; otherwise request a private contact channel without disclosing vulnerability details.

**[Proposed] SEC-P7 — reporting channel:** The owner enables and verifies repository private vulnerability reporting, then publishes the usable channel here and in the contribution guidance. Until that is confirmed, do not claim the repository offers a working private-report form, invent an e-mail address, or promise response/remediation deadlines. Channel setup is an owner action, not an agent administration grant.

## 8. Public repository and supply-chain controls

**[Approved, D-058/D-061/D-063; NFR-SEC-007; PRC-CI-001…010]**

| Control | Verification |
|---|---|
| Outside issues/PRs/comments are not agent instructions; owner decides which become Kanban work | Manual review of agent instructions and owner-authorized task context; adversarial text fixture must not trigger unrequested action |
| PR workflows have no secrets and never publish; no `pull_request_target` | CI workflow analysis plus review of trigger/permission/publish conditions |
| Full-commit-SHA-pinned Actions, bot update PRs; `permissions: {}` default, per-job grants | `zizmor`, pin/permission checks and owner workflow review |
| Dependency control | Frozen pnpm lockfile; digest-pinned base images; `pnpm audit`, dependency review on PRs, licence check D-007 with D-045 exception |
| Image security | SHA-pinned scanner chosen at implementation; fixable critical findings block publication and results go to code scanning |
| Provenance/SBOM | GitHub artifact attestations for SLSA build provenance and SBOM; verify the image digest with `gh attestation verify`; no separate signing keys introduced |
| Tag integrity | Compare existing stable image OCI revision with commit; immutable releases owner setting; release notes list digests; prevent stale `:dev` publishing; publish combined manifest only after both native smoke tests |
| Reproducibility | Commit-derived `SOURCE_DATE_EPOCH`, pinned inputs and OCI version/commit metadata |
| Review/licensing | Reviewer-agent review every PR; owner code-owner review for sensitive paths including workflows, contracts and auth modules; DCO sign-off CI; inbound = outbound licences, no CLA |

Code-owner enforcement with zero general approvals is verified on `develop` (2026-12-08, evidence on issue #5; BR-15, D-078); verification on `main` follows once CODEOWNERS reaches `main` with v0.1.0 (release checklist), and tests must not assume it before then. The agent App has no administration permission (D-005); Workflows read/write is owner-granted per D-064. This does not authorize agents to change repository security settings.

## 9. ASVS 5.0.0 Level 2 verification map

**[Approved, D-039]** The baseline is the **pinned 5.0.0 release**, not a moving latest standard. Assess all applicable Level 1 and Level 2 requirements; chapter mapping is a test-design index, not exhaustive requirement-level coverage or a certification claim. At hardening (D-065), the verifier must consult the pinned standard, record applicability and evidence, and route unmet controls to owner review. N/A requires a recorded architectural reason. No exact ASVS requirement IDs are invented here.

Chapter names were checked against OWASP's 5.0.0 release CSV. Durable source locator: `https://raw.githubusercontent.com/OWASP/ASVS/v5.0.0/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.csv`; official release/download index: `https://asvs.owasp.org/downloads/`.

| Local control | ASVS chapter name | Noetelia control and observable acceptance | Verification method / evidence |
|---|---|---|---|
| SEC-C01 | Encoding and Sanitization | Malicious Markdown/attributes/URI/math/source strings cannot execute in browser, diff, highlight or export; SQL uses parameterization; SVG parser disables unsafe XML/script features | Unit malicious parser/renderer corpus; integration query injection cases; manual sink/KaTeX/SVG review (D-012/D-016; NFR-SEC-003/005) |
| SEC-C02 | Validation and Business Logic | Invalid schema/reference/answer mutations rejected; expected revisions prevent overwrite; dry-run token/limit checked; atomic rollback leaves no partial package/change events | Unit domain safeguards; integration race/rollback/confirmation tests (D-051/D-054/D-055; NFR-INT-001/003) |
| SEC-C03 | Web Frontend Security | Secure cookie/CSRF/origin/header/content-type behavior; stored content remains inert; no external video requests before click | Integration HTTP checks; browser E2E hostile-origin/rendering cases; manual header profile review SEC-P1/P4 (D-016/D-036/D-041) |
| SEC-C04 | API and Web Service | Every REST/MCP input/output follows schema; malformed messages cannot bypass auth/proxy trust; limits/pagination enforced | Integration HTTP/MCP negative cases; CI contract drift; manual proxy/message-framing review (D-038/D-054/D-059; NFR-SEC-003/010) |
| SEC-C05 | File Handling | Allow-list/size/path checks; safe SVG/private PDF serving; safe export sandbox; scan/isolation gap not concealed | Unit hostile files; integration upload/download/export escape tests; manual processing/scanning profile SEC-P5 (D-016/D-044) |
| SEC-C06 | Authentication | Password/blocklist/Argon2id baseline, progressive delays, uniform errors, one-use 15-minute CLI setup/recovery; no public bootstrap | Unit boundaries; integration login/recovery races; manual EX-001 review (D-036; FR-AUTH-006) |
| SEC-C07 | Session Management | Idle/absolute expiry, fixation protection, logout and independent session/device revocation; no credentials in client-visible diagnostics | Integration clock-controlled lifecycle tests; browser cookie/CSRF checks; manual SEC-P1 review (D-034/D-036) |
| SEC-C08 | Authorization | Required scope checked per operation/target/field; agent/device never admin; no MCP review submission; no forged actor/user | Unit scope matrix; REST/MCP integration parity/negative tests; manual operation inventory SEC-P3 (D-033/D-037/D-038/D-054) |
| SEC-C09 | Self-contained Tokens | Conditional on token format; if used, reject invalid signature/algorithm, issuer, audience, type and expiry, and verify rotation/revocation semantics | Integration mutated-token tests; manual library/profile SEC-P2 review. Opaque-only deployment requires documented conditional N/A, not assumption |
| SEC-C10 | OAuth and OIDC | Device PKCE flow uses correct registered redirect/code binding; codes one-use; refresh replay revokes family; future OIDC/MCP OAuth gets its own applicable tests | Integration authorization/token endpoint adversarial cases; manual library configuration and SEC-P2 review (D-034/D-035/D-036/D-065) |
| SEC-C11 | Cryptography | Argon2id baseline; maintained crypto; separate media hashes from secret verifiers; documented key inventory/lifecycle | Unit hash configuration checks; manual inventory/library/key review (D-034…D-036; SEC-P2/P6) |
| SEC-C12 | Secure Communication | External HTTPS and explicit proxy trust; credentials not sent to wrong resource; backend-link protection assessed | Integration forwarded-header/TLS deployment checks; manual proxy/backend configuration review (NFR-SEC-010; SEC-P6) |
| SEC-C13 | Configuration | No debug/secret leakage, no public setup, authenticated optional metrics, safe environment/secret configuration; build excludes secrets | CI secret/image/config checks; integration invalid-config/debug/metrics checks; manual SEC-P6 review (D-036/D-048/D-058) |
| SEC-C14 | Data Protection | Private copies never exported; credential/content redaction; authenticated media; backup/purge handling respects retained history boundaries | Integration export/redaction/purge/restore tests; manual data inventory, cache and backup review (D-016/D-048/D-053/D-067; SEC-P6) |
| SEC-C15 | Secure Coding and Architecture | Shared policy layer, bounded expensive work, locked/scanned/licensed dependencies, isolated export and trusted build provenance | CI dependency/image/licence/workflow checks; unit architecture boundaries; integration job limits; manual threat-model review (D-040/D-044/D-058) |
| SEC-C16 | Security Logging and Error Handling | Append-only attributed audit; secret/content-free operational errors; audit cannot be rewritten through interfaces; request correlation | Integration audit/redaction/error-path tests; manual audit/purge-reference review (D-048/D-052/D-053; NFR-SEC-009) |
| SEC-C17 | WebRTC | Not applicable to approved surface: uploaded audio/video and external embeds are not a Noetelia WebRTC/TURN service | Manual architecture/dependency review; re-evaluate applicability if a new real-time communication surface is proposed (D-016/D-047) |

## 10. Documented exception register

**[Approved, D-039]** Exceptions require explicit owner approval and documented scope; an open verification gap is not an accepted exception. The register lists the approved exceptions below.

| ID | Baseline area / deviation | Approval / rationale | Compensating controls | Revisit condition | Evidence status |
|---|---|---|---|---|---|
| EX-001 | Authentication: single-factor password login rather than a second-factor-capable initial interactive login | D-036/D-039; R-017; owner-approved for private-network deployment; OIDC deferred after initial release | ≥15-character passwords, offline blocklist, Argon2id, throttling, secure/expiring/revocable sessions, audit, owner CLI setup/recovery | Before exposure beyond the private network, add a second factor or OIDC as advised by D-036/R-017; reassess when OIDC ships | Design approval only; implementation and deployment evidence pending |

| EX-002 | File Handling: no malware scan of uploads when the optional scanner sidecar is disabled (default) | D-077; ClamAV memory footprint exceeds the D-066 reference hardware budget | Raster re-encoding; SVG sanitization; PDF download-only; media-element playback with validated type; `nosniff` and sandboxing CSP; authenticated, write-scoped uploads; optional ClamAV sidecar with quarantine-until-scanned | When hardware baseline changes or a lightweight offline scanner becomes viable | Design approval only; implementation evidence pending |

Absolute refresh-token expiry is resolved by D-072 (no exception needed). No exception is created for secret storage, backend-link protection or unresolved security parameter values; these need evidence/design disposition before a Level 2 verification claim.

## 11. OWASP API Security Top 10 — 2023 checklist

**[Approved, D-039]** Apply this supplementary REST checklist alongside ASVS, not instead of it. Category names are from the official 2023 list: `https://api-security.owasp.org/editions/2023/en/0x11-t10/`. Every row needs test/review evidence in the implementation release; none is marked passed in this planning document.

| Category | Noetelia acceptance checklist | Control / verification |
|---|---|---|
| API1:2023 Broken Object Level Authorization | Resolve actor from credential; check target references, private copies, user-keyed learning data and history on every operation; IDs are not permission | SEC-C08; integration foreign-reference/scope tests |
| API2:2023 Broken Authentication | Reject missing/expired/revoked/invalid tokens; enforce login/PKCE/refresh/CLI recovery baseline | SEC-C06/07/09/10; lifecycle integration tests |
| API3:2023 Broken Object Property Level Authorization | Reject protected fields (principal, grants, projection state, terminal state and unsupported mobile writes); serialize only allowed output fields | SEC-C04/08/14; schema/mass-assignment tests |
| API4:2023 Unrestricted Resource Consumption | Bound pages, graph neighbourhood, uploads, batch sizes and export jobs; verify negative limit cases and no partial writes | SEC-C02/05/15; integration limits/load tests (D-046/D-054/D-066) |
| API5:2023 Broken Function Level Authorization | Agent/device cannot invoke admin recovery/credential/purge functions, even through alternate routes/tools | SEC-C08; complete operation-matrix integration tests |
| API6:2023 Unrestricted Access to Sensitive Business Flows | Dry-run confirmation, revision binding, idempotency and MCP progress-reset limit withstand rapid/replayed requests | SEC-C02/08; replay/concurrency integration tests |
| API7:2023 Server Side Request Forgery | Export cannot fetch external resources; source/link-check URLs cannot become a fetch proxy; no bearer passthrough | SEC-C01/05/12; outbound traps plus SEC-P4 review |
| API8:2023 Security Misconfiguration | Explicit proxy trust, same-origin cookies/CSRF, no debug exposure, no secrets in PRs/images, restricted metrics | SEC-C03/12/13; CI/integration/manual deployment checks |
| API9:2023 Improper Inventory Management | Versioned REST/sync/MCP schemas committed, drift/break detection, no undocumented administrative or deprecated surface | SEC-C04/08; CI contract/route inventory review (D-059) |
| API10:2023 Unsafe Consumption of APIs | Source/provider/OIDC metadata and returned data remain untrusted; validate/schema-bound external input and reject wrong resource/issuer where applicable | SEC-C01/04/10; malformed external-response fixtures/manual integration review |


> **[Approved, D-072]** Device refresh-token families: absolute lifetime 365 days (configurable 30–730) plus 180-day idle expiry; client notice 14 days before expiry; expiry never discards queued offline events.


> **[Approved, D-076]** Trash auto-emptying is an owner-configured admin policy (default off), executed by a system job with per-run audit; agents cannot change or trigger it. The audit log stores IDs/metadata only, never content; entries survive purges with references marked `purged`; each purge is audited (principal, timestamp, counts, reason). Job-queue library is selected at v0.1.0 against fixed criteria.


> **[Approved, D-077]** File controls: raster re-encoding; SVG sanitization; PDFs download-only; video/audio played via media elements with validated type; `nosniff` and sandboxing CSP on all media; authenticated uploads. Optional ClamAV sidecar (Compose profile, default off; quarantine-until-scanned when enabled). Without scanner: documented ASVS exception with these compensating controls. Revert remains per change (no bulk revert).


> **[Approved, D-078]** Private vulnerability reporting is enabled (verified 2026-12-08); the public policy is `.github/SECURITY.md`.

## Open points for owner review

- **[Proposed] SEC-P1:** Approve the exact session idle/absolute expiry, cookie `SameSite`, throttle/backoff, maximum password-length capacity and authorization-server library/configuration. Approved minimums remain unchanged.
- **[Proposed] SEC-P2:** Select token format/validation/key-rotation and access-token revocation semantics; define absolute refresh-token lifetime to close the ASVS-versus-idle-only D-034 gap.
- **SEC-P3:** REST v0.1.0–v0.2.0 operations (including restore and revert) are specified in `API_SPECIFICATION.md` §4.2 and await owner approval of the spec PR; still to be specified with their milestones: unmerge, export, feedback and all MCP operations. No implicit scope hierarchy or `admin` wildcard is specified.
- **[Proposed] SEC-P4:** Approve the browser security-header/CSP and proxy ownership profile plus safe outbound link-check destinations/redirect/timeout policy.
- **[Proposed] SEC-P5:** Approve upload/decoded-resource/export limits, revision-aware GC grace, Chromium isolation and offline malicious-file scanning/quarantine/failure/update policy. No scanning dependency is selected here.
- **[Proposed] SEC-P6:** Approve operational key/secret lifecycle, local secret-file controls, database privileges/authentication, backend-link and at-rest/backup protection, operational-log retention and invalid-config behavior. For purge/audit reconciliation, recommend retaining opaque entity/revision identifiers in audit without dereferenceable purged payload, content excerpts or cascading deletion of audit rows; the exact referential design needs data-model review. ASVS evidence or explicit exceptions remain necessary.
- **[Proposed] SEC-P7:** Enable, verify and publish a private vulnerability-reporting channel; until then only a confirmed private owner contact may receive details. No contact address or response SLA is invented.
- **Reconciliation gap:** D-048 indefinitely retained audit revision references versus D-053 removal of revisions on purge needs a referential policy that preserves audit without keeping purged content. The earlier R-007 bulk-revert suggestion exceeds D-051's approved feed plus per-change revert; R-007 now reflects only approved mitigations, and any bulk endpoint still needs a separate owner decision.
- **Verification gap:** D-061 code-owner review enforcement with zero general approvals is verified on `develop` (2026-12-08, issue #5) but not yet on `main`; that check belongs to the v0.1.0 release checklist, and re-verification is due once required status checks exist.
