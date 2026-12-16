# Deployment

> **Status:** Draft for baseline review (2026-12-08).
>
> **Owns:** Docker Compose deployment, configuration, persistent storage, health, migrations, upgrades, backup/restore and reverse-proxy expectations.
>
> **Requirements in scope:** CON-004, CON-006, NFR-DEP-001…006, NFR-BAK-001, NFR-UPG-001, NFR-REL-002.

## 1. Deployment topology

```mermaid
flowchart LR
  Client[Browser / mobile / agent] -->|HTTPS| Proxy[Operator reverse proxy; TLS termination]
  Proxy -->|HTTP on trusted private network| App[Noetelia app container]
  App -->|private Compose network| DB[(PostgreSQL 18 container)]
  App --> Media[(media volume)]
  App --> Backups[(dedicated backup volume)]
  Operator[Operator backup system] -->|pickup backup files| Backups
```

A Docker Compose deployment contains one Noetelia application container and one PostgreSQL 18 container. The application serves the web assets, REST API, and in-process MCP endpoint. PostgreSQL stores authoritative data and the background-job queue. Media and backups use persistent volumes. No Redis, external object store, telemetry service, or mandatory internet service is required at runtime. **[Approved, D-040, D-042, D-047, D-049, D-067; NFR-DEP-001…005]**

The native SwiftUI client is a separate project; deployment exposes backend contracts and services only. **[Approved, CON-003]**

## 2. Images and architecture

- Pull the public Noetelia image from GHCR anonymously; do not configure registry credentials on deployment hosts. GHCR package visibility is public. **[Approved, D-009]**
- Published images are multi-architecture manifests for `linux/amd64` and `linux/arm64`, built and smoke-tested natively for each architecture; publication occurs only if both pass. **[Approved, D-010]**
- Use release tag `:<version>` (for example `:0.1.0`) in production. The publication guard prevents reuse for a different commit; GHCR tags are not registry-enforced immutable. `:latest` tracks the same stable release; `:dev` is for development/integration and must not be used as a production pin. No floating `:X` or `:X.Y` tags are published. **[Approved, D-057, D-058]**
- The image is built on a digest-pinned `node:*-slim` base. Its final stage contains no npm or npx (the application and the owner CLI run with `node` only) and applies Debian security updates from a fixed snapshot; details and the update procedure are in `CI_CD.md` §2.2. Do not rely on `npm` or `npx` inside the container.
- At each upgrade, pull the selected image, review release notes and supported upgrade path, then deploy. Pinning by digest is **[Proposed]** operator hardening; if used, update the digest deliberately alongside the release tag.
- PostgreSQL uses a PostgreSQL 18 image. Keep the database image on the 18 major line for ordinary minor updates; do not change major version as part of routine application updates. **[Approved, D-042]**

## 3. Compose services and storage

| Service / volume | Purpose | Persistence and handling |
|---|---|---|
| `app` | Web, REST v1, MCP `/mcp`, job worker, CLI setup/recovery and backup scheduling | Stateless application image; configuration provided at runtime; mount media and backup volumes. |
| `db` | PostgreSQL 18 | Durable named volume for PostgreSQL data directory; reachable only on Compose network, not published publicly. |
| `media` | Immutable SHA-256 content-addressed uploaded files and generated renditions | Persistent named volume; do not edit files manually. Metadata and references reside in DB. |
| `backups` | Nightly backup sets (database dump + manifest) and a deduplicated content-addressed media pool | Dedicated persistent volume for external pickup, recommended on physically separate storage. Retention 7 daily / 4 weekly / 6 monthly. **[Approved, D-067, D-073]** |

Media files are deleted only after no retained revision references them, after a grace period, and on owner trigger. **[Approved, D-085; Specified: v0.2-2, pending the owner's code-owner approval]** The grace period is seven days (default minimum age, `MEDIA_STORAGE.md` §6.2); collection is the owner's host-CLI command `noetelia media gc`, run with `--dry-run` first (it reports the number of eligible copies and the reclaimable bytes and changes nothing); a schedule is a later addition, opt-in and off by default; there is no expedited removal in v0.2; crash-recovery sweeps of never-published uploads run automatically and need no trigger. **[Implemented, v0.2-13]** The owner runs `docker compose exec app noetelia media gc --dry-run` and then `docker compose exec app noetelia media gc`; both need the database settings and the media volume of the container, print counts and bytes only, and exit 1 when a backup capture is running (`backup_running`, run again later) or when a copy could not be removed completely (the automatic recovery, at start-up and every 15 minutes, finishes it). The media volume holds only `incoming/` and `objects/`, should be mounted without execute permission and is never served as static files. Private source copies are not included in application exports; disaster-recovery backup includes database and media as specified. **[Approved, D-016, D-044, D-053, D-067]**

**[Proposed]** Keep PostgreSQL data and backup volumes on independently managed storage where possible; D-067 defines backup cadence and dedicated volume but does not choose filesystem, encryption-at-rest mechanism, or external backup product.

**Compose file (v0.1.0).** [`compose.yaml`](../compose.yaml) at the repository root defines `app`, `db` (PostgreSQL 18) and the volumes `db-data`, `secrets`, `media` and `backups`, plus a one-shot `secrets-init` service. On a clean machine `docker compose up -d` is the only step: it builds the application image from the root [`Dockerfile`](../Dockerfile) when absent (`NOETELIA_IMAGE`, default `ghcr.io/nicotm77/noetelia:dev`, names the published image; see `CI_CD.md` §2.2 for how it is built, smoke-tested and published), generates the database password once into the `secrets` volume, starts PostgreSQL, waits for its health check, and starts the application, whose container becomes healthy when `/health/ready` is green. Data lives in the named volumes and survives `docker compose restart` and `docker compose down` (not `down -v`). The `db` service sits on an internal network and publishes nothing; `app` publishes only its HTTP listener, on `127.0.0.1:3000` by default (`NOETELIA_HTTP_BIND`, `NOETELIA_HTTP_PORT`, see [`.env.example`](../.env.example)). `scripts/compose-smoke.sh` automates the clean start, restart and persistence checks. The `secrets` volume belongs with `db-data`: removing one without the other leaves a database whose password no longer matches. **[Approved, NFR-DEP-001/002, NFR-SEC-008, D-042, D-048]**

## 4. Configuration

Configuration is supplied as environment variables or a Compose secret/file mount; secrets must not be committed, logged, baked into images, or placed in public Compose examples. **[Approved, NFR-SEC-008]**

The final variable names and full schema are **[Proposed]** for the implementation configuration contract. At minimum, the implementation must define and validate:

| Configuration group | Required behavior |
|---|---|
| Database connection | App-only connection string/host, database, user, password/secret, connection limits; no database host port exposed by default. |
| Public origin and proxy | Canonical external origin; explicit trusted proxy configuration. Trust forwarded headers only from configured proxy addresses/networks. **[Approved, NFR-SEC-010]** |
| Session/auth | Secure cookie behavior and session expiry; password/Argon2id policy and throttling remain fixed by D-036. Do not provide bootstrap password through an environment variable. |
| Media | Volume path, allowed media size limits, and content-type policies; permitted types and sanitization follow D-016. **[Implemented, v0.2-7]** `MEDIA_DIR` (absolute path, default `/data/media`, the mount point of the `media` volume) and `MEDIA_UPLOAD_LIMITS` (comma-separated `type=bytes`, for example `image/png=10485760`; an unknown type, a value below 1 or above the 2 GiB ceiling stops the start-up). The application creates `incoming/` and `objects/` and checks that it can write there before it listens. **[Implemented, v0.2-13]** `MEDIA_GC_GRACE_SECONDS` (integer, default `604800`, lowest `86400`, highest ten years) is the minimum age before `noetelia media gc` may remove an unreferenced or withdrawn copy and the time the purge discloses as the earliest unlink time; a value outside the range stops the start-up and the command. |
| Web UI | **[Implemented, v0.2-11]** The image carries the built knowledge UI in `/app/web` and the application serves it on the same origin as the API, with the header profile of `SECURITY.md` §4.3.2. `WEB_DIR` (absolute path) names another build and must then exist. The UI refuses to start without a valid `PUBLIC_ORIGIN` (already required above) and refuses a video provider host equal to the application's own host. A source checkout without a build serves the API only and logs a warning. |
| Backup | Backup volume path, schedule and retention: nightly; 7 daily, 4 weekly, 6 monthly. **[Approved, D-067]** |
| Optional metrics | Prometheus endpoint disabled by default; enabling requires authentication and intentional network exposure. **[Approved, D-048]** |
| Logging | JSON to stdout; redaction of tokens, passwords, cookies and content excerpts. **[Approved, D-048]** |

**Implemented variables (v0.1.0, `apps/server/src/config.ts`).** A secret may be given directly (`NAME`) or as a file path (`NAME_FILE`, e.g. a Compose secret); setting both is an error, and error messages never contain the value. Invalid or missing required values stop the process at start.

| Variable | Default | Meaning |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `3000` | HTTP listener inside the container (the image sets `HOST=0.0.0.0`). |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `DATABASE_URL` / `DATABASE_URL_FILE` | — | Full connection string; alternative to the discrete settings below (not combinable). |
| `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_NAME`, `DATABASE_USER` | required host; `5432`, `noetelia`, `noetelia` | Discrete connection settings. |
| `DATABASE_PASSWORD` / `DATABASE_PASSWORD_FILE` | required (discrete form) | Password, preferably as a secret file. |
| `DATABASE_POOL_MAX` | `10` | Pool size (2–100), shared with the job queue. |
| `DATABASE_STARTUP_TIMEOUT_MS` | `60000` | How long start-up waits for the database before exiting with an error. |
| `PUBLIC_ORIGIN` | **required** (Compose: `NOETELIA_PUBLIC_ORIGIN`, default `http://localhost:<port>`) | External origin users open, `scheme://host[:port]` without path. `https` is required; `http` only for `localhost`/`127.0.0.1`/`[::1]`. Anchors the CSRF origin check and the owner login link; never derived from request headers. **[Approved, D-082]** |
| `TRUSTED_PROXIES` | empty (Compose: `NOETELIA_TRUSTED_PROXIES`) | Comma-separated IPs/CIDRs of the reverse proxies whose `X-Forwarded-*` headers are honoured for the client address (login throttling, audit). Empty: forwarded headers are ignored. **[Approved, NFR-SEC-010]** |
| `SESSION_IDLE_TIMEOUT_SECONDS`, `SESSION_ABSOLUTE_TIMEOUT_SECONDS` | `86400`, `2592000` | Session idle and absolute lifetime (60 s – 400 d; idle not above absolute). **[Approved, D-082]** |
| `LOGIN_ACCOUNT_FREE_FAILURES`, `LOGIN_SOURCE_FREE_FAILURES`, `LOGIN_MAX_DELAY_SECONDS`, `LOGIN_FAILURE_WINDOW_SECONDS` | `3`, `10`, `900`, `3600` | Progressive login delay (SECURITY.md §2.2); the window must not be shorter than the maximum delay. **[Approved, D-082]** |

Media, backup and metrics settings are added by the features that use them. Compose does not pass the session and throttle settings through; set them in a Compose override only with a reason (the defaults are the owner-approved values).

**Owner CLI (v0.1.0).** The image contains the command `noetelia`; run it inside the running `app` container (it reads the same `DATABASE_*` and `PUBLIC_ORIGIN` settings and needs a migrated database, so start the stack first):

```sh
docker compose exec app noetelia auth setup [--username NAME]   # first run: creates the owner (default name "owner"), prints the one-time link
docker compose exec app noetelia auth recover                    # forgotten password: prints a new one-time link
```

The link goes to stdout (messages to stderr), is valid for 15 minutes, works once and appears nowhere else; the database keeps only a digest. `setup` is refused once the owner has a password; `recover` is refused before. A newer link supersedes older unused ones. Using the link sets the password and ends every earlier session; merely issuing it changes nothing.

Open the printed link (`<PUBLIC_ORIGIN>/auth/link#token=…`) in a browser: the application itself serves that page (and `<PUBLIC_ORIGIN>/login`; **[Approved, D-083]**), so no separate web service is needed. The page removes the token from the address bar when it loads, so a reload or a second tab needs a new link (run the command again). After the password is set the browser is signed in and `/login` shows the signed-in owner with a sign-out button. The pages and their assets carry their own `Content-Security-Policy`, `Referrer-Policy` and `Cache-Control` headers from the application (`SECURITY.md` §4.1); the reverse proxy must pass them through unchanged, must not inject scripts or inline styles, and must forward the original host and protocol so that `PUBLIC_ORIGIN` matches what the browser uses (the session cookie is `Secure`; browsers accept it over plain `http` only for `localhost`). Without a browser, `POST /api/v1/auth/link/redeem` with the token and the new password completes the same step (`API_SPECIFICATION.md` §4.2). See `SECURITY.md` §2.1 for the exchange.

The initial release uses local password login only; OIDC/Authentik follows after initial release. The app does not send password-reset e-mail. First-run setup and forgotten-password recovery use an owner-operated CLI command inside the app container to generate a single-use login link valid for 15 minutes. There is no “first visitor sets password” flow. **[Approved, D-036]**

## 5. Network and reverse proxy

Place app and database on a private Compose network. Publish only the app's HTTP listener to the reverse proxy or host as required by the operator; do not publish PostgreSQL to the LAN/WAN by default. TLS terminates at the operator-managed reverse proxy; the proxy forwards to the app over the trusted network. **[Approved, NFR-DEP-003]**

Configure the application with the precise trusted proxy list. It must not trust arbitrary `X-Forwarded-*` headers. The proxy must preserve the external host/protocol and support the web session cookie and MCP Streamable HTTP behavior. The web SPA and API are same-origin; no CORS configuration is needed. **[Approved, D-041, NFR-SEC-010]**

**[Approved, D-084]** Headers (`SECURITY.md` §4.3.2): the application sets the Content-Security-Policy, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Permissions-Policy`, `X-Content-Type-Options` and cache headers of every response itself; the operator does not configure them. The proxy owns TLS and `Strict-Transport-Security` (recommended `max-age=31536000; includeSubDomains`). The proxy may add headers but must not remove or rewrite the application's, must not inject scripts, styles or frames (the policy refuses them), and must not cache the HTML document (`Cache-Control: no-store`, a fresh nonce per response). The web application makes no request to a third-party origin; the only one the browser may contact is a video provider origin after an explicit click (D-016).

**Signing in at `http://localhost:3000` works in Chrome and Firefox but not in Safari (card t_6c4e5e57).** The session cookie is `__Host-noetelia_session` with `Secure; HttpOnly; SameSite=Lax; Path=/` (`apps/server/src/auth/http.ts`; the `__Host-` prefix requires `Secure`, `SECURITY.md` §4.3). Chrome and Firefox treat `http://localhost` as a trustworthy origin and store a `Secure` cookie from it; Safari (WebKit) is expected not to, so the cookie is never stored and the next request, `GET /api/v1/auth/session`, carries none and answers `401 unauthenticated`. Evidence on this server (`cookie-diag`, Linux, Node `fetch`, release candidate build): the login answers `200` with the `Set-Cookie` above; the session read with that cookie answers `200`; without any cookie it answers `401 unauthenticated`; with a well-formed cookie the server does not know it answers the same `401 unauthenticated`. The two 401s are deliberately identical (no oracle), so the status cannot tell "absent" from "rejected". Two separate observations can: (1) the sign-in page now reads the session once right after a successful login and, when it is not accepted, stops with "this browser did not keep the sign-in cookie" instead of looping to the sign-in page (`pages.test.ts`); a session that the server has just created is not rejected by the server, so that message means *absent*; (2) in Safari's Web Inspector, Storage › Cookies for `localhost` shows no `__Host-noetelia_session` after the `200` login (absent), whereas a present cookie with a `401` would mean rejected. **Disposition:** the cookie policy is unchanged (no downgrade). Open Noetelia over `https://` (the supported topology: a reverse proxy or a local TLS proxy such as `caddy` or `mkcert`, §5) when using Safari. A development-only exception that drops `Secure`/`__Host-` for `http://localhost` would be a security change and needs the owner's approval (D-084, D-086); none is implemented. Limit of this evidence: real Safari 27.2 on the Mac was not available to the implementer (Playwright WebKit cannot start on the build host: missing system libraries), so the Safari behaviour above is the documented WebKit behaviour and the page's own detection, not a recording; the owner's Web Inspector check in (2) confirms it in one step.

Private-network deployment is supported; downloaded native-client content remains usable offline without public exposure or a VPN. Synchronization still requires network reachability to the server. **[Approved, CON-004; FR-MOB-004/005; D-032]** Local password authentication is single-factor; D-036/R-017 recommend adding a second factor or OIDC before exposure beyond the private network. This does not add TOTP/passkeys to the approved scope. Private deployment is not a substitute for access control, patching, TLS on untrusted links, or safe backup handling.

## 6. Startup, migrations and health

Application startup applies versioned, forward-only migrations transactionally. A startup should not become ready until database connectivity succeeds and migrations are applied. CI tests migrations from an empty database and from the previous release schema/data. **[Approved, D-042; NFR-REL-002, NFR-DEP-006]**

- `/health/live`: process liveness only; it should not depend on database availability.
- `/health/ready`: database reachable and required migrations applied.
- Configure the app container health check against liveness and readiness; Compose ordering may wait for database health before app startup but must not treat a running PostgreSQL process alone as application readiness. **[Approved, D-048]**
- Logs are structured JSON to stdout with request IDs and automatic secret/content redaction. Audit records are separate append-only database records, retained indefinitely. **[Approved, D-048]**
- Optional authenticated Prometheus metrics are disabled by default. The application initiates no observability telemetry or outbound metrics calls. **[Approved, D-048]**

Exact container health-check intervals, timeouts, retry counts and startup grace period are **[Proposed]** implementation values and must tolerate database recovery without masking a persistently unhealthy service.

**Implemented behaviour (v0.1.0).** Startup order is: database reachable (retrying until `DATABASE_STARTUP_TIMEOUT_MS`) → pending migrations applied in one transaction → job queue started → HTTP listener opened. Any failure before the listener opens (unreachable database, failed or unrecognised migration, queue error) is logged and exits with status 1, so the application never serves with an unmigrated schema; `restart: unless-stopped` then retries. `/health/live` always answers `{"status":"ok"}`. `/health/ready` answers `200 {"status":"ready","checks":{"database":"ok","migrations":"current"}}`, or `503` with `database: "unreachable"` / `migrations: "pending" | "unrecognized" | "unchecked"`; details of a failure go to the log, never into the response, and the probe is read-only and bounded to 2 s. The container health check (`node dist/healthcheck.js`) requires both endpoints: interval 15 s, timeout 5 s, 4 retries, 60 s start period (Compose) — the `app` container turns healthy only after migrations succeeded. Logs are pino JSON on stdout; every response carries a server-generated `x-request-id` that appears as `reqId` on the request's log lines (client-supplied IDs are ignored), and credentials, tokens, cookies, connection strings and content fields are redacted (`apps/server/src/logger.ts`); request URLs are logged without their query string.

## 7. Backup and restore

Built-in backups run nightly: new media objects are first copied into a deduplicated content-addressed media pool, then the database dump and manifest are written (D-073); everything resides in the dedicated backup volume for pickup by external backup. Pool objects are removed only when no retained backup set references them; restore verifies every object's SHA-256 before start-up; live media GC uses a 7-day grace period. Retention is 7 daily, 4 weekly, 6 monthly. Target RPO is at most 24 hours; target RTO is at most 1 hour. Raw learning events are retained indefinitely except explicit purge. **[Approved, D-067; NFR-BAK-001]** A manifest alone does not back up attachment bytes: database and matching media must be recoverable together, including private source copies. **[Established, NFR-BAK-001]** The media-byte capture/pickup and consistency mechanism remains **[Open]**; the proposed workflow below must not be mistaken for an already-approved backup format.

Restore is an owner-operated CLI workflow (D-067). **[Proposed]** Restore database and corresponding media together, validate the restored database/migrations and media manifest, and avoid serving traffic until consistency checks pass. The documented recovery procedure should cover:

1. Stop or isolate the application to prevent writes during recovery.
2. Select a verified backup set and restore PostgreSQL data using the documented CLI.
3. Restore matching media files/manifest to the media volume.
4. Start the application in recovery/verification mode; check DB integrity, schema/migrations, and referenced media.
5. Resume service only after checks pass; record recovery time and backup timestamp.

The exact CLI command syntax and consistency-check procedure must be supplied by implementation; no command is invented here. The built-in backup and restore CLI is not implemented in v0.2.0; §7.1 is the manual procedure that stands in for it. CI must include an automated restore test, and the 0.8 hardening milestone includes a backup/restore drill. **[Approved, D-065, D-067; NFR-BAK-001, PRC-TEST-002]** Continuous WAL archiving is not part of this design and requires a later ADR. **[Approved, D-067]**

### 7.1 Operator backup and restore with the Compose volumes (v0.2.0)

**[Implemented, v0.2-12; procedure verified by `scripts/upgrade-verify.sh`]** The built-in nightly backup and the `restore` CLI (D-067, D-073) are not part of v0.2.0. Until they exist, this manual procedure is the supported way to take a backup before an upgrade and to recover from it. It stops the application, so the database dump and the media volume describe one moment (the media copy and the dump are not atomic otherwise: an upload published between them would be missing from one of the two). Replace `noetelia` by your Compose project name where it prefixes volumes.

```sh
# backup (application stopped; db stays up)
docker compose stop app
docker compose exec -T db pg_dump -U noetelia -Fc --no-owner noetelia > db.dump
docker run --rm --entrypoint tar -v noetelia_media:/m:ro -v "$PWD":/b postgres:18-alpine -C /m -cf /b/media.tar .
sha256sum db.dump media.tar > SHA256SUMS
docker compose start app

```

Restore needs **fresh volumes**: `pg_restore --exit-on-error` fails on a database that already holds the schema, and extracting the archive into a live media volume merges two states. The default project `noetelia` still owns the upgraded (or damaged) volumes on the same host, so restore under a second project name, which gets its own volumes, and keep the original untouched until the restored instance is accepted:

```sh
# verify the files first: sha256sum -c SHA256SUMS
export NOETELIA_IMAGE=ghcr.io/nicotm77/noetelia:0.1.0   # the release that MADE the backup, not the newer one (see below)
docker compose stop app                                  # frees the published port of the original project; volumes stay
R="-p noetelia-restore"                                  # new project name = new volumes (noetelia-restore_media, ...)
docker compose $R up -d --wait db && docker compose $R up --no-start app   # creates the volumes, starts nothing else
docker compose $R exec -T db pg_restore -U noetelia -d noetelia --no-owner --exit-on-error < db.dump
docker run --rm --entrypoint tar -v noetelia-restore_media:/m -v "$PWD":/b:ro postgres:18-alpine -C /m -xf /b/media.tar
docker compose $R up -d --wait                           # app: migrations, then readiness
```

To keep the default project name instead, remove the original volumes first with `docker compose down -v` (**this destroys the upgraded database, media and the generated database password for good**; run it only after `sha256sum -c SHA256SUMS` succeeded and you have a second copy of the backup), then run the same commands without `-p`/`$R` and with `noetelia_media`.

- **Restore the database and the media volume together, before the application starts.** A database restored without its media volume starts and is ready, but every media read answers `500 media_file_missing` (an audit entry is written once per file) and a verification of the content fails on the media bytes; nothing is served as if it were intact. Restoring the media volume after the application has started is not covered by the verification.
- A dump of a newer release does not start on the previous release's image: the image refuses a database whose migration history it does not know (§8). Restore a backup with the release that made it, then upgrade.
- The backup contains everything the owner sees, including media withdrawn by a purge that collection (`noetelia media gc`) has not removed yet, and any content purged after the backup was taken (D-085, O-6): restoring an old backup brings purged content back. Re-apply purges and run the collection after such a restore; the procedure for that is deferred to the backup card (BR-02 remainder).
- The backup holds password digests, session digests and the audit log. Treat `db.dump` and `media.tar` like the live data and keep them on separate storage.
- RPO and RTO of the built-in mechanism (D-067) are not claimed for this manual procedure; measure them for your volume.

## 8. Upgrade and rollback

### Application releases

Use the versioned GHCR image matching the intended release. Before upgrading, verify the release notes and supported source version, make/verify a backup, then deploy. Migrations are forward-only; rollback of application binaries is supported only when that release is compatible with the migrated schema. If a migration is not backward-compatible, recovery means restoring the matching pre-upgrade database and media backup, not merely restarting the old image. **[Approved, D-042, D-057, D-067; NFR-UPG-001]**

The accepted version source is the root `package.json`; app version, Git tag `vX.Y.Z`, image `X.Y.Z` and release record correspond. API and sync protocol have independent versioning. **[Approved, D-057]**

### Upgrading from 0.1.0 to 0.2.0

**[Implemented, v0.2-12; verified by `scripts/upgrade-verify.sh` and the CI job `Upgrade and recovery verification`]** 0.2.0 is the first release with a predecessor. The supported path is the in-place upgrade of a 0.1.0 deployment:

1. Back up as in §7.1 and keep the backup until the upgraded instance is accepted.
2. Set `NOETELIA_IMAGE` to the 0.2.0 image (and keep `compose.yaml`, which did not change between the two releases), then `docker compose pull app && docker compose up -d`. The application applies migrations `0004_knowledge` to `0009_search` in one transaction before it listens (`pg_trgm` is created by the search migration; the database user of the Compose deployment may create it). `/health/ready` is green when they are applied. In the verification the whole step took seconds on an empty-content database.
3. Nothing of 0.1.0 is rewritten: users, principals, sessions, login links, the audit log and the instance ID keep their IDs and values; the owner signs in with the existing password and existing sessions stay valid. Content is created through the new web UI or REST API; 0.1.0 has no content to convert.

**Reverse migration is not supported.** Migrations are forward-only (D-042). Starting the 0.1.0 image on a database that 0.2.0 has migrated is refused at start-up: it logs `corrupted migrations: previously executed migration 0004_knowledge is missing`, exits with status 1 before opening the HTTP listener, and the migration history is unchanged afterwards (verified by comparing `kysely_migration` before and after), so the 0.2.0 image can be started again on it. To return to 0.1.0, restore the pre-upgrade backup (database and media volume together) into fresh volumes as in §7.1 (under a second Compose project name, or after a deliberate `down -v`), with `NOETELIA_IMAGE` set to the 0.1.0 image, and start it there: everything created after the backup is lost by design. The restored database can be upgraded again with 0.2.0 (the supported forward fix).

### PostgreSQL major upgrade

PostgreSQL 18 is the selected major; later major upgrades require a documented, tested procedure. **[Approved, D-042; R-018]** At minimum the procedure must:

1. Identify supported source/target majors and PostgreSQL release notes; do not point a newer major image at an older major's data directory.
2. Verify a fresh database + media backup and a tested restore before change.
3. Test the upgrade against a representative copy, including extensions (`pg_trgm`), migrations, search indexes, job data, and application smoke checks.
4. Schedule a maintenance window, stop writers, perform the selected PostgreSQL-supported major-upgrade method (such as dump/restore or a separately validated upgrade tool), then run application migrations and integrity checks.
5. Validate health/readiness, search, authentication, representative content, sync/event replay, export jobs and backup generation before returning to service.
6. Retain the old data volume and pre-upgrade backup until acceptance; rollback by restoring the pre-upgrade database and media set together.

The exact migration mechanism, downtime estimate, compatibility matrix, and upgrade commands are **[Proposed]** and must be approved/tested for the actual source and target releases before use. Do not claim major-upgrade support merely from PostgreSQL image tags.

## 9. Resource sizing

Reference sizing is 2 CPU cores and 4 GB RAM for application plus PostgreSQL, for design volume of 5,000 articles, 50,000 sections, 30,000 objectives, 100,000 exercises, 20,000 sources, 50 GB media, up to 1,000 reviews/day, one user, five devices and five agent tokens. PDF export is on demand, one job at a time. **[Approved, D-066]**

Performance targets at design volume: p95 article load and answer submission <200 ms; search <300 ms; session start <1 s; typical one-day sync delta <2 s; initial content download without media <60 s on LAN. These are load-test targets, not a guarantee for every host; oversized export requests must be bounded by job time/memory limits. **[Approved, D-044, D-066; NFR-PERF-001…003]**

## 10. Open points for owner review

- **[Proposed]** Final environment-variable names/schema, volume mount paths, Compose health-check timings, and exact CLI command syntax must be set and documented with the implementation. (Database/logging variables, `/data/media` and `/data/backups` mount points and the health-check timings are set in §3, §4 and §6 as of v0.1.0; the remaining groups follow with their features.)
- **[Proposed]** Digest-pinning production images and separating/encrypting backup storage are recommended operator hardening but not prescribed by D-009/D-067.
- **[Proposed]** PostgreSQL major-upgrade mechanism and downtime/rollback details must be selected and tested for each supported upgrade path; D-042/R-018 require a procedure, not a specific mechanism.
- **[Proposed]** Capture every media object referenced by the nightly database dump, coordinate capture with garbage collection/purge, and verify those objects against the manifest before external pickup. **[Specified: v0.2-2]** Requirements the media design places on this mechanism (`MEDIA_STORAGE.md` §6.4): capture covers exactly the `live` copies of the dumped snapshot; capture and the claim phase of collection exclude each other (one advisory lock); the object listing and the dump should come from one exported snapshot, because copying before the dump leaves a gap for uploads published in between; purge and collection never touch backup sets or the pool. **[Approved, D-085] Backups and purge (O-6):** the backup retention is unchanged, so purged media can remain in backups for up to six months and can return if a backup taken before the purge is restored; the purge confirmation says so. The restore procedure after such a restore (re-applying purges, re-running collection) is deferred to the backup/restore mechanics card (BR-02 remainder). Exact media-byte packaging and consistency mechanics require review; the manifest alone is not disaster recovery.
- **[Proposed]** Backup set encryption, checksum/signature format, and external retention beyond the built-in volume remain operator choices; ensure owner review does not mistake the local backup volume for independent disaster recovery.

> **[Approved, D-077]** File controls: raster re-encoding; SVG sanitization; PDFs download-only; video/audio played via media elements with validated type; `nosniff` and sandboxing CSP on all media; authenticated uploads. Optional ClamAV sidecar (Compose profile, default off; quarantine-until-scanned when enabled). Without scanner: documented ASVS exception with these compensating controls. Revert remains per change (no bulk revert).
