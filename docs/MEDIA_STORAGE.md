# Media storage and purge safeguards

> **Status:** Draft for owner code-owner approval (specification card v0.2-2, issue #33, D-079). The owner decided the nine open points O-1…O-9 on 2026-12-11 (recorded as **D-085**, §11); the text below states those decisions as **[Approved, D-085]**. The rest of the detail completed by this card is **[Specified: v0.2-2]** and binds only once the specification PR is approved by the owner's code-owner review; the approved inputs it builds on (D-016, D-048, D-053, D-073, D-076, D-077) are quoted, not reopened. Machine-readable constants: [`spec/openapi/media-policy.json`](../spec/openapi/media-policy.json); conformance vectors: [`spec/vectors/media/lifecycle.json`](../spec/vectors/media/lifecycle.json); executable reference model and tests: `packages/contract-tests/src/media-reference.ts`, `media-contract.test.ts`.
> **Last updated:** 2026-12-11

**Owns:** upload and decoded-size bounds, the media type policy, the stored-copy model (identity, states, finalization, expiry, crash recovery), references from retained revisions, collection and its reconciliation with purge, private serving, media audit entries and the contract outcomes of media failures.

**Does not own:** the media endpoints' paths and representations (generated OpenAPI), backup mechanics (`DEPLOYMENT.md` §7, D-073), the sync protocol (`OFFLINE_SYNC_PROTOCOL.md`), the application-wide header profile SEC-P4 (`SECURITY.md`), image/SVG/MP4 library choices (D-079 BR-23) and the optional malware scanner (D-077). **Requirements in scope:** NFR-SEC-006, NFR-BAK-001, FR-KB (media), FR-REV-*, SEC-C05, SEC-C14. **Constraint:** no embedded AI (CON-001); nothing here adds a service or a dependency.

Statements are labelled as in `README.md` §1. **[Specified: v0.2-2]** marks exact detail completed by this card, binding only once the owner approves the specification PR; **[Approved, D-085]** marks a choice the owner decided on 2026-12-11; **O-n** names one of those nine decisions (§11).

## 1. Principles and invariants

**[Approved, D-016/D-053/D-073/D-077]** Files are immutable, SHA-256 identified, kept on a persistent volume behind a storage interface, with metadata in PostgreSQL. A file is collected only when no retained revision references it, after a grace period, on owner trigger. Purge is interactive-owner only and removes orphaned media. Live collection and backups are separate (D-073).

**[Specified: v0.2-2]** The design guarantees these invariants. The reference model checks I1–I6 after every step of every explored interleaving and crash point, and I7 at quiescence (§10). Because every upload is its own copy (§3.2, O-3), no invariant depends on what another copy contains.

| ID | Invariant |
|---|---|
| I1 | A published (`live`) media record always has its bytes. Nothing publishes a record before its bytes are durable, and nothing removes the bytes of a `live` record. |
| I2 | A cleanup unlinks only the files of the one copy it has claimed, and only while that copy is `retiring`. A stale or late cleaner (its lease lost, its row already deleted by recovery) cannot touch any other copy, in particular not the file of a newer upload of identical bytes. |
| I3 | An upload whose pending lifetime has expired cannot publish a record. |
| I4 | A media ID names exactly one stored copy. IDs are minted by the server once, never derived from content or client input, and never reused. An upload returns only the ID it minted. |
| I5 | A reference from a retained revision (including trash) exists only to a `live` copy, and a referenced copy is never marked unreferenced. |
| I6 | Every copy owns its own file and renditions, even when its bytes equal those of another copy: no stored path is shared by two copies, nothing is deduplicated, and a `retiring` or `withdrawn` copy is never brought back (O-3, D-085). |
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
| `upload_request_deadline_seconds` | 1200 | Total time allowed for receiving and processing one upload; must stay below `pending_ttl_seconds`. Exceeded: `408` `upload_timeout` (retryable by the user only, §7). |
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

Residual risks, stated rather than hidden: MP4/M4A metadata (for example location atoms) is not removed because those files are not re-encoded; a PDF is stored unchanged and is safe only because it is download-only and private (§8); the sanitizer and the decoders are third-party code chosen at implementation (BR-23).

**[Approved, D-085] Unstripped audio/video metadata (O-8).** For v0.2 the owner accepts that MP4 and M4A files keep their embedded metadata. The accepted risk is paired with a duty: the upload surface shows a visible warning that audio and video files are stored as uploaded and may carry location and device metadata, and **the same warning is shown on export** wherever an audio or video file is included. Optional lossless metadata removal stays a later enhancement and needs its own decision.

### 2.6 Acceptance conditions of the numeric limits

**[Approved, D-085] (O-9, security, SEC-P5)** The numeric limits of §2.1–§2.3 are approved as **adjustable starting defaults**, not as verified guarantees. The media endpoint card (v0.2-7) may not close until its tests show, on the D-066 reference hardware:

1. **Bounds hold on the reference hardware.** Each byte limit, decoded bound, the processing budget and the single processing slot keep memory and time within what the machine has; a limit that does not is lowered, with the decision recorded, before release.
2. **Reservation holds under concurrent uploads.** The in-flight limits, the processing slot and the free-space reserve are checked and taken atomically at reservation, so that simultaneous uploads cannot together exceed them (a time-of-check/time-of-use failure is an acceptance failure).
3. **A missing `Content-Length` is bounded.** A chunked or unsized body is counted as it streams, reserved at the per-type limit before it is read, and closed when the limit is crossed.
4. **Generated renditions are counted.** The stored original, every generated rendition (§2.4) and the SVG's PNG rendition count towards the free-space reserve and the volume budget, and decoding for them stays within the decoded bounds.

`SECURITY.md` SEC-P5 repeats these as its endpoint acceptance conditions; the machine-readable form is `endpoint_acceptance` in `spec/openapi/media-policy.json`.

## 3. Storage model

### 3.1 Tables and files

**[Specified: v0.2-2]** (logical names, `DATA_MODEL.md` §2). The media volume is `/data/media` (`DEPLOYMENT.md` §3).

| Table | Columns (essential) |
|---|---|
| `media` | `id` (UUIDv7; **the copy ID**, §3.2), `state` (`pending` \| `live` \| `withdrawn` \| `retiring`, §4.1), `visibility`, `content_hash` (SHA-256 of the stored bytes; null until processed), `media_type`, `byte_size`, `renditions` (file names and sizes), `created_at`, `created_by` (principal), `expires_at` (pending only), `published_at`, `unreferenced_since`, `withdrawn_at`, `claim_token`, `claim_expires_at`, `missing_since` |
| `media_reference` | `media_id` → `media(id)` **ON DELETE RESTRICT**, `owner_type`, `owner_id`, `revision_id`; primary key over all four. One row per (media, retained revision) that references it. |

Constraints and indexes: **no unique constraint on `content_hash`** (copies of identical bytes are separate rows, §3.2); indexes on `(state, expires_at)`, `(state, unreferenced_since)` and `(state, withdrawn_at)` for the sweeps. The application writes `unreferenced_since` as null whenever a reference row exists (invariant I5; a constraint trigger may enforce it as defence in depth).

Files: `incoming/<id>.part` while receiving; `objects/<hash[0:2]>/<hash>-<id>` for the stored bytes and `objects/<hash[0:2]>/<hash>-<id>.r<width>` for renditions. A path is built **only** from the server-minted UUIDv7 and the lowercase hexadecimal hash; both are validated by pattern before any file-system call, so a supplied name, path or type never chooses a location (SEC-C05). The volume is mounted without execute permission (recommended for `DEPLOYMENT.md` §3), is not under any served directory and is read by the application process only.

### 3.2 Copy IDs and same-hash coordination

The hazard: an unlink and a publication are not one transaction. If a collector decides that the file of hash H is unreferenced and an upload of the same bytes then reuses that file, a late unlink destroys the bytes of a record that is already published. The options that were evaluated:

| Option | Mechanism | Verdict |
|---|---|---|
| A | One record and one file per upload, never shared; `content_hash` is not unique and never looked up | **Chosen (O-3, D-085).** No same-hash coordination exists to get wrong. Cost: repeated uploads of one file are stored repeatedly on the live volume (the backup pool still deduplicates, D-073). |
| B | One file per hash (`objects/<hash>`), reference counts or locks decide removal | Rejected. The unlink cannot be made atomic with the database commit; a collector that decided before a re-upload can unlink after it. The reference model's mutant `hash-addressed` fails in the explored schedules. |
| C | One file per copy ID, but a re-upload adopts a live copy of the same hash (a unique index per hash and visibility; the adoption restarts the grace clock) | Evaluated, not chosen: it would save space but adds a lookup, a unique index, a retry path and an adoption race with the collector. Declined by the owner (O-3). |
| D | Option B plus a per-hash advisory lock held across the unlink | Rejected: the lock would span file I/O; if the holder dies, the lock and the in-flight unlink are lost separately, and a stale cleaner can still act after the lease is lost. |

**[Approved, D-085] (O-3) Option A.** Every upload reserves its own copy ID, writes its own file and renditions and publishes its own record, whether or not the same bytes were uploaded before, concurrently or after a purge. An upload never looks at other copies and never returns an ID that existed before it. The copy ID is minted once by the server (a UUIDv7), is never derived from content and is never reused; every file path embeds it (§3.1).

Why this closes the hole: a `retiring` copy never becomes `live` again; a collector unlinks the files named by its claimed ID only, and no other copy shares them; a stale collector whose lease was lost can repeat the unlink of its own ID's files (harmless) and nothing else. Two concurrent uploads of identical bytes become two copies with two IDs and two files (vector `identical-concurrent-uploads-become-separate-copies`); a re-upload after a copy was claimed, withdrawn or collected publishes a fresh copy (vectors `stale-cleanup-cannot-unlink-a-reuploaded-copy`, `reupload-after-purge-publishes-a-new-id-and-never-returns-the-withdrawn-one`). An `Idempotency-Key` replay of a recorded upload returns the recorded ID; an upload **without** a replay, even of the same bytes, creates a new copy (accepted storage cost, not an error).

What Option A keeps under test (§10): an expired upload cannot publish; a cleanup unlinks only its own claimed copy; a stale cleaner cannot unlink a newer upload's file (`stale-claimant-after-lease-loss-cannot-unlink-a-newer-copy`); recovery completes every crash point.

## 4. Lifecycle

### 4.1 States and transitions

| State | Meaning | Visible to `media.read` |
|---|---|---|
| `pending` | Reserved; bytes are being received, processed or moved; not referenced, not servable. Has `expires_at`. | No (404) |
| `live` | Published; bytes durable; may be referenced and served. | Yes |
| `withdrawn` | Logically removed by purge: not served, not referenceable, never brought back; physically removed by the next owner-triggered collection after the grace period. | No (404) |
| `retiring` | Claimed by exactly one cleaner (claim token, lease); its files are being unlinked. Terminal: the row is deleted afterwards. | No (404) |

Transitions (also in `spec/openapi/media-policy.json`). Each is a single conditional `UPDATE` evaluated against the database clock, so a lost race matches zero rows instead of failing halfway:

| From → to | By | Guard |
|---|---|---|
| none → `pending` | upload | fresh server-minted ID; **the row is committed before any byte is written** |
| `pending` → `live` | upload | `state = 'pending'` and `expires_at` > clock; conditional on the uploader's own row only |
| `pending` → `retiring` | upload (own row, after a failure) or recovery | `state = 'pending'`; recovery additionally requires `expires_at + sweep_margin_seconds` < clock |
| `live` → `withdrawn` | purge | `state = 'live'` and no `media_reference` row remains after the purged revisions' rows are deleted |
| `live` → `retiring` | collection | `state = 'live'` and `unreferenced_since` ≤ clock − `gc_grace_seconds` and no reference row |
| `withdrawn` → `retiring` | owner-triggered collection | `withdrawn_at` ≤ clock − `gc_grace_seconds`; there is no earlier path (O-2, D-085) |
| `retiring` → deleted | the claimant, or recovery after the lease | claim token matches; re-claiming after `claim_expires_at` issues a new token |

### 4.2 Upload protocol

1. **Admit.** Authenticate and authorize (`knowledge:write` + `knowledge:read`; session or agent), check type, declared length, in-flight limits and free space (§2.3).
2. **Reserve (T1).** Insert the `pending` row with a fresh UUIDv7 and `expires_at = clock + pending_ttl_seconds`; commit.
3. **Receive.** Stream into `incoming/<id>.part`, counting bytes and enforcing the idle timeout and the request deadline; verify the signature; process within the slot and the budget; compute the SHA-256 of the stored bytes. Scan here if the scanner is enabled. Flush and `fsync` files and directories.
4. **Record (T2).** `UPDATE … SET content_hash, byte_size, media_type, renditions WHERE id = $id AND state = 'pending' AND expires_at > clock`. Zero rows: go to step 7 with `upload_expired`. The hash is recorded **before** the files move, so a crash leaves a row that names every path it might own.
5. **Move.** Atomically rename into `objects/…/<hash>-<id>` (and renditions).
6. **Publish (T3).** `UPDATE … SET state = 'live', published_at = now, unreferenced_since = now WHERE id = $id AND state = 'pending' AND expires_at > clock`. Zero rows: `upload_expired`, step 7. There is no lookup of other copies of the same bytes and nothing that could make the update fail for any reason except the own row's state or expiry (O-3, D-085).
7. **Discard the own copy (failure).** Claim the own row (`pending` → `retiring`, conditional); the claimant unlinks the incoming file, the object file and the renditions **named by that row**, then deletes the row. If the claim matches no row, recovery holds it and finishes it.
8. **Respond.** `201`, `Location`, `ETag`, unchanged from §8.5.1, with the ID minted in step 2; the result is recorded for `Idempotency-Key` only on success.

### 4.3 Expiry and conditional finalization

The pending lifetime is a hard stop, not a hint: a copy has `pending_ttl_seconds` (1800) from reservation to publication and there is no extension. Steps 4 and 6 re-check `expires_at` against the **database** clock inside the conditional `UPDATE` (never the application clock, never a value read earlier), so an uploader that was paused, rescheduled or slowed cannot publish after expiry even if it still holds every byte; it receives `409` `upload_expired` and may repeat the whole upload. `upload_request_deadline_seconds` (1200) lies well inside the lifetime, so a healthy upload never meets the hard stop. Recovery claims an abandoned pending copy only after `expires_at + sweep_margin_seconds`; if the uploader resumes in that window the conditional publication still fails, and if it resumes later its row is gone (vector `sweep-claims-abandoned-upload-then-publication-fails`).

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
- **[Approved, D-085] (O-5, O-8)** Exports resolve media through the same table. Private source copies are **excluded from exports** by their reference kind (D-044) and never appear as export assets, even when referenced historically; the exclusion is conservative (a copy is private if any reference to it is a private-copy link). An export that includes an audio or video file shows the unstripped-metadata warning of §2.5. How a non-PDF upload is designated a private source copy is **not decided here**: the media upload and serving card **v0.2-7 (issue #38)** defines that designation API (an upload intent member or the reference kind) within these rules.

### 6.2 Collection of unreferenced copies

**[Approved, D-016/D-073]** Unreferenced media is collected after a seven-day grace period, on owner trigger. **[Approved, D-085] (O-1)** The two source wordings are reconciled thus: **seven days is the minimum age** (`gc_grace_seconds`, default 604800; D-073 "deleted after a 7-day grace period") and **deletion happens only when the owner triggers a collection** (D-016 "on owner trigger"). A copy that is old enough is therefore *eligible*; it is not removed until a collection runs. **[Specified: v0.2-2]** the detail:

- *Eligibility* is a property of the row: `state = 'live'`, no reference row and `unreferenced_since` ≤ clock − `gc_grace_seconds`; or `state = 'withdrawn'` with `withdrawn_at` ≤ clock − `gc_grace_seconds`. The grace period starts when the last reference disappears (or at publication, for a copy never referenced); it is never restarted by an upload of identical bytes, because no upload touches another copy (§3.2). Any new reference clears `unreferenced_since`.
- *Execution* is the owner's trigger **[Approved, D-085]**: the host CLI command `noetelia media gc`, run by the owner on the host. It has a **dry run** (`--dry-run`) that changes nothing and reports the number of eligible copies and the reclaimable bytes (counts and bytes only, no content, hash or path); without the flag it collects. A **schedule** is a later addition: when it is built it is opt-in by the owner and **off by default**, like trash auto-emptying (D-076). Agents and devices can neither trigger nor configure collection. A run claims copies in batches of at most 100, each claim a separate conditional `UPDATE` that sets `retiring`, a fresh token and a lease; it unlinks, deletes the row and writes one `media.gc.run` audit entry (`trigger` `cli` or, once built, `schedule`; counts and bytes only; a dry run writes none). An interrupted run is finished by recovery (§5.2). Implementation: card v0.2-13 (issue #44).
- *Race with a reference.* Writers and the collector serialize on the **media row**: a saving transaction locks and updates it first (§6.1); the claim `UPDATE` requires `unreferenced_since` to qualify, so whichever commits first wins. A writer that loses sees zero returned rows and the save fails `409` `attachment_unavailable` (reason `retired`); a claim that loses finds the copy not eligible. The claim also requires that no reference row exists, as a second guard, but correctness does not depend on that subquery (a concurrent insert is invisible to it in READ COMMITTED), which is why writers always touch the row first. The mutant `ref-no-touch` demonstrates the failure when they do not.
- *Race with a re-upload.* There is none to coordinate: a re-upload of identical bytes is a separate copy with its own ID and files (§3.2), so a claim of the old copy cannot affect it. Vectors `stale-cleanup-cannot-unlink-a-reuploaded-copy`, `reupload-publishes-its-own-copy-and-the-old-copy-is-collected-alone`, `upload-ready-to-publish-is-unaffected-by-a-claim-of-an-older-copy` and, for a stale claimant, `stale-claimant-after-lease-loss-cannot-unlink-a-newer-copy`.
- *Skip rule.* The claim phase does not run while a backup capture holds the media-capture advisory lock (§6.4); the run reports `skipped: backup_running` and may be repeated.

### 6.3 Purge and the seven-day grace period

D-053 says purge removes content, revisions, learning events and **orphaned media**; D-016 and D-073 say media is physically removed only after a grace period, on owner trigger. **[Approved, D-085] (O-2, security)** reconciliation: purge performs the **logical removal**, collection the **physical removal**, and both clocks are explicit. **There is no way to expedite physical removal in v0.2**: no purge path removes bytes earlier than the grace period, and no flag, role or request member shortens it.

1. In the purge transaction (interactive `admin`, `trash.purge`; or the owner-configured auto-empty job, D-076) the purged revisions' `media_reference` rows are deleted. For each media they named, the row is locked; if **no reference remains**, the copy moves `live` → `withdrawn` **immediately** (`withdrawn_at` = clock). A copy that another retained revision still references stays `live`, untouched.
2. From that commit the withdrawn copy is **not served** (`media.read` answers 404) and cannot be referenced or brought back: a later upload of identical bytes publishes a new copy with a new ID (vector `reupload-after-purge-publishes-a-new-id-and-never-returns-the-withdrawn-one`). The purged content is gone for every API consumer, which is what the rights and sensitive-data use cases of D-053 need.
3. The bytes are **physically unlinked by the next owner-triggered collection** (§6.2) that runs after `withdrawn_at + gc_grace_seconds` (`withdrawn_at` is the logical time of step 1). Until that collection runs the bytes remain on the volume, even when the grace period is over. The purge audit entry (D-076) records `withdrawn_count`.
4. **The purge confirmation discloses both times.** Before the owner confirms, and in the result, the interactive purge states (a) the **withdrawal time**: when the media no longer served (at confirmation), and (b) the **earliest unlink time**: `withdrawn_at + gc_grace_seconds`, and that physical removal happens only at the next owner-triggered `noetelia media gc` after that time. It also states the backup consequence of §6.4 (O-6). The count of media that will be withdrawn, and the count of media that stay because another retained revision references them, are shown too. The confirmation wording belongs to the purge card v0.2-9 (issue #40); the disclosures above are its acceptance criteria.
5. **Sync (O-7).** **[Approved, D-085]** Sync clients must **drop withdrawn media IDs at the logical purge**, so that copies downloaded to devices disappear when the purge commits (D-053), not when the file is unlinked. A copy that another retained revision still references stays `live`, is not withdrawn and gets **no tombstone**. The wire form (a media tombstone or an equivalent member of the content tombstone) is **not decided here**: it belongs to the sync contract (BR-18, `OFFLINE_SYNC_PROTOCOL.md`, before v0.4.0), which must carry the rule above.

### 6.4 Backups are separate

**[Approved, D-073]** Live collection and the backup pool are independent. Purge, withdrawal, collection and the recovery jobs never read, modify or delete a backup set or a pool object; the pool is trimmed only by its own retention (7 daily / 4 weekly / 6 monthly). **[Approved, D-085] (O-6)** The owner keeps the backup retention as it is. Consequences, which must be **disclosed** (at the purge confirmation, §6.3 item 4, and in `DEPLOYMENT.md` §7): purged media can remain in backups for **up to six months** (until the last set that references it expires), and **it can come back if a backup taken before the purge is restored**, because a restore brings back the database rows and the pool objects as they were. The restore procedure (what to do after restoring a pre-purge backup: re-apply purges, re-run collection) is **deferred** to the backup/restore mechanics card (BR-02 remainder, `DEPLOYMENT.md` §7; drill before v0.8.0); this card does not define it. Requirements this design places on the backup mechanics (owned by `DEPLOYMENT.md` §7):

- Capture covers exactly the `live` copies (and their renditions) of the database snapshot it dumps; `pending`, `withdrawn` and `retiring` rows carry no capture duty, and restore deletes them (a restored `withdrawn` row goes straight to collection).
- Capture and the claim phase of collection exclude each other with one advisory lock, so a copy cannot be claimed between listing and copying.
- D-073 copies the pool objects before the dump; a copy published between those two steps is in the dump but not in the pool. The listing and the dump should come from one exported snapshot. This is an observation for the backup card, not decided here.

## 7. Outcomes for contract review

**[Specified: v0.2-2]** Registry additions (`spec/openapi/rest-conventions.json`, `API_SPECIFICATION.md` §8.2): `attachment_unavailable` (409, category `conflict`, not retryable), `upload_expired` (409, `conflict`, retryable), `upload_timeout` (408, `transient`, retryable) and `media_file_missing` (500, `transient`, not retryable). `408` joins the `transient` category; MCP maps the same codes (D-054). New error members: `attachments` (a list of `{ id, reason }`, `reason` one of `not_published`, `retired`, `file_missing`) and `limit` (`bytes`, `decoded`, `processing_budget`). The table is `outcomes` in `spec/openapi/media-policy.json`; `content.write` stands for any operation that saves a revision referencing media (`article.update`, `section.update`, `source.update`, `revision.revert`, …).

**[Approved, D-085] (O-4)** The REST additions above are approved. Every outcome states how the user may proceed (`retry_how`) and what happens to the `Idempotency-Key` (`idempotency`), because "retryable" alone would invite a client to replay a request blindly:

- **A retry is user-initiated.** `retryable: true` for these outcomes means that the *user* may start the operation again; a client **must not replay it automatically** (no silent loop, no automatic re-send after a timeout, expiry or throttle). The client shows the outcome and offers the retry. Where `Retry-After` is sent (429, 503) it is the earliest time to offer it. The registry marks `upload_timeout` and `upload_expired` with `retry_mode: user`, and their responses carry **no** `Retry-After`.
- **`retry_how`:** `new_upload` — the failed upload published nothing; the retry is a whole new upload, which gets a **new copy ID** (a pending copy is never resumed). `same_request` — the same request again after the stated delay or operator action. `change_request` — repeating it unchanged cannot succeed; the user changes the file or the request. `new_reference` — the media cannot be used (it is not published or it is retired); the user uploads again and the write must name the **new** ID. `operator_action` — only the operator can fix it (restore a missing file, free space, restore the scanner). `none` — nothing to retry.
- **`idempotency` (API_SPECIFICATION.md §9):** only successes (`2xx`) are recorded under an `Idempotency-Key`. For `media.upload` every failure is `not_recorded`: the key is free again, so the user's retry may **reuse the same key** (recommended: one key per logical upload). If the first attempt had in fact succeeded (a lost response) the retry with the same key **replays the recorded `201` and the same copy ID** and creates nothing, and gc_grace_min_seconds (24 h) guarantees that copy cannot have been collected meanwhile; a retry **without** a key may create a second copy (O-3). While the first attempt is still running the retry gets `409 idempotency_in_progress`. For `content.write` and `media.read` the key is `not_applicable` (content writes use `If-Match`, reads are safe).

| Outcome id | Operation | Situation | Status / code | Retry (`retry_how`) | Idempotency-Key (`idempotency`) |
|---|---|---|---|---|---|
| `upload-over-byte-limit` | `media.upload` | Body above the per-type byte limit | 413 `payload_too_large`, `limit` `bytes` | No: `change_request` | `not_recorded` |
| `upload-over-decoded-limit` | `media.upload` | Within the byte limit, above a decoded bound | 413 `payload_too_large`, `limit` `decoded` | No: `change_request` | `not_recorded` |
| `upload-over-processing-budget` | `media.upload` | Processing exceeded `processing_budget_seconds` | 413 `payload_too_large`, `limit` `processing_budget` | No: `change_request` | `not_recorded` |
| `upload-type-not-allowed` | `media.upload` | Type not on the allow-list, with parameters, or missing | 415 `unsupported_media_type` | No: `change_request` | `not_recorded` |
| `upload-content-mismatch` | `media.upload` | Sniffed content does not match or fails verification | 400 `invalid_request`, item `invalid_format` | No: `change_request` | `not_recorded` |
| `upload-empty-body` | `media.upload` | Empty body | 400 `invalid_request`, item `required` | No: `change_request` | `not_recorded` |
| `upload-stalled` | `media.upload` | Idle timeout or request deadline passed | 408 `upload_timeout`, connection closed, no `Retry-After` | Yes, user-initiated: `new_upload` | `not_recorded` |
| `upload-expired-before-publication` | `media.upload` | Pending lifetime ended before publication (§4.3) | 409 `upload_expired`, no `Retry-After` | Yes, user-initiated: `new_upload` | `not_recorded` |
| `upload-slots-exhausted` | `media.upload` | In-flight limits reached | 429 `rate_limited`, `Retry-After` | Yes, user-initiated: `same_request` after `Retry-After` | `not_recorded` |
| `upload-storage-low` | `media.upload` | Free space below the reserve | 503 `unavailable` | Yes, user-initiated: `same_request` after the operator acts | `not_recorded` |
| `upload-scanner-unavailable` | `media.upload` | Scanner enabled and unreachable (fail closed) | 503 `unavailable` | Yes, user-initiated: `same_request` after the operator acts | `not_recorded` |
| `reference-unknown-id` | `content.write` | A referenced media ID does not exist (never existed, or already collected) | 400 `invalid_request`, item `invalid_reference` at the member's path | No: `change_request` | `not_applicable` |
| `reference-not-published` | `content.write` | The media exists but is `pending` | 409 `attachment_unavailable`, reason `not_published` | No: `new_reference` (use the ID returned by a finished upload) | `not_applicable` |
| `reference-retired` | `content.write` | The media is `withdrawn` or `retiring`, or was claimed between the client's read and the commit — the **stale** outcome | 409 `attachment_unavailable`, reason `retired` | No: `new_reference` (upload again, name the new ID) | `not_applicable` |
| `reference-file-missing` | `content.write` | A new reference to a copy whose file is missing (§8.2) | 409 `attachment_unavailable`, reason `file_missing` | No: `operator_action` (restore from backup) | `not_applicable` |
| `read-not-visible` | `media.read` | `pending`, `withdrawn`, `retiring`, collected or unknown | 404 `not_found` (identical for all) | No: `none` | `not_applicable` |
| `read-file-missing` | `media.read` | A `live` record whose file is absent or fails the integrity check (§8.2) | 500 `media_file_missing` | No: `operator_action` (restore from backup) | `not_applicable` |
| `read-not-modified` | `media.read` | `If-None-Match` matches | 304 | — `none` | `not_applicable` |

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
| `media.uploaded` | A copy is published (one entry per upload, each with its own media ID) | `media_type`, `byte_size`; entity = the media ID |
| `media.upload.rejected` | An upload is refused after authentication | `reason` (a registry code or outcome id), `limit` where applicable, `media_type` (the declared type, if allow-listed). **Throttled:** at most one entry per principal and reason per hour, so a hostile caller cannot grow the append-only table |
| `media.gc.run` | Each owner-triggered collection that collects (a dry run writes nothing); later also an opt-in scheduled one | `trigger` (`cli`; `schedule` once built), `count`, `bytes`, `grace_seconds` |
| `media.sweep.run` | A recovery run that claimed anything | `count`, `bytes` |
| `media.integrity.failed` | First detection of a missing or corrupt file | `reason` (`missing`, `size_mismatch`, `hash_mismatch`); entity = the media ID |

The purge entry of D-076 gains the scalar `withdrawn_count`. Reads are not audited. **Never recorded**, in the audit or in operational logs: the content hash (after a rights-motivated purge a retained hash would still fingerprint the exact file), bytes or excerpts, alt text, caption, attribution or licence text, image/audio/video metadata, storage paths, client-supplied names (none exist) and source URLs. Operational logs carry the media ID, the state and the outcome only. After a purge, audit entries that name a purged media ID remain; the reference is marked `purged` as D-076 requires, without any content.

## 10. Verification

- **Reference model and exhaustive exploration** (`media-reference.ts`, run by `media-contract.test.ts`): uploaders, a content writer, a purger, the collector, recovery and a clock are modelled as steps; every database transaction and every file operation is one atomic step. The tests explore **all interleavings and all crash points** of five scenarios (two uploads of identical bytes, which become two copies, with recovery and expiry; a re-upload racing collection; a content write racing collection; purge, content write, re-upload and collection after the grace period; a collector that loses its claim lease, recovery that re-claims it and a re-upload of identical bytes), check I1–I6 after every step and I7 after recovery at every terminal state, and run scenarios against **mutants** to show that the checks fail when a rule is removed: `hash-addressed` (one file per hash, rejected Option B), `unlink-by-hash` (a cleaner that unlinks by hash instead of by its claimed copy, caught both for a plain collector and for a stale claimant), `publish-ignores-expiry` and `ref-no-touch` (writers that do not touch the media row). The invariants that Option A keeps each have a vector **and** an exhaustive-exploration test: an expired upload never publishes (I3), a cleanup unlinks only its own claimed copy (I2), a stale cleanup cannot unlink a newer upload's file (I2) and recovery completes every crash point (I7).
- **Conformance vectors** (`spec/vectors/media/lifecycle.json`): named schedules with hand-written expected results for the races of the card (a stale cleaner against a newer upload of identical bytes, two separate copies of identical bytes, expired upload against publication, sweep against a paused uploader, purge against grace, crash mid-unlink). A test asserts that no vector returns an existing ID from an upload. They are language-independent: an implementation reproduces each schedule with deterministic barriers between its transactions and file operations (card v0.2-13 owns that implementation test).
- **Policy and contract checks:** the policy file validates against its schema, equals the REST allow-list, orders its timings consistently, and every outcome appears in the registry with the same status and retryability; the registry codes and the error members have vectors in `spec/vectors/rest/errors.json`. Per outcome, the tests assert the retry behaviour of §7 (`retry_how` agrees with `retryable`, every upload failure is `not_recorded` for the `Idempotency-Key`, the two user-initiated codes carry `retry_mode` and no `Retry-After`), the decided constants of §11 (`copy_model`, `collection`, `purge`, `endpoint_acceptance`, `retry_policy`: no expedite, no same-hash sharing, schedule off by default) and that the document no longer describes same-hash sharing or an expedited removal.
- **Implementation tests required by the dependent cards** (not part of this card): hostile-file fixtures per type, decoded-bound and timeout cases, real PostgreSQL row-lock races for §6.2, collection on a real volume, backup/collection exclusion and restore.

### 10.1 Implementation status (card v0.2-7)

`media.upload` and `media.read` are implemented in `apps/server/src/media/` (policy and wire behaviour as specified above; D-016, D-073, D-077, D-079, D-085 O-9).

- **Codecs (BR-23, D-079).** All decoding, re-encoding and SVG rendering run as WebAssembly in the Node process, with no native library and no system package: `@jsquash/png`, `@jsquash/jpeg` and `@jsquash/webp` (Apache-2.0), `@resvg/resvg-wasm` (MPL-2.0, listed in the D-007 policy check), `saxes` for the SVG parse and `omggif` for GIF (MIT). Renditions are made by a streaming area-averaging filter written in TypeScript (`resample.ts`; no resizing package), whose working memory is the rendition itself. The same image builds for `linux/amd64` and `linux/arm64`.
- **Isolation (§2.2).** Each processing job runs in fresh `worker_threads` workers (`worker.ts`, `runner.ts`) and is terminated when the processing budget runs out. A job that crashes, exits without an answer or is terminated is an outcome (`processing_budget`, `413`), never an unhandled error; one that runs out of memory is `decoded`. The workers' `maxOldGenerationSizeMb` (1 GiB) bounds **JavaScript objects only**; it does **not** bound WebAssembly memory or pixel buffers, which are outside the V8 heap. Those are bounded by the decoded bounds of §2.1 and checked against the memory budget below. A JPEG takes two workers one after the other (decode, `sRGB` conversion and renditions; then the encoding of the stored file, to which the pixels are handed over without a copy), because WebAssembly memory only grows inside a thread and the JPEG decoder and encoder resident together needed more than the budget. Processing slots are taken in order and the wait for a slot is bounded by the upload's own request deadline (`408 upload_timeout`).
- **Memory and time bound at the maximum bounds (§2.6 item 1, D-085 O-9, SEC-P5).** *Budget:* **1.25 GiB** peak resident memory for the process that runs one job (Node runtime included), and the 60 s processing budget; the application has one processing slot, so one job at a time. D-066 gives the application and PostgreSQL 4 GiB together; the budget leaves about 2.75 GiB for PostgreSQL, the server's own memory and the operating system. `bounds.integration.test.ts` generates one file per type at the largest size its bounds allow, runs it through the real worker runner in a fresh process (peak from `getrusage`) and asserts the budget and the time. Measured on two CPU cores (Node 26, Linux), peak resident memory and wall time: PNG 6324×6324 (40 MP) 541 MiB, 3.7 s; JPEG 6324×6324 progressive 4:4:4 with a Display P3 profile (converted) **1094 MiB**, 15.3 s (the largest); lossless WebP 40 MP 779 MiB, 6.1 s; animated WebP 5 frames of 40 MP 877 MiB, 2.6 s; animated WebP 300 frames 239 MiB; GIF 5 frames of 40 MP 420 MiB, 2.7 s; GIF 300 frames 192 MiB; SVG with 100 000 elements at 4096×4096 312 MiB, 2.1 s (a feTurbulence/blur filter at 4096×4096 takes about 20 s and 300 MiB; with a shorter budget it is terminated as `processing_budget` and the memory stays in bounds); a 40:1 narrow SVG 125 MiB; MP4 with a 100 MiB `moov` and 150 000 boxes 213 MiB. **Changes this card made to reach the budget, none of which lowers a bound:** the WebAssembly resizer (which needed about 1.2 GiB more than the source at 40 MP) was replaced by the streaming filter; the JPEG encoder runs in its own worker; an SVG rendition that would be taller than `max_rendition_side` is no longer drawn only to be discarded. Before them the same files peaked at 2.59 GiB (JPEG), 1.65 GiB (PNG) and 1.78 GiB (WebP). No numeric limit of §2 was changed, so no owner decision on a limit is needed; the budget itself is the implementer's reading of D-066 and is listed for the owner's review. The container has no memory limit in `compose.yaml`; adding one is a deployment decision outside this card.
- **What is stored.** PNG, JPEG: decoded (EXIF orientation applied; for a JPEG the pixels are also converted to sRGB, see below), re-encoded (PNG lossless, JPEG quality 90, WebP quality 85), and the renditions of a still raster are encoded the same way. **JPEG colour (§2.1, "convert to sRGB").** The embedded ICC profile (APP2 segments, reassembled and bounded to 1 MiB) is read before it is dropped with the other metadata. An RGB matrix/TRC profile, which is what cameras, phones and editors embed (sRGB, Display P3, Adobe RGB, ProPhoto, Rec. 2020), is applied: tone curves, the profile's matrix to the D50 connection space, the inverse sRGB matrix and sRGB encoding, with out-of-gamut values clipped (`icc.ts`; tested against hand-computed Display P3 values). An sRGB profile or none leaves the pixels untouched. A profile of another kind (LUT-based, grey, CMYK) or a malformed one cannot be applied and the pixels are left as decoded (treated as sRGB), without an error: the file is safe and the image is stored, only its colours may differ. That residual is stated in the list below. WebP and GIF: every frame is decoded to prove the stream sound, then the server writes the file again from the parsed blocks (metadata chunks, comment and application extensions and trailing bytes are not copied). SVG: allow-list sanitizer; its renditions are PNG renderings. MP4/M4A/PDF: validated read-only and stored byte for byte.
- **Admission (§2.6).** The in-flight limits, the free-space reserve and the reservation of the declared size are checked and taken in one synchronous step per process, so concurrent uploads cannot jointly exceed the reserve; the actual size (original plus renditions) replaces the estimate before publication. The counters are per process; the application is one container with one server process.
- **Lifecycle (§4).** Every transition is one conditional `UPDATE` on the database clock (`lifecycle.ts`). An upload that loses against expiry or a cleaner answers `409 upload_expired` and discards its own files by the paths of its own ID and recorded hash; it never touches a `live` row. `sweepAbandoned` is the recovery step an expired upload meets; scheduling it, the orphan-file sweep and collection belong to card v0.2-13.
- **Configuration.** `MEDIA_DIR` (absolute path, default `/data/media`) and `MEDIA_UPLOAD_LIMITS` (`type=bytes,...`, each between 1 and the 2 GiB ceiling, only allow-listed types) are validated at start-up (`DEPLOYMENT.md` §4). The volume is created and checked before the listener starts.
- **Private source copy designation (D-085 O-5, §6.1).** The designation is the **reference kind**: a media ID is a private source copy exactly when a `source.private_copy_media_id` reference names it. The merged contract has no upload-intent member (`media.upload` takes raw bytes and no designation), so none is added. Any `live` copy of any type may be referenced that way. `media.visibility = 'private'` is set at upload **for PDF only** (the download-only type): it is a serving property (attachment disposition), **not** the export criterion. A PNG or MP4 held as a private copy keeps `visibility = 'standard'` and is excluded from export by its reference kind; the exclusion stays conservative (a copy is private if any reference to it is a private-copy link, §6.1). The sources card (v0.2-5) and the export card must test the reference kind, never `visibility`.
- **Tests.** `apps/server/src/media/process.test.ts` (hostile files per type, SEC-C05), `resample.test.ts` (the rendition filter against its definition), `icc.test.ts` (JPEG colour conversion), `sniff.test.ts` (declared type against bytes), `store.test.ts` (path traversal), `admission.test.ts` (concurrent reservation, bounded slot wait), `runner.test.ts` (worker, two-stage JPEG, crashing worker, budget), `bounds.integration.test.ts` (memory and time at the maximum bounds), `policy.test.ts` (policy equals `spec/openapi/media-policy.json`), and the integration suites `media.integration.test.ts` (authentication, CSRF, principal and scope, `404`, every type, declared type against actual bytes, headers, `ETag`/`304`), `limits.integration.test.ts` (byte, decoded and budget limits, stalled and dropped uploads, bounded wait, admission) and `barrier.integration.test.ts` (expired-upload barrier at four points, idempotent replay, missing or truncated files, log safety).
- **Not in this card, stated so that it is not mistaken for done.** The optional ClamAV sidecar of D-077 (§2.5; the quarantine step is the `pending` state and is where it will attach). Colour management beyond matrix/TRC RGB profiles: a JPEG with a LUT-based, grey or CMYK profile is stored without colour conversion (see above); PNG and WebP colour profiles are dropped without conversion (the §2.1 table asks for sRGB conversion for JPEG only). A missing **rendition** file marks the whole media row `missing_since` exactly as a missing original does (§8.2 as written), so once saves check `file_missing` a copy with an intact original would be refused for new references; the rendition-only case is left to the card that implements that check. Range requests (not in the contract, `API_SPECIFICATION.md` §8.5.1). The Idempotency-Key replay of an upload within 24 hours returns the recorded `201` even if the copy was withdrawn by a later purge; the copy then reads `404` (D-085 L1; tested).

## 11. Owner decisions

**[Approved, D-085]** The owner decided the nine open points of this card on 2026-12-11 (Kanban card t_82833b50). The decisions are recorded in `DECISION_LOG.md` D-085; items marked **security** were decided under D-080. The decisions do not waive independent review, exact-head CI or the owner's GitHub code-owner approval of the PR (`spec/**`, SEC-P5).

| ID | Decision (decided 2026-12-11) | Where it applies |
|---|---|---|
| O-1 | Seven days is the **default minimum age** for collection; collection runs through an **owner-triggered host CLI** (`noetelia media gc`) with a **dry run** that reports counts and reclaimable bytes; a **schedule** is a later addition, opt-in and **off by default**. This resolves the D-016 ("on owner trigger") / D-073 ("7-day grace period") wording: age makes a copy eligible, the owner's trigger removes it. | §2.3, §6.2; `DEPLOYMENT.md` §7, `KNOWLEDGE_MAINTENANCE.md` |
| O-2 (security) | **No expedite in v0.2.** A copy with no retained reference is withdrawn immediately at purge and physically unlinked at the next owner-triggered collection after the grace period; **the purge confirmation discloses both times**. | §4.1, §6.3 |
| O-3 | **Option A: separate copies, no adoption or deduplication in v0.2.** Every upload is its own copy with its own ID and files; invariants, examples, vectors, tests and documents reconciled. | §1 (I4, I6), §3, §4.2, §10; `media-policy.json` `copy_model` |
| O-4 | **REST additions approved** (four codes, 408 in `transient`, members `attachments` and `limit`) with **per-outcome idempotency and retry behaviour**; a retry is **user-initiated**, never a blind automatic replay. | §7; `API_SPECIFICATION.md` §8, §9 |
| O-5 | **Private source copies are excluded from export.** The non-PDF designation API is **deferred to the media endpoint card v0.2-7 (issue #38)**. | §6.1 |
| O-6 | **Backup retention is kept.** Purged media can stay in backups **up to six months** and **can return if a pre-purge backup is restored**; disclosed at the purge confirmation and in `DEPLOYMENT.md`. The restore procedure is **deferred to the backup card** (BR-02 remainder). | §6.4; `DEPLOYMENT.md` §7 |
| O-7 | **Sync clients must drop withdrawn media IDs at logical purge**; a copy that is still referenced gets **no tombstone**. The wire format is **deferred to the sync contract** (BR-18, before v0.4.0). | §6.3 item 5 |
| O-8 | **Unstripped MP4/M4A metadata is accepted for v0.2**, with a **visible warning, including on export**. | §2.5, §6.1 |
| O-9 (security) | The §2 numeric limits are **adjustable starting defaults**; **endpoint acceptance** must verify the reference-hardware bounds and that reservation holds under concurrent uploads, a missing `Content-Length` and generated renditions. | §2.6; `SECURITY.md` SEC-P5 |

## 12. Changes this specification makes to other documents

`SECURITY.md` (SEC-P5 status and pointer, §5 rows, §7 audit actions), `DATA_MODEL.md` (media row, §9), `API_SPECIFICATION.md` (§8.1/§8.2 codes and members, §8.5.1, §12 item 13), `DEPLOYMENT.md` (§3 media volume, §7 capture and collection rules), `KNOWLEDGE_MAINTENANCE.md` (purge row), `DECISION_LOG.md` (D-085), `README.md` (map), `spec/README.md` and `spec/CHANGELOG.md`. None changes an approved decision beyond D-085 itself; each restates a rule of this document by reference.
