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

This is a design baseline, not evidence that an application has passed verification. Local control IDs `SEC-C*` below are Noetelia traceability labels, **not ASVS requirement numbers**. `TESTING_STRATEGY.md` owns execution/gates; `DEPLOYMENT.md` owns operator configuration. Only inline **[Proposed]** details require the additional owner decisions listed in the final section; §4.3 (SEC-P4, BR-20) was adopted by D-084 and its two formerly proposed parts are approved there with conditions (§4.3.3, §4.3.6).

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

The CLI login link is a sensitive credential, not ordinary content. Its issuance/use must not leak into request logs, referrers, screenshots committed to the repository or error messages (D-036/D-048; NFR-SEC-008). **Implemented (v0.1.0, D-082).** `docker compose exec app noetelia auth setup` creates the owner account (no password yet) and prints a link of the form `<PUBLIC_ORIGIN>/auth/link#token=…`; `noetelia auth recover` prints a new link for an owner who has a password. The token is 256 random bits, stored only as a SHA-256 digest, valid for 15 minutes and usable once; a newer link supersedes older ones, and issuing a link revokes nothing. Opening it means `POST /api/v1/auth/link/redeem` with the token and the new password (`auth.link.redeem`, unauthenticated, throttled, uniform 401 for an unknown, used, expired or superseded token): the password policy applies, every earlier session is revoked, and the response starts the first session. A login or password change that verified the old password before a recovery or password change committed cannot outlive it: it re-reads the password hash under a row lock when it commits and is refused (and audited as `credentials_changed`) if the hash changed. The token is in the fragment, which browsers send neither to the server nor in `Referer`. The page that reads the fragment and posts it is delivered by this card (**[Approved, D-083]**): the server serves `/auth/link` (set the owner password; it reads `#token=…`, removes it from the address bar and the history entry before doing anything else, keeps it only in memory, asks for the password twice and posts it to `auth.link.redeem`) and `/login` (sign in through `auth.login`; shows the signed-in owner and a sign-out button when a session exists, through `auth.session.get` and `auth.logout` with the CSRF token). A reload of the link page therefore needs a new link (`noetelia auth setup|recover` again). The pages are static files plus one same-origin script and one style sheet (no framework, no dependency, no inline code), submit only through the REST API and store nothing in the browser. Their header profile is the narrowly scoped SEC-P4 disposition in §4.1. `scripts/compose-smoke.sh` and the tests listed in §9.1 exercise the endpoints and the pages directly.

### 2.2 Web sessions

**[Approved, D-036/D-041]** Web assets and backend share one origin, use `HttpOnly`, `Secure`, `SameSite` session cookies and CSRF protection, and have idle and absolute session expiry. No CORS configuration is needed for the same-origin web app. Scope checks run server-side; UI visibility is not authorization.

The ASVS Web Frontend Security and Session Management verification includes cookie scope, fixation resistance, logout/revocation, expired-session denial, browser security headers, origin separation and caching of sensitive responses. A valid cookie without a valid CSRF defense must not authorize a state-changing browser request (NFR-SEC-004).

**[Approved, D-082] SEC-P1 — lifecycle parameters.** Defaults of the typed configuration (`apps/server/src/config.ts`; each can be overridden by the environment variable shown, within the stated bounds, and an invalid value stops start-up):

| Parameter | Value | Setting (bounds) |
|---|---|---|
| Session idle timeout | 24 h without use | `SESSION_IDLE_TIMEOUT_SECONDS` (60 s – 400 d, not above the absolute timeout) |
| Session absolute timeout | 30 days from login, not extended by use | `SESSION_ABSOLUTE_TIMEOUT_SECONDS` (60 s – 400 d) |
| Session token | 256 random bits, stored as SHA-256 digest; a new value at every login; revocable individually | fixed |
| Cookie | `__Host-noetelia_session; Path=/; Secure; HttpOnly; SameSite=Lax`, no `Domain`; `Max-Age` equals the absolute timeout | fixed |
| CSRF | Per-session synchronizer token in the session response, `X-CSRF-Token` on unsafe methods, plus `Origin` (or `Sec-Fetch-Site: same-origin`) equal to `PUBLIC_ORIGIN`; missing indicator fails closed; 403 `csrf_failed`; bearer requests exempt | fixed |
| Account throttle | 3 free consecutive failures, then lockout min(2^(n−3) s, 900 s); reset on success or after 1 h without failure | `LOGIN_ACCOUNT_FREE_FAILURES` (1–10), `LOGIN_MAX_DELAY_SECONDS` (60–86400), `LOGIN_FAILURE_WINDOW_SECONDS` (≥ max delay) |
| Source throttle | 10 free failures per address, then the same progression and cap | `LOGIN_SOURCE_FREE_FAILURES` (1–50) |
| Password length | 15 – 256 Unicode code points, no composition rules, no normalization | fixed |
| Argon2id | 19 MiB, t = 2, p = 1, 16-byte random salt, 32-byte tag, PHC string; rehash on login when the target changes (Node `node:crypto`, OpenSSL; RFC 9106 vector tested) | fixed |
| Login link | 15 minutes, single use, 256-bit token stored as digest | fixed |
| Trusted proxy | `TRUSTED_PROXIES` (IPs/CIDRs; default none, forwarded headers ignored); `PUBLIC_ORIGIN` required (`https`, `http` for localhost only) | environment |

Throttling is charged before the credential is verified, in a transaction under a per-key advisory lock, so parallel guesses cannot overtake the counter; a locked key answers 429 with `Retry-After` for correct and wrong credentials alike and a refused attempt does not extend the lock. The throttle key is the digest of the normalized account name and of the resolved client address (IPv4-mapped IPv6 counts as IPv4). Verification uses an injectable clock and inspects the deployed cookie/header behaviour (§9.1).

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

**[Approved, D-083] SEC-P4 — sign-in pages only.** The four URLs of the v0.1.0 sign-in pages (`/login`, `/auth/link`, `/auth/assets/auth.js`, `/auth/assets/auth.css`; §2.1) are answered with exactly: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` and (as on every response) `X-Content-Type-Options: nosniff`. The application sets these headers itself (`apps/server/src/auth/pages.ts`); they are not delegated to the proxy. Everything below remains proposed for all other responses.

**[Approved, D-084] SEC-P4 — application UI and outbound requests:** the policy for every other browser-facing response (CSP, headers, proxy ownership), safe rendering of the AST, the outbound-request boundaries, the CodeMirror style mechanism, the theme bootstrap and the supported browser matrix are specified in §4.3 and were adopted by the owner in D-084 (the matrix with the refinements recorded in §4.3.6; the server-side link-check profile of §4.3.3 only as the minimum policy of a future, owner-opted-in feature). A CSP reporting endpoint and Trusted Types are not specified.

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

### 4.3 Browser security profile of the application UI (SEC-P4)

**[Approved, D-084]** Card v0.2-1 (issue #32) completes SEC-P4 for the application UI delivered from v0.2.0: safe rendering of the canonical AST, the Content-Security-Policy and the other response headers, the outbound-request boundaries, the style mechanism of the CodeMirror editor and the theme bootstrap. The owner adopted it in D-084; the specification PR remains subject to review, exact-head CI and the owner's GitHub code-owner approval (D-079). The four sign-in page URLs keep their narrower profile (§4.1, D-083) unchanged. The browser matrix (§4.3.6) and the link-check minimum policy (§4.3.3) are approved with the conditions stated there. The executable form of this profile and the evidence behind it are `packages/browser-security` (`src/headers.ts`; `e2e/`, run with `pnpm --filter @noetelia/browser-security run test:browsers`); the measured results are in [`research/2026-12-11-browser-csp-evidence.md`](research/2026-12-11-browser-csp-evidence.md). Nothing here relies on `'unsafe-inline'`, `'unsafe-eval'`, `'unsafe-hashes'` or a `data:` source anywhere in the document policy.

#### 4.3.1 Rendering the canonical AST safely (NFR-SEC-005, SEC-C01/03)

The parser is shared by browser and server (D-040); the renderer in `apps/web` consumes the normalized AST, never Markdown source or an HTML string (`spec/markdown/noetelia-markdown-1.md` §8). The following rules apply to every text that reaches the DOM, including titles, summaries, source metadata, citation passages and notes, diffs, history and search highlights (§4.1):

1. **Text is text.** Every string of the AST is inserted with `createTextNode`/`textContent` (React: as a child or prop value). The web application never uses a markup sink or a markup-parsing API: `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`/`writeln`, `dangerouslySetInnerHTML`, the `srcdoc` property or `srcDoc` prop, `DOMParser`, `Range.createContextualFragment`, `setHTMLUnsafe`/`Document.parseHTMLUnsafe` or `katex.renderToString`; never sets `style`, `srcdoc` or `on*` attributes by name (`setAttribute`, `setAttributeNS`); and never evaluates strings (`eval`, `Function(…)`/`new Function`, string, template-literal or concatenated timers). `eslint-web-sinks.js` (used by `eslint.config.js` for `apps/web/**`) reports these in the dotted, bracketed (`el['innerHTML']`), template-literal-named and `window.`/`globalThis`-qualified spellings; `scripts/eslint-web-sinks.test.js` proves one reported case per spelling and that the safe forms are not reported. Lint is a syntactic gate: it cannot follow aliases or dynamically built names (`const w = window; w[name]`), which the enforced CSP refuses at run time (§4.3.2) and code review covers, so a new spelling found in review extends the rule and its test.
2. **Fixed vocabulary.** Element and attribute *names* are fixed by the renderer. Attribute *values* that come from the AST belong to exactly one of two classes; anything else is dropped, not escaped:
   - **Plain-text attributes**, which the browser never interprets as URL, markup, style or code: `alt`, `title` and `aria-label`. They are set with `setAttribute` and are the only attributes that carry free AST text.
   - **Checked values**: a URL accepted by item 3, a lower-case UUID (media and internal-link ids), or a member of an enumeration re-checked at render time (callout kind, table alignment, code language `[a-z0-9_+-]{1,32}`, list start integer, citation `kind` and `stance`, internal-link `kind`). The enumerations are those of `@noetelia/content`; a stored AST may not have passed through the parser, so the renderer repeats the check.

   An attribute that can carry a URL, event-handler code, style or markup (`href`, `src`, `srcset`, `style`, `srcdoc`, `on*`, `formaction`, `ping`, `data`) receives only a checked value, never free text. AST values never reach a style: presentation uses classes and `data-*` values with the one static style sheet, and the application writes no inline `style` *attribute* (it is refused, §4.3.2). Styles that code sets through the CSSOM (React `style` props, React Aria positioning, KaTeX, CodeMirror) are allowed, because `style-src` does not restrict the CSSOM; the values written come from code and tokens, not from AST text.
3. **Links.** The renderer re-parses each destination with `URL` and makes an anchor only for `http:`, `https:` and `mailto:` (the parser already refuses other schemes; a stored AST may not be trusted to have passed through it). A refused destination keeps its label and loses the link; this holds for internal links too (invalid id or unknown `kind`: the label, including its formatted children, is shown without an anchor). External anchors carry `rel="noopener noreferrer"`, `referrerpolicy="no-referrer"` and `target="_blank"`; `internal_link` goes through the application router after a UUID and `kind` check.
4. **Math.** `tex` is rendered with `katex.render` (DOM construction), `trust: false`, `strict: 'error'`, `maxExpand: 1000`, `maxSize: 50`, `throwOnError: true`; a formula that throws is shown as its source in a `<code>` element. `renderToString` is forbidden because its markup carries `style` attributes, which the policy refuses (measured in all three engines: `style-src-attr` violations and unstyled struts for `x^2 + \frac{a}{b}`, 16 violations in Chromium). With `trust: false`, `\href`, `\url` and `\includegraphics` stay inert text and `\htmlStyle`, `\htmlClass`, `\htmlId`, `\htmlData`, `\input` and a macro bomb are rejected. KaTeX's own colour and layout styles are set through the CSSOM (`element.style.x = …`), which `style-src` does not restrict. KaTeX style sheet and fonts are bundled and served from the same origin.
5. **Media.** `media_id` is checked as a UUID before it becomes `/…/media/{id}` (the media route of the REST contract); an invalid id renders "unavailable". Images use the mandatory alternative text or an empty `alt` for decorative images; audio and video use `preload="none"`. No media element ever points to another origin.
6. **External video** (D-016). `video` with `url` renders a button (the facade). Until it is activated there is no request, DNS lookup or connection to the provider. Activation creates one `<iframe>` with `sandbox="allow-scripts allow-same-origin allow-presentation"`, `referrerpolicy="no-referrer"` and `allow="fullscreen"` for an origin on the server-supplied provider allow-list only; any other URL, including an unparsable one, renders a disabled button. The same list drives layer-2 validation (`video_provider_not_allowed`) and the CSP `frame-src` (§4.3.2), so the three can never disagree.
7. **Failure.** An unknown node type is an error of that block (the reference renderer throws from an exhaustive `switch`; the application catches it per block and shows a "cannot display" notice), never a silent fallback to markup.
8. **Search highlights and diffs** are returned and rendered as plain text with match ranges or segments, never as markup. The REST contract of card v0.2-14 must say so for every operation that returns highlights.

#### 4.3.2 Content-Security-Policy and other headers

The application sets these headers itself (the code is `packages/browser-security/src/headers.ts`, tested by `headers.test` and, against real browsers, by every spec in `e2e/`); they are not delegated to the proxy.

**Application document** (the HTML shell, answered for `/` and every client-side route; D-083 pages excepted):

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'nonce-<per-response>';
  img-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; frame-src <video origins | 'none'>;
  object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Permissions-Policy: accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=()
X-Content-Type-Options: nosniff
Cache-Control: no-store
```

| Directive / header | Reason |
|---|---|
| `default-src 'none'` | Every fetch type is opted in explicitly; a new resource type is refused until someone decides. |
| `script-src 'self'` | All code is a same-origin built file, including the theme bootstrap (§4.3.5). No nonce, hash, `unsafe-inline` or `unsafe-eval`. A nonce is **never** added to `script-src`. |
| `style-src 'self' 'nonce-…'` | Static style sheet plus the one `<style>` element that CodeMirror appends (§4.3.4). The nonce is 128 random bits per response (`crypto.getRandomValues`), appears only in the header, in the `nonce` attributes and in `<meta property="csp-nonce">`, and is never logged. Style *attributes* are refused (`style-src-attr` falls back to this directive); the CSSOM is not restricted. |
| `img-src 'self'`, `font-src 'self'`, `media-src 'self'` | Media come from the application's media route; no `data:` and no `blob:`. The build keeps small assets as files (`build.assetsInlineLimit: 0`) because Vite would otherwise inline them as `data:` URLs. A card that needs `blob:` (for example an upload preview) must propose the addition with its own evidence. |
| `connect-src 'self'` | REST and MCP-adjacent calls only; blocks `fetch`, XHR, `sendBeacon`, WebSocket and EventSource to any other origin. |
| `frame-src` | The origins of the configured video providers (D-016), each a bare `https` origin; `'none'` by default. Listing an origin in a CSP does not cause a request. Validation refuses wildcards, paths, schemes other than `https` (loopback `http` only when the caller opts in, for tests and development; never in production), the application's own origin (`PUBLIC_ORIGIN`: the frame's sandbox carries `allow-scripts allow-same-origin`, which would let a same-origin frame remove its own sandbox) and anything that could inject another directive. |
| `object-src 'none'`, `base-uri 'none'`, `form-action 'none'` | No plug-ins; no `<base>` rewriting; the SPA never submits a form natively. |
| `frame-ancestors 'none'` | The UI cannot be framed (V3.4.6). |
| `Referrer-Policy: no-referrer` | Same as D-083; external links additionally carry `rel="noopener noreferrer"`. |
| `Cross-Origin-Opener-Policy: same-origin` | Isolates the browsing context group. WebKit prints an informational console note that the document is not cross-origin isolated because `Cross-Origin-Embedder-Policy` is absent; COEP is deliberately not set because it would break the provider iframes. |
| `Cross-Origin-Resource-Policy: same-origin` | Other origins cannot embed the application's responses. |
| `Permissions-Policy` | Disables powerful features the application never uses. A feature name that produced a console warning in any of the three engines was left out (`bluetooth`: unrecognised in Chromium). |
| `Cache-Control: no-store` | The document carries a per-response nonce. Hashed build assets under `/assets/` are `public, max-age=31536000, immutable`; the unhashed `/theme-init.js` is `no-cache`. |

Not specified, on purpose: `upgrade-insecure-requests` (`PUBLIC_ORIGIN` already requires `https` outside localhost, so no mixed content exists); `report-to`/`report-uri` (no report endpoint exists; the tests use the `securitypolicyviolation` event; a reporting endpoint is a possible later addition, **[Proposed]**); Trusted Types and `require-trusted-types-for` (not evaluated by this card); `Cross-Origin-Embedder-Policy` (see above).

**Other response classes**

| Response | Headers |
|---|---|
| REST/JSON and problem responses | `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `X-Content-Type-Options: nosniff`. `Cache-Control` stays with `API_SPECIFICATION.md` §2. |
| Media files (D-077) | `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin` and the sandboxing policy `Content-Security-Policy: default-src 'none'; sandbox`; all other file controls remain SEC-P5. |
| Sign-in pages (`/login`, `/auth/link`, their script and style sheet) | Exactly the D-083 profile of §4.1. |

**Ownership.** The application sets every header above. The TLS-terminating proxy owns `Strict-Transport-Security` (V3.4.1; recommended `max-age=31536000; includeSubDomains`, without `preload` unless the operator knowingly opts in) and TLS itself. The proxy MAY add headers, MUST NOT remove or rewrite the application's security headers, MUST NOT inject scripts, styles or frames, and MUST NOT cache `no-store` documents; a second `Content-Security-Policy` added by the operator can only tighten the policy because browsers enforce every policy they receive. `DEPLOYMENT.md` §5 carries the operator-facing statement.

#### 4.3.3 Outbound-request boundaries

**Browser.** With §4.3.2 the page can contact only its own origin, plus a provider origin after an explicit click. Measured with 18 vectors against an unlisted origin (`e2e/csp-render.spec.ts`: `fetch`, XHR, `sendBeacon`, WebSocket, EventSource, `<img>`, `<script>`, `<link rel=stylesheet>`, `<link rel=prefetch>`, `<iframe>`, `<object>`, `<embed>`, `<video>`, `<audio>`, `<a ping>`, `<form>` post, `<base>`, dynamic `import()`): on a page without a policy 17 (Chromium), 15 (Firefox) and 16 (WebKit) of them delivered a request to that origin (the rest send nothing by themselves or are not sent by that engine headless); on the application document none delivered one, and the violation reports covered `connect-src`, `img-src`, `script-src`, `style-src`, `frame-src`, `object-src`, `media-src`, `form-action` and `base-uri`. There is no analytics, font, script or style CDN and the build must not introduce one. What CSP cannot stop is top-level navigation (a link the user clicks, or script-initiated `location` changes): safe rendering (§4.3.1) is the primary control, the policy the second.

**Server.** This profile assumes that no v0.2.0 card makes a server-side request for a URL derived from content: no endpoint accepts a URL to fetch, exports cannot fetch external resources (§5), and source URLs are only stored and displayed. A card that needs such a request must first extend this section. If a later card adds server-side link checking (maintenance queue, FR-MAINT-*; `KNOWLEDGE_MAINTENANCE.md`), that card must implement at least the following profile, with its own tests. **[Approved, D-084]** only as the *minimum policy* of such a future feature: v0.2 never fetches a URL derived from content; before any server-side fetching exists the owner must opt in to the feature, a separate security review must be completed and an owner-approved spec PR must extend this section (the profile below does not authorise any fetching by itself), and the feature stays off unless the owner enables it:

1. Only a background job over *stored* source URLs, never a request-time fetch and never an endpoint that takes a URL; result stored is a status class and a time, never a body or headers; nothing is returned to a client that was fetched from the target.
2. `http` and `https` only, ports 80 and 443 only, no credentials in the URL, no cookies, no `Authorization`, no `Referer`, a fixed `User-Agent`.
3. Resolve the host once, reject the request if **any** resolved address is loopback, unspecified, private (RFC 1918, `fc00::/7`), link-local (`169.254.0.0/16` including the metadata address, `fe80::/10`), carrier-grade NAT (`100.64.0.0/10`), multicast, reserved or documentation space, or an IPv4-mapped/compatible IPv6 form of any of them, then connect to the validated address (pinned, so a second lookup cannot rebind it) with the original `Host` and SNI.
4. Redirects are followed manually, at most 5, and every hop repeats rules 2 and 3.
5. Connect timeout 5 s, total 10 s, response read capped at 64 KiB and then discarded, at most 4 concurrent requests and one per host at a time; `HEAD` first, `GET` only as the fallback.
6. Test cases that must exist before the feature is accepted: each blocked address class in decimal, hex, octal, IPv6 and mapped forms; a hostname resolving to both a public and a private address; DNS rebinding between check and connect; redirect to a private address, to a non-HTTP scheme and to a different port; redirect loop; slow-loris and oversized body; credentials in the URL.

#### 4.3.4 CodeMirror 6 style mechanism under the enforced CSP

`@codemirror/view` mounts its base theme, our theme, the highlight style, the search panel and the autocomplete tooltip through `style-mod`. For a **document** root `style-mod` creates one `<style>` element and rewrites its text whenever a module is added (for example when the theme facet is reconfigured); for a **shadow** root it adopts one constructable style sheet instead. Under `style-src 'self'` the `<style>` element is refused: measured in all three engines, the editor then has no CodeMirror styling at all (the scroller is `display: block` instead of `flex`) and `style-src-elem` violations are reported (`e2e/csp-controls.spec.ts`, negative control). No other editor feature needs a style attribute: CodeMirror sets inline styles through `element.style.cssText` and property assignment, which are CSSOM operations and are not restricted.

| Candidate | Result | Decision |
|---|---|---|
| **A. Nonce**: editor in the light DOM, `style-src 'self' 'nonce-N'`, `EditorView.cspNonce.of(N)` | Passes the full interaction test in Chromium, Firefox and WebKit; exactly one nonced `<style>` element; zero violations; the `nonce` attribute is hidden from the DOM and `<meta property="csp-nonce">`'s `.nonce` property still returns it, which is how the editor receives it, in all three | **Chosen** |
| **B. Shadow DOM**: editor in an open shadow root, `style-src 'self'` | Passes the same test in all three engines with no nonce and no `<style>` element (adopted style sheet) | **Verified alternative.** Not chosen: the document, the nonce-free shell and its caching are attractive, but global CSS (Tailwind utilities, tokens as classes) and React Aria portals do not cross the shadow boundary, and selection/IME/assistive-technology behaviour in shadow roots is the least-exercised path |
| `'unsafe-inline'` in `style-src` | Not tested, not allowed | Rejected: the card forbids assuming it; it would also allow injected `<style>` and style attributes |
| Hash of the `<style>` text | Not tested | Rejected: the text depends on the loaded extensions and changes on every reconfiguration, so no stable hash exists |

Requirements that follow from the choice:

- The document is generated per response: `no-store`, a fresh nonce, and **every** occurrence of the placeholder replaced (Vite: `html: { cspNonce: '__CSP_NONCE__' }` puts the placeholder on the tags it emits and writes `<meta property="csp-nonce">`; the server does `replaceAll`). The editor reads `document.querySelector('meta[property="csp-nonce"]').nonce` and passes it to `EditorView.cspNonce`; Vite's preload helper reads the same tag for lazily loaded chunks (the editor is a lazy chunk, D-078, and loads under the policy).
- Colours come from CSS custom properties in the one static style sheet (`:root[data-theme=…]`, §4.3.5), and the CodeMirror theme and `HighlightStyle` refer to them with `var(--…)`. A theme change then swaps variable values and injects nothing. The editor's only theme-dependent code is the `EditorView.darkTheme` facet (CodeMirror's `&light`/`&dark` base rules), reconfigured through a `Compartment`; measured: it works under the nonce (and in the shadow root) and flips the gutter border and the other `&dark` rules.
- A `<style>` without the nonce is refused even though the page has a nonce (`csp-controls.spec.ts` › enforcement): injected styles do not apply.
- An autocomplete popup, the completion info panel and the search panel are positioned and styled in all three engines; selected-option, search-match and panel colours are computed from the tokens (`csp-editor.spec.ts` asserts the computed values, WCAG contrast of the editor text and gutter, and that no violation, page error, console error or console warning occurred).
- Other libraries: a static scan of the production code of `react-aria-components` 1.23.0, `@tanstack/react-router`, `@tanstack/react-query` and `react-dom` found no runtime `<style>` creation. Findings for the UI card to keep in mind: `react-aria-components` `TokenField` adopts a constructable style sheet (CSSOM, allowed; not used by the planned screens); TanStack Router's SSR `<Scripts>`/`ScriptOnce`/head assets use `dangerouslySetInnerHTML` and must not be used (no SSR, D-041). This is a source scan, not a runtime test; card v0.2-11 reruns the editor test with the real UI (§4.3.7).

#### 4.3.5 Theme bootstrap

Preference values are Light, Dark and System (card v0.2-11). Specification:

1. **System is the absence of `data-theme`.** The static style sheet defines the dark tokens in `@media (prefers-color-scheme: dark) { :root:not([data-theme]) { … } }` and `color-scheme: light dark`, so System follows operating-system changes live with no script, and with scripting disabled (measured with JavaScript off).
2. **Light and Dark** are `data-theme="light|dark"` on `<html>`, stored by the application under the key `noetelia.theme` in `localStorage`, and applied **before the first paint** by a classic, blocking, same-origin script in `<head>` before the style sheet: `<script src="/theme-init.js"></script>`. It reads the key in a `try`/`catch` and sets one attribute through the DOM. It has no inline code, so `script-src` needs no nonce or hash. It is served `Cache-Control: no-cache` (revalidated, tiny); the hashed application bundle is not involved, so a slow or failing bundle cannot cause a flash.
3. **Unavailable storage** (blocked, private mode, quota): the script and the application catch the error, System applies, the choice made on the page lasts for that page view only, and there is no page error (measured with `Storage` methods that throw).
4. **Only System reacts to the operating system**: an explicit Light or Dark ignores later `prefers-color-scheme` changes; the application listens to the media query only to reconfigure widgets that need an explicit flag (the editor).
5. **Rejected:** an inline bootstrap (needs a per-response script nonce or a build-time hash in `script-src`; refused without one in all three engines, `csp-controls.spec.ts`) and applying the stored preference from the application bundle (flashes: control test `theme.spec.ts` shows the attribute arriving after the first paint when the module is late).
6. **No-flash test:** `theme.spec.ts` records `data-theme` mutations and paint timing from before the first script and asserts the attribute precedes the first paint, with the application module delayed by 600 ms; the control variant proves the detector sees a late attribute.

#### 4.3.6 Supported browser matrix

**[Approved, D-084]** No browser matrix existed in the baseline; the owner adopted the following one on 2026-12-11. Nothing outside Tier 1 is promised unless it is verified and recorded.

| Tier | Browsers | Evidence required |
|---|---|---|
| 1 — automated on every PR | The engines Playwright ships, at the version pinned by `@noetelia/browser-security`: Chromium (Chrome/Edge), Firefox, WebKit (Safari engine) | The enforced-CSP editor, rendering, outbound and theme tests of `e2e/` pass in all three (the CI job `Browser security tests`) |
| 2 — manual smoke before each minor release | Real Safari on macOS and on iOS/iPadOS, always. Chrome on Android only if Android support is promised for that release | The manual smoke list of §4.3.7, item 6, recorded with browser and OS versions and the browser console; Playwright WebKit on Linux is not Safari, so this tier is the only evidence for real Safari |
| Best-effort, not promised | Previous major versions of desktop Chrome, Edge and Firefox (and Firefox ESR) | Not promised until consistently verified; a defect is handled on its merits. Do not state support for a version that has not been verified and recorded |
| Out of scope | Browsers without constructable style sheets, `Intl`-complete ES2024 or CSS custom properties | Not tested; no support promise |

Evidence of this card (Playwright 1.65.2, Linux x86-64, headless): **Chromium 159.0.8154.6, Firefox 159.0, WebKit 27.2**, 63 browser tests = 21 per engine, all passed, zero CSP violations, page errors or console errors/warnings in the positive cases; run details and per-test results are in the evidence note. Floor versions are not claimed from this run (only the current engines were exercised). Card v0.2-11 does not use Tailwind CSS (an owner decision point, `apps/web/README.md`, "Deviations from D-041"): the UI ships hand-written CSS over generated design tokens. Its newest features are `:has()` and the dynamic viewport units (`dvh`), next to the custom properties that the matrix already requires; the minimum versions of those features must be compared with this matrix before any floor is claimed, and none is.

#### 4.3.7 Hand-off and acceptance for the UI card (v0.2-11)

Card v0.2-11 starts from `packages/browser-security` and must keep this profile:

1. Serve the document with `documentHeaders({ styleNonce, videoFrameOrigins, publicOrigin })` (or an exact port), assets with `assetHeaders()`, `/theme-init.js` (or its hashed build output) as a blocking head script without a nonce, and the API with `apiHeaders()`; generate a fresh nonce per document response and replace the Vite placeholder everywhere.
2. Mount CodeMirror in the light DOM with `EditorView.cspNonce` (candidate A). Use candidate B only if a later card documents a reason and repeats the evidence.
3. Use `katex.render` and the renderer rules of §4.3.1; no `style` attributes, `dangerouslySetInnerHTML` or `renderToString`; `build.assetsInlineLimit: 0`; no third-party origin in any directive.
4. Move the evidence tests onto the real UI: the same typing, autocomplete (internal-link, source and directive pickers), search and theme steps, with the same assertions of computed styling, zero `securitypolicyviolation` events, zero page errors and zero console errors/warnings, in all Tier 1 engines; keep the negative controls running against the real shell (the real build must also *fail* the control when the nonce is removed).
5. Rerun axe and the contrast checks on the real editor colours (the tokens of the evidence page are a placeholder, not a design).
6. Manual Tier 2 smoke before each minor release on real Safari (macOS and iOS/iPadOS), and on Chrome for Android only if Android support is promised for that release: sign in, open an article, type in the editor, accept an autocomplete suggestion, search in the editor, switch Light/Dark/System, load an allow-listed video; record browser and OS versions and the browser console (no CSP message).
7. Own the fail-closed handling of `publicOrigin` (D-084): the production wiring must refuse to start, or refuse to serve the document, when `PUBLIC_ORIGIN` is missing or invalid, instead of silently skipping the own-origin refusal of `assertFrameOrigin` (the parameter is optional in `packages/browser-security` only because it is a library; the product must not treat "not supplied" as "allowed"), and test it.

**[Implemented, v0.2-11]** The production wiring is `apps/server/src/web/app.ts` (`registerWebApp`, registered by `buildApp` through the `web` option and by `startServer` from the validated `PUBLIC_ORIGIN` of the authentication settings): it serves the built `apps/web` with the headers of `@noetelia/browser-security` and throws, so the process does not start, when `publicOrigin` is missing or malformed, when the build is absent or lacks the nonce placeholder, or when a video frame origin is the application's own origin. Tests: `apps/server/src/web/app.test.ts` (unit, the real `buildApp`) and `apps/web/e2e/policy.spec.ts`, which starts `apps/server/scripts/web-e2e-server.ts` (the same wiring, no database) as a process and also runs every browser test of `apps/web` against it. The image builds `apps/web` and serves it from `/app/web` (`Dockerfile`, `docs/DEPLOYMENT.md` §4).

#### 4.3.8 Test map

| Claim | Test |
|---|---|
| Exact policies, nonce handling, origin validation, no `unsafe-*` | `packages/browser-security/src/headers.test.ts` (23 tests) |
| Forbidden DOM sinks are reported by lint, one case per spelling (§4.3.1 item 1) | `scripts/eslint-web-sinks.test.js` (46 tests) |
| Typing, autocomplete, search and theme under the enforced CSP; computed styling; zero violations; same-origin requests only | `e2e/csp-editor.spec.ts` (nonce and shadow, each engine) |
| The recorder detects violations; policy enforced (inline script/style/handler/eval/`javascript:`/un-nonced style); nonce freshness; one `<style>` element | `e2e/csp-controls.spec.ts` |
| Hostile text, links, ids, code language, media, callout kind, citation kind/stance, internal-link kind, `alt`/`title` text and TeX render inert (a refused internal link keeps its label); KaTeX styled through the CSSOM; `renderToString` refused; click-to-load video; every outbound vector refused, with a no-policy control that shows the vectors do fire | `e2e/csp-render.spec.ts` |
| Theme: no flash, System without script, Light ignores the OS, unavailable storage, persistence | `e2e/theme.spec.ts` |
| **Real UI (card v0.2-11, `apps/web`):** CodeMirror with the response nonce under the enforced policy (typing, undo, find, directive autocomplete, theme switch without a new `<style>`), hostile article text edited as text | `apps/web/e2e/editor.spec.ts` |
| **Real UI:** Light/Dark/System: saved choice applied before the bundle runs, System follows the OS live and Light/Dark do not, storage unavailable | `apps/web/e2e/theme.spec.ts` |
| **Real UI:** every screen in Light and Dark at 360/768/1024/1440 px: axe (WCAG 2.2 AA), zero CSP violations and console messages, no horizontal page scroll; 320 px and 200 % zoom reflow; text-spacing overrides | `apps/web/e2e/screens.spec.ts` |
| **Real UI:** contrast computed from the rendered editor, gutter, syntax, search-match and panel colours (≥ 4.5:1) in both themes | `apps/web/e2e/editor.spec.ts` (“editor contrast”) |
| **Real UI:** keyboard and focus (skip link, visible focus not covered by the sticky bar, dialog trap and focus return, shortcuts, 24 px targets) | `apps/web/e2e/keyboard.spec.ts` |
| **Real UI:** purge confirmation by typing the title, 412 on purge and on save shown once and never retried, unavailable media as a labelled state, retryable upload failure (timeout, expired) announced as an alert with “Retry upload” reusing the idempotency key | `apps/web/e2e/flows.spec.ts`, `apps/web/e2e/editor.spec.ts`, `apps/web/src/editor/UploadDialog.test.tsx` |
| **Production frame-origin gate (§4.3.7 item 7):** `assertPublicOrigin` and `assertFrameOrigin` fail closed (missing, empty, malformed `publicOrigin`; the application's own origin in any spelling), and the process that serves the document refuses to start | `packages/browser-security/src/headers.test.ts`, `apps/web/e2e/policy.spec.ts` |
| **Frontend budget (D-078):** initial JavaScript ≤ 250 KB gzip, editor lazy | `apps/web/e2e/policy.spec.ts` |

Remaining limits, stated plainly: the evidence page is a harness, not the product UI; the renderer there is a reference, not the production renderer; Playwright WebKit and Firefox on Linux are not Safari or Firefox on the owner's devices; no assistive-technology or IME test was run; the server-side link-check minimum policy (§4.3.3) is specified, not implemented or tested, and v0.2 does not fetch URLs.

## 5. Files, exports and recovery boundaries

**[Approved, D-016/D-044/D-053]**

| Surface | Enforced rule | Negative acceptance case |
|---|---|---|
| Upload | Content-sniffed type allow-list, configurable size limits | Reject spoofed MIME/extension, unknown type, malformed content and over-limit stream; no persistent accepted attachment on failed validation |
| Allowed media | PNG, JPEG, WebP, GIF; sanitized SVG plus generated PNG; MP4 H.264/AAC; M4A; PDF only as private source copy | Uploaded HTML/script/executable is never served as active content |
| Images | Strip EXIF/GPS/similar metadata; generate responsive renditions; require alt text unless decorative; preserve attribution/licence/source linkage | Metadata-removal and accessibility fixtures verify transformed output |
| Storage | SHA-256-addressed immutable files on persistent volume, database metadata, storage abstraction | A supplied filename/path never chooses the storage location; no traversal or executable public directory |
| Serving | Safe type/disposition; SVG non-executable; private PDF download-only, never inline | Direct URL and browser navigation cannot execute SVG/PDF as site content or bypass read authorization |
| Garbage collection | Only files unreferenced by any retained revision (trash included), after a seven-day minimum age, on owner trigger (host CLI `noetelia media gc` with a dry run; **[Approved, D-085]**); a claim names one copy ID and cleanup unlinks only that copy's files; every upload is its own copy (`MEDIA_STORAGE.md` §3.2, §6) | Old revision remains renderable after replacement and ordinary collection; a re-upload or a late cleaner never removes a published record's bytes; an expired upload cannot publish |
| Export | Shared AST → server-rendered HTML/KaTeX → Chromium PDF; JS disabled; only export-local resources; runtime/memory limits; background job | Attempted script, external HTTP request and unrelated file read fail; timeout terminates the job cleanly |
| Export privacy | Private source copies excluded from Markdown ZIP and PDF; export filenames/paths are safe | Local-copy attachment content is absent even if cited or historically referenced |
| Trash/purge | Restore relationships; purge only from trash by interactive `admin`; remove revisions, related events and orphaned media; leave ID-only sync tombstone. Orphaned media is withdrawn (not served) at purge and physically removed by the next owner-triggered collection after the grace period; there is no expedite in v0.2 and the purge confirmation discloses both times; backups are not touched, purged media can stay in them up to six months and can return if a pre-purge backup is restored (**[Approved, D-085]**, `MEDIA_STORAGE.md` §6.3–6.4) | Agent/device cannot purge; long-offline client receives deletion rather than resurrecting content; sync clients drop withdrawn media IDs at the logical purge; a purged media ID answers 404 at once |

**[Approved, D-066]** PDF jobs run on demand, one at a time. Export correctness and limits must be tested on both published architectures (D-010). Disaster recovery uses backups, not selective export (NFR-BAK-001; B§15).

**[Approved, D-085; Specified: v0.2-2] SEC-P5, media part — owned by [`MEDIA_STORAGE.md`](MEDIA_STORAGE.md); the specification PR still needs the owner's code-owner approval:** per-type upload byte limits and decoded-resource limits, media processing slot/budget/time limits, the seven-day garbage-collection minimum age and its reconciliation with purge, the stored-copy model (Option A: one copy per upload, never-reused copy IDs, no deduplication or adoption; pending expiry, conditional publication, crash recovery), private serving headers, metadata-only media audit entries and the stale/expired/missing-file outcomes. Values: `spec/openapi/media-policy.json`; checks: `packages/contract-tests` (exhaustive interleaving exploration with mutants, conformance vectors).

**[Approved, D-085] SEC-P5 endpoint acceptance (O-9, security):** the numeric limits are approved as **adjustable starting defaults**, not as verified guarantees. The media endpoint card (v0.2-7) is not accepted until its tests show, on the D-066 reference hardware: (1) the byte limits, decoded bounds, processing budget and slot hold within the machine's memory and time; (2) reservation holds under **concurrent uploads** (in-flight limits, slot and free-space reserve are taken atomically); (3) a **missing `Content-Length`** is bounded (counted while streaming, reserved at the per-type limit); (4) **generated renditions** count towards the reserve and the decoded bounds (`MEDIA_STORAGE.md` §2.6). Also decided: no purge expedite in v0.2 (O-2); unstripped MP4/M4A metadata is accepted for v0.2 with a visible warning, including on export (O-8); private source copies are excluded from export (O-5). **Endpoint status (card v0.2-7):** item 1 is tested by `bounds.integration.test.ts` against a stated budget of 1.25 GiB peak resident memory per processing job and the 60 s processing budget, with the measured peaks at every type's maximum bounds in `MEDIA_STORAGE.md` §10.1 (the largest is a 40-megapixel JPEG at about 1.07 GiB); no numeric limit was lowered. The budget is an implementer's reading of D-066 and awaits the owner's review with the PR.

**[Proposed] SEC-P5, remaining parts — file-processing isolation profile:** Select export time/memory limits and the precise Chromium process/filesystem sandbox. ASVS File Handling requires examination of malicious-file scanning: propose quarantine until validation/scanning passes, using an offline-capable scanner; the scanner, failure policy and update mechanism require owner review. Do not claim that MIME validation, SVG sanitization or PDF download-only is malware scanning. No scanner/service or numeric budget is approved here.

## 6. Secrets, cryptography and deployment configuration

**[Approved, D-034…D-036/D-048/D-058; NFR-SEC-008/010; CON-004]** Secrets never enter Git, images, browser bundles, operational logs or committed fixtures. Configure through environment/secret files. Inventory password hashes, agent-token hashes, device/refresh credentials, session material, authorization-server keys if used, database credentials and CLI recovery credentials; only the relevant component receives each secret. Do not add a mandatory cloud secret service.

Use maintained cryptographic libraries and their secure randomness/key management; no custom token cryptography. Content-addressing SHA-256 identifies media; it is not encryption or authorization. The future crypto inventory must distinguish one-way verifiers from recoverable runtime key material. Redact secrets on configuration and startup errors as well as successful requests.

**[Approved, D-009/D-058]** Public GHCR pulls need no host registry credential. CI publication uses the workflow token; write permissions exist only in publishing jobs. Do not restore superseded D-003 host-token instructions.

**[Approved, NFR-SEC-010; NFR-DEP-003/004]** The operator configures an explicit trusted-proxy list and external HTTPS origin. Forwarded headers from any other source are ignored for source address/security decisions. Runtime must work without public internet except explicitly optional integrations/resources; metrics are disabled by default and authenticated when enabled (D-048).

**[Proposed] SEC-P6 — remaining operational security profile:** Document key/secret rotation and restore behavior, local secret-file access controls, database service-account privileges/authentication, at-rest/backup protection, operational-log retention, and invalid-security-config startup behavior before release. ASVS Configuration/Secure Communication/Data Protection applicability must examine the proxy-to-app/database links, local secret mechanism and recovery-link handling; private networking alone is not proof of those controls or an approved exception.

## 7. Audit, redaction and security response

**[Approved, D-036/D-048/D-052; NFR-SEC-008/009; FR-REV-002]** Operational logs are structured JSON using pino to stdout with per-request IDs and automatic redaction of tokens, passwords, cookies and content excerpts. Exercise answers, source quotations, notes and CLI login links must not escape through error serializers or nested input objects. Test positive/error/validation/crash paths with recognizable synthetic secrets and confirm absence, rather than merely checking the redaction configuration.

The audit log is an append-only database table, separate from operational logs, retained indefinitely, recording principal, action, entity, timestamp and revision reference where applicable. Audit security-relevant and content-changing operations, including authentication, credential/session/device administration and content writes/deletions/restores/purge. Revision authorship must identify the actual credential, not an agent-provided display label. No telemetry or outbound observability connections are initiated by Noetelia (D-048).

**[Approved, D-085; Specified: v0.2-2] Media audit entries** (`media.uploaded`, `media.upload.rejected`, `media.gc.run`, `media.sweep.run`, `media.integrity.failed`; the purge entry gains `withdrawn_count`) record identifiers and scalar metadata only — never the content hash, file bytes, alt text, captions, attribution, embedded metadata, storage paths or source URLs (`MEDIA_STORAGE.md` §9).

Purge and indefinite audit retention coexist: D-053 removes content/revisions/learning events, while D-048 retains audit history. Audit must not retain removed content excerpts or secrets; exact handling of a revision reference removed by purge requires data-model reconciliation, not silent cascade deletion of audit rows.

**Implemented audit log (v0.1.0).** Table `audit_log(id, occurred_at, principal_id, action, entity_type, entity_id, revision_id, metadata)`; database triggers reject UPDATE, DELETE and TRUNCATE. `principal_id` is empty for failed logins and host-CLI actions. `metadata` is a flat object of identifiers, counts, reasons and the source address, never request bodies, passwords, tokens, cookies or links (the writer accepts only scalar values). The entry is written in the same transaction as the operation. Actions: `auth.owner.created`, `auth.link.issued`, `auth.link.redeemed`, `auth.link.rejected`, `auth.password.set`, `auth.password.changed`, `auth.password.change_rejected`, `auth.login.succeeded`, `auth.login.failed`, `auth.logout`, `auth.session.revoked`, `auth.csrf.rejected`; from v0.2.0 the content writes `article.created`, `section.created`, `source.created` and `source.updated` (identifiers, the principal and the created revision in `revision_id`; the change class in `metadata`, never content). A request refused because a lockout is already active is not audited (bounded growth); the attempt that causes a lockout is, with the lockout length.

**Media audit actions (v0.2.0, card v0.2-7).** `media.uploaded` (metadata: `media_type`, `byte_size`), `media.upload.rejected` (metadata: `reason`, and `limit` and `media_type` where they apply; at most one entry per principal and reason per hour, so a caller cannot grow the append-only table by repeating a refusal), `media.integrity.failed` (metadata: `reason` `missing` or `size_mismatch`; first detection only) and `media.sweep.run` (counts and bytes; one entry per recovery run that removed anything, abandoned copies and rowless files together). **[Implemented, v0.2-13]** `media.gc.run` (metadata: `trigger` `cli`, `count`, `bytes`, `grace_seconds`; one entry per owner-triggered collection that collected, none for a dry run) is written by the host command `noetelia media gc`, which no REST or MCP operation can reach (`MEDIA_STORAGE.md` §6.2, §10.1). No entry holds a file name, a path, a hash or any content; operational logs of media requests carry the media ID, the state and the outcome only.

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
| Review/licensing | Reviewer-agent review every PR; owner code-owner review for sensitive paths including workflows, the scope matrix and auth modules (blanket contract ownership is suspended until the v1 freeze; security-sensitive, data-exposure and breaking spec changes stay owner-gated by procedure, D-087); DCO sign-off CI; inbound = outbound licences, no CLA |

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

### 9.1 Implemented authentication controls: ASVS 5.0.0 requirement → test (v0.1.0)

**[Implemented, card v0.1-8; D-082]** Requirement IDs are those of the pinned CSV above (Level 1 and 2 items of V3 Web Frontend Security, V6 Authentication, V7 Session Management, V11 Cryptography, V14 Data Protection and V16 Logging that the local password login touches). Tests are in `apps/server/src/` (`auth/*.test.ts`, `auth/*.integration.test.ts` against PostgreSQL 18, `cli.test.ts`, `config.test.ts`); `scripts/compose-smoke.sh` repeats the main flows against a fresh Compose deployment. This is a test-design index for the implemented slice, not a certification claim; items marked *later* depend on features outside v0.1.0.

| ASVS 5.0.0 | Control | Test (file › test) |
|---|---|---|
| V6.1.1, V6.3.1 | Documented anti-automation; brute-force and credential-stuffing defence | §2.2 (this document); `session.integration` › login throttling (3 free failures then 2, 4, 8 … s; cap 900 s; 429 for the correct password too; parallel attempts serialized; per source across accounts; reset after success and after 1 h) |
| V6.1.2, V6.2.11 | Context-specific words are rejected | `policy.test` › rejects project-specific strings |
| V6.1.3, V6.3.4 | All authentication pathways documented and consistent | §2.1/§2.2: password login and link exchange only; `session.integration` › evaluates only the Authorization header when one is present |
| V6.2.1, V6.2.9 | ≥ 15 characters; ≥ 64 accepted | `policy.test` › rejects 14 characters and accepts exactly 15; accepts 64 and 256, rejects 257; `session.integration` › allows 64 and 256 characters |
| V6.2.2, V6.2.3 | Password change with current and new password | `session.integration` › password change (requires the current password; throttles guesses; changes the password) |
| V6.2.4, V6.2.12 | Offline common/breached-password list on set and change | `policy.test` › offline blocklist; `setup.integration` › rejects a blocklisted or short password without consuming the link; `session.integration` › applies the password policy to the new password |
| V6.2.5, V6.2.7 | No composition rules; paste and managers allowed | `policy.test` › imposes no composition rules (no client-side restriction exists) |
| V6.2.8 | Password verified exactly as received | `password.test` › hashes the string exactly as given; handles non-ASCII and long passwords |
| V6.2.10 | No periodic rotation | no expiry field in `app_user` (migration `0002_identity`); `password_changed_at` is informational |
| V6.3.2 | No default account | `setup.integration` › starts without any account and refuses logins until the owner has set a password |
| V6.3.3 | Single-factor login | documented exception EX-001 (§10) |
| V6.4.1, V6.5.1, V6.5.3, V6.5.5 | Initial/recovery secret: CSPRNG, short-lived, single use | `setup.integration` › is single use, also under concurrency; expires after 15 minutes; is still valid just before the 15 minutes are over; a newer recovery link supersedes the older one |
| V6.4.2 | No hints or secret questions | none exist (no such column or endpoint) |
| V6.4.3 | Recovery does not bypass a second factor | no second factor exists (EX-001); recovery needs host access to the container (`cli.test`, `setup.integration` › CLI recovery) |
| V6.5.2 | Stored recovery secret is hashed | `setup.integration` › stores only a digest of the token, never the token itself |
| V6.6.3 | Rate limiting of the code-based exchange | `setup.integration` › throttles token guesses per source address, valid link included |
| V7.1.1 | Timeouts documented | §2.2 table |
| V7.1.2 | Concurrent sessions documented | unlimited concurrent sessions of the single owner, each listed and revocable (§2.2, `session.list`) |
| V7.2.1, V7.2.2 | Server-side session verification with generated reference tokens | `session.integration` › stores only a digest of the session value; gives every invalid credential the same answer |
| V7.2.3 | ≥ 128 bits from a CSPRNG | 256 bits from `crypto.randomBytes` (§2.2); `session.integration` › creates a session with a hardened cookie and hands out the CSRF token (value length) |
| V7.2.4 | New token at login | `session.integration` › issues a new session value at every login (no session fixation) |
| V7.3.1, V7.3.2 | Idle and absolute timeout enforced | `session.integration` › expires an idle session after 24 hours without use, without redirect; expires a session absolutely after 30 days, however active it is; reports the idle expiry shortened by the absolute limit (clock-controlled) |
| V7.4.1 | Logout and expiry end the session server-side | `session.integration` › logs out: 204, cookie cleared, session unusable, audited; rejects a revoked session immediately |
| V7.4.2 | Disabled/deleted account ends sessions | not applicable in v0.1.0 (the single owner cannot be disabled or deleted); recovery revokes all sessions (`setup.integration` › revokes nothing when the link is issued, and every session when it is used); an in-flight login cannot outlive it (`credential-race.integration`) |
| V7.4.3 | Option to end other sessions after a password change | `session.integration` › changes the password and, by default, ends every other session; keeps the other sessions when asked to |
| V7.4.4 | Logout reachable from every authenticated page | v0.1.0 has one authenticated page, `/login`: `pages.test` › login page script › signs out with the CSRF token and returns to the form; the application UI follows with the web application card |
| V3.2.1, V3.2.2 | Content is rendered in the right context; text is inserted as text | `pages.test` › auth.css and auth.js make no external request and use no eval-like construct (script uses `textContent` only: no `innerHTML`, `eval`, `document.write`); pages are `text/html` or `text/javascript`/`text/css` with `nosniff` |
| V3.4.3, V3.4.5, V3.4.6 | `Content-Security-Policy`, referrer policy, `frame-ancestors` on every response of the sign-in pages | `pages.test` › serves each of the four URLs with the approved headers (exact values, D-083); `pages.integration` › serves each of the four URLs without a session, with the approved headers (running server); `scripts/compose-smoke.sh` repeats the check on the deployed stack. Application document, assets and API: §4.3.2, `headers.test` and `e2e/*` of `packages/browser-security` (exact values, then enforced by Chromium, Firefox and WebKit); the server wiring is the web-serving card's test |
| V3.4.1 | HSTS on all responses | the TLS-terminating reverse proxy sets it (DEPLOYMENT.md §5); the application does not terminate TLS. The proxy contract (HSTS only; it must not remove or rewrite the application's headers) is §4.3.2 |
| V7.4.5, V7.5.2 | View and end sessions | `session.integration` › session administration (list, revoke, pagination, 404/400 handling) |
| V7.5.1 | Re-authentication before changing authentication data | `session.integration` › requires the current password and never reveals which part was wrong beyond the field |
| V7.6.2 | A session is created only by an explicit action | `session.integration` › login; `setup.integration` › link exchange; no implicit session creation on any other route |
| V3.3.1, V3.3.3, V3.3.4 | `Secure`, `__Host-` prefix, `HttpOnly` | `http.test` › session cookie attributes (SEC-P1); `scripts/compose-smoke.sh` checks the attributes on the deployed response |
| V3.3.2 | `SameSite` set by purpose | `http.test` (SameSite=Lax); rationale in D-082 item 3 |
| V3.5.1, V3.5.3 | Cross-origin request defence; unsafe operations use unsafe methods | `session.integration` › CSRF protection (wrong, foreign or empty token; foreign origin with a valid token; `Sec-Fetch-Site`; safe methods exempt; no token accepted from the body); `http.test` › origin check of the CSRF defence |
| V4.1.3, NFR-SEC-010 | Forwarded headers cannot be overridden by the end user | `session.integration` › ignores spoofed forwarding headers from untrusted peers; trusted proxy configuration › honours X-Forwarded-For only from a configured trusted proxy |
| V3.4.4 | `X-Content-Type-Options: nosniff` | `session.integration` › answers every authentication response with no-store and nosniff; `conventions.test` › sets X-Content-Type-Options: nosniff on every response |
| V14.2.1 | No sensitive data in URL or query string | `setup.integration` (link token in the fragment); `cli.test` › builds a link whose token is in the URL fragment, never in the query; `session.integration` › keeps passwords, cookies and tokens out of operational logs (query canary); the link page removes the token from the address bar before any request (`pages.test` › link page script › removes the token from the address bar before it does anything else; shows no form and explains how to get a new link for a missing or malformed token; posts the token and password to the API only; `pages.integration` › serves the page the CLI setup link points to; a browser sends only its path); the login page never puts credentials in a URL (`pages.test` › login page script › signs in with a JSON POST and never puts credentials in the URL) |
| V14.3.2 | `Cache-Control: no-store` for sensitive responses | `session.integration` › answers every authentication response with no-store and nosniff |
| V11.4.2 | Password hashing function and parameters | `password.test` › reproduces the RFC 9106 Argon2id vector; uses the approved parameters; stores an Argon2id PHC string; flags hashes made with different parameters; `session.integration` › upgrades a hash made with weaker parameters on a successful login |
| V11.5.1 | Non-guessable values from a CSPRNG with ≥ 128 bits | `node:crypto` `randomBytes(32)` for session, CSRF and link tokens; salt 128 bits (`password.test`) |
| V11.2.1 | Industry-validated implementations | Node `node:crypto` (OpenSSL) for Argon2id, SHA-256 and randomness; no custom cryptography |
| V16.2.1, V16.3.1 | Authentication events logged with who/what/when | `session.integration` › audits every security-relevant operation with the acting principal and no secrets (`auth.login.succeeded`/`failed`, `auth.logout`, `auth.session.revoked`, `auth.password.changed`/`change_rejected`, `auth.csrf.rejected`, `auth.link.issued`/`redeemed`/`rejected`, `auth.owner.created`, `auth.password.set`); `setup.integration` › audit entries for setup and recovery |
| V16.2.5 | No credentials in logs | `session.integration` › keeps passwords, cookies and tokens out of operational logs on success, failure and error paths; `setup.integration` › never leaks the link or the password into operational logs or the audit log |
| V16.4.2 | Audit cannot be modified | `setup.integration` › is append-only: UPDATE, DELETE and TRUNCATE are rejected by the database (migration `0003_audit_log`) |
| V16.5.1 | Generic error answers | `conventions.test` › hides internal error detail; `problem.test` › answers every credential failure identically (no oracle) |

Negative and abuse cases required by the card: wrong password and unknown account (identical answer), blocklisted and short passwords, throttling per account and per source, CSRF (token, origin), expired, revoked and malformed sessions, expired, used, superseded and unknown links, concurrent link use and concurrent setup, oversized and malformed bodies.

## 10. Documented exception register

**[Approved, D-039]** Exceptions require explicit owner approval and documented scope; an open verification gap is not an accepted exception. The register lists the approved exceptions below.

| ID | Baseline area / deviation | Approval / rationale | Compensating controls | Revisit condition | Evidence status |
|---|---|---|---|---|---|
| EX-001 | Authentication: single-factor password login rather than a second-factor-capable initial interactive login | D-036/D-039; R-017; owner-approved for private-network deployment; OIDC deferred after initial release | ≥15-character passwords, offline blocklist, Argon2id, throttling, secure/expiring/revocable sessions, audit, owner CLI setup/recovery | Before exposure beyond the private network, add a second factor or OIDC as advised by D-036/R-017; reassess when OIDC ships | Compensating controls implemented and tested in v0.1.0 (§9.1); deployment evidence on the final exposure model pending |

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

- **[Approved, D-082] SEC-P1:** resolved by the owner's disposition recorded in §2.2; the authorization-server library question belongs to SEC-P2 (device tokens, v0.5.0).
- **[Proposed] SEC-P2:** Select token format/validation/key-rotation and access-token revocation semantics; define absolute refresh-token lifetime to close the ASVS-versus-idle-only D-034 gap.
- **SEC-P3:** REST v0.1.0–v0.2.0 operations (including restore and revert) are specified in `API_SPECIFICATION.md` §4.2 and await owner approval of the spec PR; still to be specified with their milestones: unmerge, export, feedback and all MCP operations. No implicit scope hierarchy or `admin` wildcard is specified.
- **[Approved, D-084] SEC-P4:** the application-UI header/CSP profile, proxy ownership, safe rendering, CodeMirror style mechanism, theme bootstrap, browser matrix (§4.3.6) and the minimum policy of a future owner-opt-in link checker (§4.3.3) are adopted (D-084; the sign-in pages stay D-083). Not specified: a CSP reporting endpoint and Trusted Types. Still to come: fail-closed production `publicOrigin` handling (card v0.2-11) and, before any server-side URL fetching, the owner's opt-in, a separate security review and a spec PR.
- **[Proposed] SEC-P5, remaining parts:** Approve export limits, Chromium isolation and offline malicious-file scanning/quarantine/failure/update policy. No scanning dependency is selected here. **[Approved, D-085]** The upload/decoded-resource limits are adjustable starting defaults with the endpoint acceptance conditions of §5 (`MEDIA_STORAGE.md` §2.6), and the revision-aware GC grace is a seven-day minimum age with owner-triggered host-CLI collection; both pending the owner's code-owner approval of the specification PR.
- **[Proposed] SEC-P6:** Approve operational key/secret lifecycle, local secret-file controls, database privileges/authentication, backend-link and at-rest/backup protection, operational-log retention and invalid-config behavior. For purge/audit reconciliation, recommend retaining opaque entity/revision identifiers in audit without dereferenceable purged payload, content excerpts or cascading deletion of audit rows; the exact referential design needs data-model review. ASVS evidence or explicit exceptions remain necessary.
- **[Proposed] SEC-P7:** Enable, verify and publish a private vulnerability-reporting channel; until then only a confirmed private owner contact may receive details. No contact address or response SLA is invented.
- **Reconciliation gap:** D-048 indefinitely retained audit revision references versus D-053 removal of revisions on purge needs a referential policy that preserves audit without keeping purged content. The earlier R-007 bulk-revert suggestion exceeds D-051's approved feed plus per-change revert; R-007 now reflects only approved mitigations, and any bulk endpoint still needs a separate owner decision.
- **Verification gap:** D-061 code-owner review enforcement with zero general approvals is verified on `develop` (2026-12-08, issue #5) but not yet on `main`; that check belongs to the v0.1.0 release checklist, and re-verification is due once required status checks exist.
