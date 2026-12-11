# Media storage and purge safeguards

> **Status:** Draft — owner approval required (specification card v0.2-2, issue #33, D-079). Every technical choice below is a **proposal until the owner approves the specification PR**; the approved inputs it builds on (D-016, D-048, D-053, D-073, D-076, D-077) are quoted, not reopened. Machine-readable constants: [`spec/openapi/media-policy.json`](../spec/openapi/media-policy.json); conformance vectors: [`spec/vectors/media/lifecycle.json`](../spec/vectors/media/lifecycle.json); executable reference model and tests: `packages/contract-tests/src/media-reference.ts`, `media-contract.test.ts`.
> **Last updated:** 2026-12-11

**Owns:** upload and decoded-size bounds, the media type policy, the stored-copy model (identity, states, finalization, expiry, crash recovery), references from retained revisions, collection and its reconciliation with purge, private serving, media audit entries and the contract outcomes of media failures.

**Does not own:** the media endpoints' paths and representations (generated OpenAPI), backup mechanics (`DEPLOYMENT.md` §7, D-073), the sync protocol (`OFFLINE_SYNC_PROTOCOL.md`), the application-wide header profile SEC-P4 (`SECURITY.md`), image/SVG/MP4 library choices (D-079 BR-23) and the optional malware scanner (D-077). **Requirements in scope:** NFR-SEC-006, NFR-BAK-001, FR-KB (media), FR-REV-*, SEC-C05, SEC-C14. **Constraint:** no embedded AI (CON-001); nothing here adds a service or a dependency.

Statements are labelled as in `README.md` §1. **[Specified: v0.2-2]** marks exact detail completed by this card, binding only once the owner approves the specification PR; **O-n** marks a decision requested from the owner (§11).

## 1. Principles and invariants

**[Approved, D-016/D-053/D-073/D-077]** Files are immutable, SHA-256 identified, kept on a persistent volume behind a storage interface, with metadata in PostgreSQL. A file is collected only when no retained revision references it, after a grace period, on owner trigger. Purge is interactive-owner only and removes orphaned media. Live collection and backups are separate (D-073).

**[Specified: v0.2-2]** The design guarantees these invariants. The reference model checks I1–I6 after every step of every explored interleaving and crash point, and I7 at quiescence (§10).

| ID | Invariant |
|---|---|
| I1 | A published (`live`) media record always has its bytes. Nothing publishes a record before its bytes are durable, and nothing removes the bytes of a `live` record. |
| I2 | A cleanup unlinks only the files of the one copy it has claimed, and only while that copy is `retiring`. A stale or late cleaner cannot touch any other copy. |
| I3 | An upload whose pending lifetime has expired cannot publish a record. |
| I4 | A media ID names exactly one stored copy. IDs are minted by the server once, never derived from content or client input, and never reused. |
| I5 | A reference from a retained revision (including trash) exists only to a `live` copy, and a referenced copy is never marked unreferenced. |
| I6 | At most one `live` copy exists per (content hash, visibility). |
| I7 | After recovery no `pending` or `retiring` row and no file without a matching `live` or `withdrawn` row remains. |

## 2. Upload bounds and type policy

### 2.1 Types, limits and processing

**[Specified: v0.2-2]** The allow-list is that of D-016 and `API_SPECIFICATION.md` §8.5.1; a type not listed is `415`. The declared `Content-Type` must agree with the sniffed content. The **stored** bytes are what the server produced (re-encoded raster, sanitized SVG), and the SHA-256 is computed over those stored bytes, not over the upload. Byte limits are adjustable defaults that an operator may lower or raise up to the ceiling of `2147483648` bytes (2 GiB); they are the values of `x-noetelia-max-body-bytes` in the generated OpenAPI.

| Type | Kind | Upload limit (bytes) | Decoded or parsed bounds | Verification and processing | Served |
|---|---|---|---|---|---|
| `image/png` | raster | 26214400 | `max_pixels` 40000000, `max_side` 16384 | Signature `89 50 4E 47 0D 0A 1A 0A`; decode, strip ancillary metadata (EXIF/GPS and similar), re-encode; renditions (§2.4) | inline |
| `image/jpeg` | raster | 26214400 | `max_pixels` 40000000, `max_side` 16384 | Signature `FF D8 FF`; decode, strip EXIF/GPS/XMP and embedded thumbnails, convert to sRGB, re-encode | inline |
| `image/webp` | raster | 26214400 | `max_pixels` 40000000, `max_side` 16384, `max_frames` 300, `max_total_pixels` 200000000 | `RIFF….WEBP`; decode all frames, strip metadata, re-encode | inline |
| `image/gif` | raster | 26214400 | `max_pixels` 40000000, `max_side` 16384, `max_frames` 300, `max_total_pixels` 200000000 | `GIF87a`/`GIF89a`; decode all frames, drop comment and application extensions, re-encode | inline |
| `image/svg+xml` | vector | 2097152 | `max_elements` 100000, `max_depth` 64, `max_rendition_side` 4096 | XML parse with DTDs, external entities and entity expansion disabled; root element `svg` in the SVG namespace; **allow-list** sanitizer (no script, no `foreignObject`, no event handlers, no external or non-fragment references, no `style` `url()`); the sanitized output is parsed and checked again; generated PNG rendition with the network disabled | inline, sandboxed |
| `video/mp4` | video | 536870912 | `max_duration_seconds` 21600, `max_tracks` 16, `max_boxes` 200000, `max_box_depth` 16 | `ftyp` brand in {`isom`, `iso2`, `mp41`, `mp42`, `avc1`}; read-only box parse within the bounds; H.264 video and AAC audio tracks only; no re-encoding | inline |
| `audio/mp4` | audio | 134217728 | `max_duration_seconds` 43200, `max_tracks` 16, `max_boxes` 200000, `max_box_depth` 16 | `ftyp` brand `M4A ` or `mp42`; AAC audio track only, no video track; no re-encoding | inline |
| `application/pdf` | document | 104857600 | none (never rendered or parsed beyond the signature check) | `%PDF-1.` or `%PDF-2.` within the first 1024 bytes and `%%EOF` within the last 1024 bytes; stored byte for byte; private source copy only | **attachment** |

Rules for every type: the first matching signature wins and must equal the declared type (a polyglot that satisfies a second signature is stored only in the re-encoded or sanitized form, which cannot carry the second format); an empty body is `400` (item `required`); a body that fails its check is `400` (item `invalid_format`); trailing bytes after the end of an image are discarded by re-encoding; PDF bytes are never inspected for active content, so the PDF row is not a malware claim (§2.5).

### 2.2 Size bounds and their outcomes

Three bounds apply to every upload, each enforced before the expensive step, each answered `413 payload_too_large` with the non-retryable member `limit` naming the bound (`API_SPECIFICATION.md` §8.1):

- **Byte bound** (`limit`: `bytes`): the per-type upload limit. A declared `Content-Length` above it is refused before the body is read; otherwise streamed bytes are counted and the connection is closed when the limit is crossed (§8.5.1, unchanged).
- **Decoded bound** (`limit`: `decoded`): the decoded or parsed bounds of the table. Dimensions, frame, element and box counts are read from headers first and refused before allocation; decoders also run with the same bounds as hard limits, so a lying header cannot exceed them. A decoded 8-bit RGBA frame at `max_pixels` is 160 MB, which is why raster processing uses a single slot (§2.3) on the D-066 reference hardware.
- **Processing budget** (`limit`: `processing_budget`): decoding, re-encoding, sanitizing and rendition together must finish within `processing_budget_seconds`; the work is aborted and nothing is stored.

### 2.3 Request bounds

**[Specified: v0.2-2]** These constants bound the time and concurrency of uploads (`spec/openapi/media-policy.json`).

| Key | Default | Meaning and outcome |
|---|---|---|
| `pending_ttl_seconds` | 1800 | Lifetime of a pending (unpublished) copy; after it the copy can never be published (§4.3). |
| `upload_request_deadline_seconds` | 1200 | Total time allowed for receiving and processing one upload; must stay below `pending_ttl_seconds`. Exceeded: `408` `upload_timeout` (retryable). |
| `upload_idle_timeout_seconds` | 30 | Longest silence on the body stream. Exceeded: `408` `upload_timeout`, connection closed. |
| `processing_budget_seconds` | 60 | See §2.2. |
| `sweep_margin_seconds` | 300 | Extra time after expiry before recovery claims an abandoned pending copy. |
| `claim_lease_seconds` | 600 | Lifetime of a cleanup claim; an older claim is re-claimable (§5.2). Must exceed the processing budget. |
| `gc_grace_seconds` | 604800 | Seven days (D-073): minimum age before an unreferenced or withdrawn copy may be collected. |
| `gc_grace_min_seconds` | 86400 | Lowest value an operator may configure; not below the 24-hour `Idempotency-Key` retention, so a replayed upload never names a collected copy. |
| `max_in_flight_uploads_per_principal` | 2 | Concurrent uploads per principal. Exceeded: `429` `rate_limited` with `Retry-After`. |
| `max_in_flight_uploads_total` | 4 | Concurrent uploads in total (same outcome). |
| `processing_slots` | 1 | Concurrent decode/re-encode/sanitize jobs; further uploads wait inside their deadline. |
| `free_space_reserve_bytes` | 1073741824 | A reservation is refused with `503` `unavailable` when free space on the media volume is below this value plus the declared length. |

### 2.4 Renditions

Raster images and the PNG rendition of an SVG get responsive renditions at widths 320, 640, 1280 and 2560 pixels, never upscaled and never wider than the stored image. A rendition belongs to the media ID: it is created before publication, listed in the row (§3.1), served through the same read operation and removed by the same claim. No rendition exists for audio, video or PDF.

### 2.5 Scanner hook and residual risks

**[Approved, D-077]** The optional ClamAV sidecar keeps new files quarantined until scanned. **[Specified: v0.2-2]** The quarantine is the `pending` state: the scan happens between processing and publication, inside the pending lifetime. A detection, a scan failure or a scanner timeout stops the upload (fail closed; the file is never published; a detection answers `400` with item `domain_rule`, an unreachable scanner `503` `unavailable`) and the pending copy is discarded. Without the scanner the documented ASVS exception of D-077 applies.

Residual risks, stated rather than hidden: MP4/M4A metadata (for example location atoms) is not removed because those files are not re-encoded (O-8); a PDF is stored unchanged and is safe only because it is download-only and private (§8); the sanitizer and the decoders are third-party code chosen at implementation (BR-23).

## 3. Storage model

### 3.1 Tables and files

**[Specified: v0.2-2]** (logical names, `DATA_MODEL.md` §2). The media volume is `/data/media` (`DEPLOYMENT.md` §3).

| Table | Columns (essential) |
|---|---|
| `media` | `id` (UUIDv7; **the copy ID**, §3.2), `state` (`pending` \| `live` \| `withdrawn` \| `retiring`, §4.1), `visibility`, `content_hash` (SHA-256 of the stored bytes; null until processed), `media_type`, `byte_size`, `renditions` (file names and sizes), `created_at`, `created_by` (principal), `expires_at` (pending only), `published_at`, `unreferenced_since`, `withdrawn_at`, `claim_token`, `claim_expires_at`, `missing_since` |
| `media_reference` | `media_id` → `media(id)` **ON DELETE RESTRICT**, `owner_type`, `owner_id`, `revision_id`; primary key over all four. One row per (media, retained revision) that references it. |

Constraints and indexes: a partial unique index on `(content_hash, visibility) WHERE state = 'live'`; indexes on `(state, expires_at)`, `(state, unreferenced_since)` and `(state, withdrawn_at)` for the sweeps. The application writes `unreferenced_since` as null whenever a reference row exists (invariant I5; a constraint trigger may enforce it as defence in depth).

Files: `incoming/<id>.part` while receiving; `objects/<hash[0:2]>/<hash>-<id>` for the stored bytes and `objects/<hash[0:2]>/<hash>-<id>.r<width>` for renditions. A path is built **only** from the server-minted UUIDv7 and the lowercase hexadecimal hash; both are validated by pattern before any file-system call, so a supplied name, path or type never chooses a location (SEC-C05). The volume is mounted without execute permission (recommended for `DEPLOYMENT.md` §3), is not under any served directory and is read by the application process only.

### 3.2 Copy IDs and same-hash coordination — evaluation

The hazard: an unlink and a publication are not one transaction. If a collector decides that the file of hash H is unreferenced and an upload of the same bytes then reuses that file, a late unlink destroys the bytes of a record that is already published. The options evaluated:

| Option | Mechanism | Verdict |
|---|---|---|
| A | One record and one file per upload, no sharing; `content_hash` not unique | Correct and simplest; no same-hash coordination at all. Cost: repeated uploads of one file are stored repeatedly (the backup pool still deduplicates, D-073). Fallback if O-3 is declined. |
| B | One file per hash (`objects/<hash>`), reference counts or locks decide removal | **Rejected.** The unlink cannot be made atomic with the database commit; a collector that decided before a re-upload can unlink after it. The reference model's mutant `hash-addressed` loses a published record's bytes in the explored schedules. |
| C | **Recommended.** One file per copy ID (`<hash>-<id>`); a re-upload adopts a `live` copy of the same hash or publishes a **new** copy; every transition is one conditional `UPDATE` on that row; a unique index allows one `live` copy per (hash, visibility) | Chosen. A cleaner holding an old claim can only name its own ID, whose files no other copy shares. |
| D | Option B plus a per-hash advisory lock held across the unlink | Rejected: the lock would span file I/O; if the holder dies, the lock and the in-flight unlink are lost separately, and a stale cleaner can still act after the lease is lost. |

Why C closes the hole: a `retiring` copy never becomes `live` again; a re-upload that finds only a `retiring` copy of its hash publishes a new copy with a new ID and a new file; the collector unlinks the files named by its claimed ID only. Concurrent uploads of identical bytes race on the unique `live` index: one publishes, the other fails the index, looks up again, adopts the winner and discards its own pending copy (vector `concurrent-same-hash-uploads-share-one-live-copy`). **Adoption** is one conditional `UPDATE … SET unreferenced_since = now WHERE id = $copy AND state = 'live'` (applied only if the copy is currently unreferenced): it restarts the grace clock, so a concurrent collector either claimed first (the update matches no row and the uploader publishes a new copy) or finds the copy no longer eligible. A `withdrawn` copy is never adopted (§6.3). Adoption leaves the upload response identical to a fresh upload; sharing is observable only as an equal `id`. An `Idempotency-Key` replay of a recorded upload returns the recorded ID.

## 4. Lifecycle

### 4.1 States and transitions

| State | Meaning | Visible to `media.read` |
|---|---|---|
| `pending` | Reserved; bytes are being received, processed or moved; not referenced, not servable. Has `expires_at`. | No (404) |
| `live` | Published; bytes durable; may be referenced and served. | Yes |
| `withdrawn` | Logically removed by purge: not served, not adoptable, not referenceable; physically removed by collection after the grace period. | No (404) |
| `retiring` | Claimed by exactly one cleaner (claim token, lease); its files are being unlinked. Terminal: the row is deleted afterwards. | No (404) |

Transitions (also in `spec/openapi/media-policy.json`). Each is a single conditional `UPDATE` evaluated against the database clock, so a lost race matches zero rows instead of failing halfway:

| From → to | By | Guard |
|---|---|---|
| none → `pending` | upload | fresh server-minted ID; **the row is committed before any byte is written** |
| `pending` → `live` | upload | `state = 'pending'` and `expires_at` > clock and the unique `live` index admits it |
| `pending` → `retiring` | upload (own row, after a failure) or recovery | `state = 'pending'`; recovery additionally requires `expires_at + sweep_margin_seconds` < clock |
| `live` → `withdrawn` | purge | `state = 'live'` and no `media_reference` row remains after the purged revisions' rows are deleted |
| `live` → `retiring` | collection | `state = 'live'` and `unreferenced_since` ≤ clock − `gc_grace_seconds` and no reference row |
| `withdrawn` → `retiring` | collection | `withdrawn_at` ≤ clock − `gc_grace_seconds` (or the owner chose the expedited disposition, O-2) |
| `retiring` → deleted | the claimant, or recovery after the lease | claim token matches; re-claiming after `claim_expires_at` issues a new token |

### 4.2 Upload protocol

1. **Admit.** Authenticate and authorize (`knowledge:write` + `knowledge:read`; session or agent), check type, declared length, in-flight limits and free space (§2.3).
2. **Reserve (T1).** Insert the `pending` row with a fresh UUIDv7 and `expires_at = clock + pending_ttl_seconds`; commit.
3. **Receive.** Stream into `incoming/<id>.part`, counting bytes and enforcing the idle timeout and the request deadline; verify the signature; process within the slot and the budget; compute the SHA-256 of the stored bytes. Scan here if the scanner is enabled. Flush and `fsync` files and directories.
4. **Record (T2).** `UPDATE … SET content_hash, byte_size, media_type, renditions WHERE id = $id AND state = 'pending' AND expires_at > clock`. Zero rows: go to step 8 with `upload_expired`. The hash is recorded **before** the files move, so a crash leaves a row that names every path it might own.
5. **Move.** Atomically rename into `objects/…/<hash>-<id>` (and renditions).
6. **Look up and adopt.** Find a `live` copy with the same (hash, visibility); if one exists, adopt it (§3.2) and go to step 8 with that ID as the result.
7. **Publish (T3).** `UPDATE … SET state = 'live', published_at = now, unreferenced_since = now WHERE id = $id AND state = 'pending' AND expires_at > clock`. Zero rows: `upload_expired`, step 8. A unique-index violation (same-hash race lost): back to step 6.
8. **Discard the own copy (failure or adoption).** Claim the own row (`pending` → `retiring`, conditional); the claimant unlinks the incoming file, the object file and the renditions **named by that row**, then deletes the row. If the claim matches no row, recovery holds it and finishes it.
9. **Respond.** `201`, `Location`, `ETag`, unchanged from §8.5.1; the result is recorded for `Idempotency-Key` only on success.

### 4.3 Expiry and conditional finalization

The pending lifetime is a hard stop, not a hint: a copy has `pending_ttl_seconds` (1800) from reservation to publication and there is no extension. Steps 4 and 7 re-check `expires_at` against the **database** clock inside the conditional `UPDATE` (never the application clock, never a value read earlier), so an uploader that was paused, rescheduled or slowed cannot publish after expiry even if it still holds every byte; it receives `409` `upload_expired` and may repeat the whole upload. `upload_request_deadline_seconds` (1200) lies well inside the lifetime, so a healthy upload never meets the hard stop. Recovery claims an abandoned pending copy only after `expires_at + sweep_margin_seconds`; if the uploader resumes in that window the conditional publication still fails, and if it resumes later its row is gone (vector `sweep-claims-abandoned-upload-then-publication-fails`).

## 5. Crash recovery

### 5.1 Crash points

| Crash after | Left behind | Recovery |
|---|---|---|
| T1, before any byte | `pending` row | Claimed after expiry plus margin; nothing to unlink; row deleted |
| Receiving or processing | row + `incoming/<id>.part` | Same; the incoming file of that ID is unlinked |
| T2 or the move | row with hash + incoming and/or object file | Same; the exact paths derive from the row |
| Publication, before the response | `live` row with bytes | Valid published copy with `unreferenced_since` = `published_at`; an `Idempotency-Key` retry returns it, otherwise it ages out unreferenced |
| Claim, before or during unlink | `retiring` row, files partly gone | After `claim_expires_at` recovery re-claims with a new token and unlinks idempotently (a missing file is success) |
| Unlink, before row deletion | `retiring` row, no files | Same |
| A paused uploader moves its file after recovery deleted its row | file without a row | Orphan-file sweep (§5.2) |

### 5.2 Recovery jobs

System jobs on the existing queue (D-076), at startup and every 15 minutes. They need no owner trigger because they remove only copies that were never published or are already claimed:

1. **Pending sweep.** Claim `pending` rows with `expires_at + sweep_margin_seconds` < clock; re-claim `retiring` rows with `claim_expires_at` < clock (new token). Unlink the files named by each claimed row (derived from its ID and hash, never by scanning for a hash), then delete the row. A late claimant that still holds an old token may repeat the unlink of the **same ID's** files, which is harmless, and cannot delete the row (token mismatch).
2. **Orphan-file sweep.** A file whose ID has no row at all can never be published (IDs are never reused and a row is always committed before its first file), so it is unlinked once older than twice `pending_ttl_seconds` (margin for clock and mount skew). Only files matching the naming pattern of §3.1 are considered.
3. A run that claimed anything writes one `media.sweep.run` audit entry (§9).

The conformance vectors `crash-mid-unlink-is-recovered`, `crash-before-publication-leaves-a-recoverable-pending-row` and `paused-uploader-leaves-rowless-file-that-is-swept` pin these outcomes.

## 6. References, collection and purge

### 6.1 References from every retained revision, including trash

**[Specified: v0.2-2]** A media ID is *referenced* while at least one `media_reference` row names it. The rows are derived from each revision snapshot **in the revision's own transaction**, in the one shared revision writer (CON-009; REST and MCP cannot bypass it): the media IDs of `image`, `audio` and `video` directives in section bodies, `source.private_copy_media_id`, and every later snapshot member typed as a media ID (exercise and objective definitions register theirs when specified; a test enumerates the snapshot schemas so an unregistered media member fails the build).

- A reference row is created with its revision and removed only when that revision is removed. Revisions are retained indefinitely except by explicit purge (D-052/D-053), so **a media file used by any old revision stays referenced and servable for historical rendering**, even after the current text no longer uses it (`SECURITY.md` §5: "Old revision remains renderable after replacement and ordinary collection").
- **Trash is retained history.** Soft deletion keeps every revision and every reference row; restore needs nothing from media. Media used only by trashed content is therefore not collectable until that content is purged.
- A save never creates a reference to a media that is not `live`. The saving transaction first locks the referenced media rows in ID order (`SELECT … ORDER BY id FOR UPDATE`), then runs `UPDATE media SET unreferenced_since = NULL WHERE id = ANY($ids) AND state = 'live' RETURNING id` and compares the returned set with the requested one. This is the same row lock the collector needs (§6.2). A save may **keep** a reference its predecessor already had even if that copy's file is missing (§8.2), but may not add one.
- Exports resolve media through the same table; private source copies are excluded from exports by their reference kind (D-044) and never appear as export assets, even when referenced historically.

### 6.2 Collection of unreferenced copies

**[Approved, D-016/D-073]** Unreferenced media is collected after a seven-day grace period, on owner trigger. **[Specified: v0.2-2]** (O-1):

- *Eligibility* is a property of the row: `state = 'live'`, no reference row and `unreferenced_since` ≤ clock − `gc_grace_seconds`; or `state = 'withdrawn'` with `withdrawn_at` ≤ clock − `gc_grace_seconds`. The grace period starts when the last reference disappears (or at publication, for a copy never referenced) and **restarts** on adoption. Any new reference clears `unreferenced_since`.
- *Execution* is the owner's trigger: the host CLI command `noetelia media gc` (with `--dry-run`, listing counts and bytes; the CLI is the owner trigger available in v0.2.0), later also an interactive-`admin` web action and, as with trash auto-emptying (D-076), an owner-enabled schedule that is **off by default**. Agents and devices can neither trigger nor configure it. A run claims copies in batches of at most 100, each claim a separate conditional `UPDATE` that sets `retiring`, a fresh token and a lease; it unlinks, deletes the row and writes one `media.gc.run` audit entry (counts and bytes only). An interrupted run is finished by recovery (§5.2).
- *Race with a reference.* Writers and the collector serialize on the **media row**: a saving transaction locks and updates it first (§6.1); the claim `UPDATE` requires `unreferenced_since` to qualify, so whichever commits first wins. A writer that loses sees zero returned rows and the save fails `409` `attachment_unavailable` (reason `retired`); a claim that loses finds the copy not eligible. The claim also requires that no reference row exists, as a second guard, but correctness does not depend on that subquery (a concurrent insert is invisible to it in READ COMMITTED), which is why writers always touch the row first. The mutant `ref-no-touch` demonstrates the failure when they do not.
- *Race with a re-upload.* §3.2; vectors `stale-cleanup-cannot-unlink-a-reuploaded-copy`, `revival-before-claim-restarts-the-grace-period` and `adoption-loses-race-with-claim-and-publishes-a-new-copy`.
- *Skip rule.* The claim phase does not run while a backup capture holds the media-capture advisory lock (§6.4); the run reports `skipped: backup_running` and may be repeated.

### 6.3 Purge and the seven-day grace period

D-053 says purge removes content, revisions, learning events and **orphaned media**; D-016 and D-073 say media is physically removed only after a grace period, on owner trigger. **[Specified: v0.2-2]** reconciliation (O-1, O-2): purge performs the **logical removal**, collection the **physical removal**, and both clocks are explicit.

1. In the purge transaction (interactive `admin`, `trash.purge`; or the owner-configured auto-empty job, D-076) the purged revisions' `media_reference` rows are deleted. For each media they named, the row is locked; if **no reference remains**, the copy moves `live` → `withdrawn` (`withdrawn_at` = clock). A copy that another retained revision still references stays `live`, untouched.
2. From that commit the withdrawn copy is **not served** (`media.read` answers 404), cannot be referenced and is **not adopted**: a later upload of identical bytes publishes a new copy with a new ID (vector `withdrawn-copy-is-not-revived-by-a-reupload`). The purged content is gone for every API consumer, which is what the rights and sensitive-data use cases of D-053 need.
3. The bytes are unlinked by the first owner-triggered collection after `withdrawn_at + gc_grace_seconds`. The purge audit entry (D-076) records `withdrawn_count`; the purge confirmation shown to the owner states that the files remain on the volume until then.
4. **Expedited disposition (O-2).** For the case where the owner must remove the bytes sooner (rights or sensitive data), the proposal is an explicit choice on the purge confirmation: `grace` (default; D-016 as approved) or `expedite`, which makes the purged copies eligible at the purge time so that the next collection removes them. It uses the same claim protocol and is no less safe. It departs from the grace period of D-016 for the media orphaned by that purge, so it needs the owner's explicit approval; this card does not add the option to the REST contract.
5. **Sync.** A purge must emit an ID-only media tombstone with the content tombstone so that copies downloaded to devices are dropped (D-053); the logical removal time, not the unlink time, is the tombstone time. The wire form belongs to the sync contract (O-7).

### 6.4 Backups are separate

**[Approved, D-073]** Live collection and the backup pool are independent. Purge, withdrawal, collection and the recovery jobs never read, modify or delete a backup set or a pool object; the pool is trimmed only by its own retention (7 daily / 4 weekly / 6 monthly). Consequences, stated for the owner: bytes removed from the live volume remain in backups until the last set that references them expires, up to six months, and restoring a backup older than a purge restores that content; neither is changed by this card (O-6). Requirements this design places on the backup mechanics (owned by `DEPLOYMENT.md` §7):

- Capture covers exactly the `live` copies (and their renditions) of the database snapshot it dumps; `pending`, `withdrawn` and `retiring` rows carry no capture duty, and restore deletes them (a restored `withdrawn` row goes straight to collection).
- Capture and the claim phase of collection exclude each other with one advisory lock, so a copy cannot be claimed between listing and copying.
- D-073 copies the pool objects before the dump; a copy published between those two steps is in the dump but not in the pool. The listing and the dump should come from one exported snapshot. This is an observation for the backup card, not decided here.

## 7. Outcomes for contract review

**[Specified: v0.2-2]** Registry additions (`spec/openapi/rest-conventions.json`, `API_SPECIFICATION.md` §8.2): `attachment_unavailable` (409, category `conflict`, not retryable), `upload_expired` (409, `conflict`, retryable), `upload_timeout` (408, `transient`, retryable) and `media_file_missing` (500, `transient`, not retryable). `408` joins the `transient` category; MCP maps the same codes (D-054). New error members: `attachments` (a list of `{ id, reason }`, `reason` one of `not_published`, `retired`, `file_missing`) and `limit` (`bytes`, `decoded`, `processing_budget`). The table is `outcomes` in `spec/openapi/media-policy.json`; `content.write` stands for any operation that saves a revision referencing media (`article.update`, `section.update`, `source.update`, `revision.revert`, …).

| Outcome id | Operation | Situation | Status / code | Retry |
|---|---|---|---|---|
| `upload-over-byte-limit` | `media.upload` | Body above the per-type byte limit | 413 `payload_too_large`, `limit` `bytes` | No |
| `upload-over-decoded-limit` | `media.upload` | Within the byte limit, above a decoded bound | 413 `payload_too_large`, `limit` `decoded` | No |
| `upload-over-processing-budget` | `media.upload` | Processing exceeded `processing_budget_seconds` | 413 `payload_too_large`, `limit` `processing_budget` | No |
| `upload-type-not-allowed` | `media.upload` | Type not on the allow-list, with parameters, or missing | 415 `unsupported_media_type` | No |
| `upload-content-mismatch` | `media.upload` | Sniffed content does not match or fails verification | 400 `invalid_request`, item `invalid_format` | No |
| `upload-empty-body` | `media.upload` | Empty body | 400 `invalid_request`, item `required` | No |
| `upload-stalled` | `media.upload` | Idle timeout or request deadline passed | 408 `upload_timeout`, connection closed | Yes, repeat the upload |
| `upload-expired-before-publication` | `media.upload` | Pending lifetime ended before publication (§4.3) | 409 `upload_expired` | Yes, repeat the upload |
| `upload-slots-exhausted` | `media.upload` | In-flight limits reached | 429 `rate_limited`, `Retry-After` | Yes |
| `upload-storage-low` | `media.upload` | Free space below the reserve | 503 `unavailable` | Yes, after the operator acts |
| `upload-scanner-unavailable` | `media.upload` | Scanner enabled and unreachable (fail closed) | 503 `unavailable` | Yes |
| `reference-unknown-id` | `content.write` | A referenced media ID does not exist (never existed, or already collected) | 400 `invalid_request`, item `invalid_reference` at the member's path | No |
| `reference-not-published` | `content.write` | The media exists but is `pending` | 409 `attachment_unavailable`, reason `not_published` | No; wait for the upload or upload again |
| `reference-retired` | `content.write` | The media is `withdrawn` or `retiring`, or was claimed between the client's read and the commit — the **stale** outcome | 409 `attachment_unavailable`, reason `retired` | No; upload again and reference the new ID |
| `reference-file-missing` | `content.write` | A new reference to a copy whose file is missing (§8.2) | 409 `attachment_unavailable`, reason `file_missing` | No |
| `read-not-visible` | `media.read` | `pending`, `withdrawn`, `retiring`, collected or unknown | 404 `not_found` (identical for all) | No |
| `read-file-missing` | `media.read` | A `live` record whose file is absent or fails the integrity check (§8.2) | 500 `media_file_missing` | No; the owner restores from backup |
| `read-not-modified` | `media.read` | `If-None-Match` matches | 304 | — |

A content write that fails with `attachment_unavailable` leaves nothing saved and lists **all** unusable media at once in `attachments`. Because `retiring` is terminal, a client never retries the same write against the same ID and expects success; the new ID is the remedy.

## 8. Private serving

### 8.1 Rules

**[Approved, D-016/D-077]; [Specified: v0.2-2]** for the header values.

- Every read is authenticated and authorized per request (`media.read`: `knowledge:read`; session, device, agent). There is **no anonymous URL, no signed or expiring URL, no directory listing and no static file route**; the web server does not serve the media volume. A media ID is an identifier, not a capability: knowing it grants nothing.
- Only `live` copies are served. The `Content-Type` is the stored type, never the request's. A client file name does not exist (the upload carries none), so the `Content-Disposition` file name is the constant `media-<id>`.
- Every media response carries the headers of `response_headers.every_media_response`: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer` and `Cache-Control: private, no-cache`, with the strong SHA-256 `ETag` of §8.5.1. `application/pdf` additionally carries `Content-Disposition: attachment` and is never rendered inline. SVG is served only in its sanitized form under the same sandboxing policy, so direct navigation cannot run it as site content. Byte ranges are unchanged: not offered in v1.
- How the application UI embeds media (`img-src`, `media-src`, framing) is part of SEC-P4 and stays there; this section fixes only what media responses themselves send.
- Private source copies are served only through the same authenticated read, are excluded from exports, are never inlined by the renderer, and are included in backups (D-073).

### 8.2 Missing or corrupt files

Existence and size of the file are checked on every read (`stat`). A full hash check is not done on the read path (cost) but by backup capture (D-073 verifies every pool object) and by an owner-run verification command. A `live` record whose file is absent, or whose size or hash disagrees, is never served: the read answers `500` `media_file_missing` with no path or hash in the body; `missing_since` is set once (conditional update) with one `media.integrity.failed` audit entry; the row is **not** deleted and collection never "heals" it. A save may keep existing references to it (so history and revert still work) but may not add one (`attachment_unavailable`, reason `file_missing`). The remedy is restoring the bytes from a backup (D-073 restore verification), after which the verification command clears `missing_since`.

## 9. Metadata-only audit and logs

**[Approved, D-048/D-076]; [Specified: v0.2-2]** for the entries. Audit rows hold identifiers and scalar metadata only. They have no foreign key to media or revisions (`DATA_MODEL.md` §9), so purge and collection leave them intact.

| Action | When | Metadata (scalars) |
|---|---|---|
| `media.uploaded` | A copy is published, or an upload adopts a live copy | `media_type`, `byte_size`, `deduplicated`; entity = the media ID |
| `media.upload.rejected` | An upload is refused after authentication | `reason` (a registry code or outcome id), `limit` where applicable, `media_type` (the declared type, if allow-listed). **Throttled:** at most one entry per principal and reason per hour, so a hostile caller cannot grow the append-only table |
| `media.gc.run` | Each owner-triggered or scheduled collection | `trigger` (`cli`, `schedule`, `admin`), `count`, `bytes`, `grace_seconds` |
| `media.sweep.run` | A recovery run that claimed anything | `count`, `bytes` |
| `media.integrity.failed` | First detection of a missing or corrupt file | `reason` (`missing`, `size_mismatch`, `hash_mismatch`); entity = the media ID |

The purge entry of D-076 gains the scalar `withdrawn_count`. Reads are not audited. **Never recorded**, in the audit or in operational logs: the content hash (after a rights-motivated purge a retained hash would still fingerprint the exact file), bytes or excerpts, alt text, caption, attribution or licence text, image/audio/video metadata, storage paths, client-supplied names (none exist) and source URLs. Operational logs carry the media ID, the state and the outcome only. After a purge, audit entries that name a purged media ID remain; the reference is marked `purged` as D-076 requires, without any content.

## 10. Verification

- **Reference model and exhaustive exploration** (`media-reference.ts`, run by `media-contract.test.ts`): uploaders, a content writer, a purger, the collector, recovery and a clock are modelled as steps; every database transaction and every file operation is one atomic step. The tests explore **all interleavings and all crash points** of four scenarios (two same-hash uploads with recovery and expiry; a re-upload racing collection; a content write racing collection; purge, content write, re-upload and collection after the grace period), check I1–I6 after every step and I7 after recovery at every terminal state, and run scenarios against four **mutants** (hash-addressed files, publication that ignores expiry, unconditional adoption, writers that do not touch the media row) to show that the checks fail when a rule is removed.
- **Conformance vectors** (`spec/vectors/media/lifecycle.json`): named schedules with hand-written expected results for the races of the card (stale cleanup against revival, adoption against claim, expired upload against publication, sweep against a paused uploader, purge against grace, crash mid-unlink). They are language-independent: an implementation reproduces each schedule with deterministic barriers between its transactions and file operations (card v0.2-13 owns that implementation test).
- **Policy and contract checks:** the policy file validates against its schema, equals the REST allow-list, orders its timings consistently, and every outcome appears in the registry with the same status and retryability; the registry codes and the error members have vectors in `spec/vectors/rest/errors.json`.
- **Implementation tests required by the dependent cards** (not part of this card): hostile-file fixtures per type, decoded-bound and timeout cases, real PostgreSQL row-lock races for §6.2, collection on a real volume, backup/collection exclusion and restore.

## 11. Decisions requested of the owner

Everything here is a proposal until the specification PR is approved (D-079, D-080). Items marked **security** need the owner's approval under D-080.

| ID | Decision | Recommendation |
|---|---|---|
| O-1 | **Actuator of the seven-day collection** (D-016 "on owner trigger" and D-073 "deleted after a 7-day grace period" read differently): is the grace period the *minimum age*, with deletion on owner trigger? | Yes: eligibility after seven days, execution by owner trigger (CLI in v0.2.0, admin action later) and an optional owner-enabled schedule, default off. Reclaimable bytes are shown to the owner. |
| O-2 | **Purge media disposition (security).** Logical removal at purge, physical removal at the next collection after the grace period; add an owner-chosen `expedite` option? | Logical removal immediate; default `grace`; offer `expedite` on the purge confirmation (§6.3). |
| O-3 | **Same-hash sharing:** Option C (adopt a live copy) or Option A (never share)? | C, with A as the fallback if the owner prefers the simplest model. |
| O-4 | **REST contract additions (`spec/**`):** four error codes, status 408 in the `transient` category, members `attachments` and `limit`, the `upload_limits_file` pointer. | Approve as specified. |
| O-5 | **Visibility.** Dedup never merges copies of different visibility (I6). How a non-PDF upload is designated a private source copy (an upload intent member versus the reference kind) belongs to the media endpoint card; export exclusion must be conservative (private if any reference is a private-copy link). | Decide with the endpoint card. |
| O-6 | **Backups and purge** (restoring a backup older than a purge; bytes persisting in the pool for up to six months). Residual risk of D-073, not changed here. | Keep; state it on the purge confirmation; decide restore handling (BR-02 remainder) with the backup card. |
| O-7 | **Media tombstone in sync on purge** (§6.3 item 5). | Owned by the sync contract before v0.4.0. |
| O-8 | **Audio/video metadata** (location atoms) is not stripped. | Accept the residual risk now; optional lossless removal later. |
| O-9 | **Numeric defaults of §2 (security, SEC-P5):** per-type byte limits, decoded bounds, timings, concurrency and the 1 GiB free-space reserve. | Approve as adjustable defaults. |

## 12. Changes this specification makes to other documents

`SECURITY.md` (SEC-P5 status and pointer, §5 rows, §7 audit actions), `DATA_MODEL.md` (media row, §9), `API_SPECIFICATION.md` (§8.1/§8.2 codes and members, §8.5.1, §12 item 13), `DEPLOYMENT.md` (§3 media volume, §7 capture and collection rules), `KNOWLEDGE_MAINTENANCE.md` (purge row), `README.md` (map), `spec/README.md` and `spec/CHANGELOG.md`. None changes an approved decision; each restates a rule of this document by reference.
