#!/usr/bin/env bash
# Upgrade, recovery and integrated-workflow verification (card v0.2-12; docs/TESTING_STRATEGY.md §4
# "Previous-release upgrade" and §10; docs/DEPLOYMENT.md §7-§8; D-042, D-057, D-067, D-073).
#
# What it proves, with the REAL previous release image (not the current migration code):
#   1. A populated v0.1.0 database (owner, sessions, audit entries, a password recovery) is upgraded
#      by starting the candidate image: migrations 0004..0009 are applied, every earlier row survives,
#      the owner signs in with the old password.
#   2. The integrated knowledge workflows (scripts/upgrade-verify/workflow.js) run against the
#      upgraded instance: folders, tags, sources, media, articles with claims and citations, edits,
#      revert, relationships, German/English search, trash, restore, purge, the web UI.
#   3. Reverse migration is unsupported: the v0.1.0 image refuses the migrated database and changes
#      nothing in it.
#   4. Recovery: the pre-upgrade backup (pg_dump + media volume) restores into a fresh stack, the
#      v0.1.0 image runs on it, and the candidate upgrades it again (the supported forward fix).
#   5. Retained content and media: a backup of the upgraded instance (pg_dump + media volume) restores
#      into a fresh stack and the same driver confirms every article, revision, claim, citation,
#      source, tag, relationship, trash entry and every media byte. Restoring the database without
#      the media volume is shown to be detected, not silently served.
#
# The built-in nightly backup and `restore` CLI (D-067, D-073) are not implemented in v0.2; the
# backup/restore commands used here are the operator procedure of docs/DEPLOYMENT.md §7.1.
#
# usage: scripts/upgrade-verify.sh
#   OLD_IMAGE   previous release image   (default ghcr.io/nicotm77/noetelia:0.1.0, pulled anonymously)
#   NEW_IMAGE   candidate image tag      (default noetelia-upgrade-verify:candidate, built from this checkout)
#   SKIP_BUILD=1 reuses an existing NEW_IMAGE;  VERIFY_PORT first host port (default 3290; four are used)
#   RESULTS_DIR where results.tsv, the workflow JSON and the logs are written (default: a temp dir)
#   KEEP=1 leaves the scratch directory and its backups in place
# Needs docker with the compose plugin, curl and sha256sum. Removes only what it created.
set -uo pipefail

cd "$(dirname "$0")/.."
REPO="$(pwd)"
OLD_IMAGE="${OLD_IMAGE:-ghcr.io/nicotm77/noetelia:0.1.0}"
NEW_IMAGE="${NEW_IMAGE:-noetelia-upgrade-verify:candidate}"
PORT0="${VERIFY_PORT:-3290}"
umask 022
WORK="$(mktemp -d "${TMPDIR:-/tmp}/noetelia-upgrade-verify.XXXXXX")"
chmod 755 "$WORK"
OUT="${RESULTS_DIR:-$WORK/results}"
mkdir -p "$OUT" "$WORK/pre" "$WORK/post"
RESULTS="$OUT/results.tsv"
: >"$RESULTS"
RUN="nuv$$"
PROJECTS=()
FAILED=0
export COMPOSE_PROGRESS=quiet

step() { printf '\n== %s\n' "$*"; }
record() { # id, PASS|FAIL, detail
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >>"$RESULTS"
  printf '%-4s %s: %s\n' "$2" "$1" "$3"
  [ "$2" = PASS ] || FAILED=1
}
assert() { # id, description, command...
  local id="$1" description="$2"
  shift 2
  if "$@" >/dev/null 2>&1; then record "$id" PASS "$description"; else record "$id" FAIL "$description"; fi
}
die() {
  printf 'ABORT: %s\n' "$*" >&2
  record ABORT FAIL "$*"
  finish 1
}

# --- compose helpers: one project, image and port per stack -------------------------------------
P="" IMAGE="" PORT=""
use() { # project suffix, image, port offset
  P="$RUN$1"
  IMAGE="$2"
  PORT="$((PORT0 + $3))"
  case " ${PROJECTS[*]:-} " in *" $P "*) ;; *) PROJECTS+=("$P") ;; esac
}
dc() {
  NOETELIA_IMAGE="$IMAGE" NOETELIA_HTTP_PORT="$PORT" NOETELIA_HTTP_BIND=127.0.0.1 \
    docker compose -p "$P" "$@"
}
query() { dc exec -T db psql -U noetelia -d noetelia -Atc "$1"; }
BASE() { printf 'http://127.0.0.1:%s' "$PORT"; }
ORIGIN() { printf 'http://localhost:%s' "$PORT"; }
ready() { # app container healthy, then both probes answer
  dc up -d --wait --wait-timeout 240 >/dev/null 2>&1 || return 1
  curl -fsS "$(BASE)/health/ready" 2>/dev/null | grep -q '"status":"ready"' || return 1
  curl -fsS "$(BASE)/health/live" >/dev/null 2>&1
}
teardown() { # project suffix
  P="$RUN$1"
  dc down -v --remove-orphans >/dev/null 2>&1 || true
}
cleanup() {
  rm -f "${HDR:-}"
  for p in "${PROJECTS[@]:-}"; do
    [ -n "$p" ] && docker compose -p "$p" down -v --remove-orphans >/dev/null 2>&1
  done
  if [ "${KEEP:-}" = 1 ]; then
    printf '\nKEEP=1: scratch directory %s kept\n' "$WORK"
  else
    # the backups contain synthetic data only; the results directory may live inside WORK
    if [ -z "${RESULTS_DIR:-}" ]; then printf '\nresults were in %s (removed; set RESULTS_DIR to keep them)\n' "$OUT"; fi
    docker run --rm -v "$WORK:/w" --entrypoint sh "$PG_IMAGE" -c 'rm -rf /w/pre /w/post /w/ids' >/dev/null 2>&1
    [ -n "${RESULTS_DIR:-}" ] || rm -rf "$WORK/results"
    rmdir "$WORK" 2>/dev/null
  fi
}
finish() {
  trap - EXIT
  cleanup
  local pass fail
  pass="$(grep -c "	PASS	" "$RESULTS")"
  fail="$(grep -c "	FAIL	" "$RESULTS")"
  printf '\nRESULT: %s passed, %s failed (%s)\n' "$pass" "$fail" "$RESULTS"
  [ "$fail" = 0 ] && [ "${1:-0}" = 0 ] && exit 0
  exit 1
}
PG_IMAGE="postgres:18-alpine" # the image of compose.yaml's db service; also carries tar and sha256sum
trap 'finish 1' EXIT

# --- backup and restore (the operator procedure of docs/DEPLOYMENT.md §7.1) -----------------------
backup_to() { # directory: stop writers, dump the database, archive the media volume, checksum both
  local dir="$1"
  dc stop app >/dev/null 2>&1 || return 1
  dc exec -T db pg_dump -U noetelia -Fc --no-owner noetelia >"$dir/db.dump" || return 1
  docker run --rm --entrypoint tar -v "${P}_media:/m:ro" -v "$dir:/b" "$PG_IMAGE" -C /m -cf /b/media.tar . || return 1
  (cd "$dir" && sha256sum db.dump media.tar >SHA256SUMS) || return 1
  # the byte-level fingerprint of the media volume, to compare after the restore
  docker run --rm --entrypoint sh -v "${P}_media:/m:ro" "$PG_IMAGE" -c 'cd /m && find . -type f | sort | xargs -r sha256sum' >"$dir/media.sums" || return 1
}
restore_db() { # directory: needs a started db and an empty database
  dc exec -T db pg_restore -U noetelia -d noetelia --no-owner --exit-on-error <"$1/db.dump"
}
restore_media() { # directory
  docker run --rm --entrypoint tar -v "${P}_media:/m" -v "$1:/b:ro" "$PG_IMAGE" -C /m -xf /b/media.tar
}
media_sums() {
  docker run --rm --entrypoint sh -v "${P}_media:/m:ro" "$PG_IMAGE" -c 'cd /m && find . -type f | sort | xargs -r sha256sum'
}
prepare_empty_stack() { # database up and healthy, volumes created, app not started
  dc up -d --wait --wait-timeout 120 db >/dev/null 2>&1 || return 1
  dc up --no-start app >/dev/null 2>&1
}
workflow() { # command, env... : run the driver inside the app container
  local command="$1"
  shift
  dc exec -T -e "BASE=http://127.0.0.1:3000" -e "ORIGIN=$(ORIGIN)" -e "OWNER_PASSWORD=$PASSWORD" "$@" \
    app node --input-type=module - "$command" <"$REPO/scripts/upgrade-verify/workflow.js"
}

# --- HTTP helpers for the v0.1.0 population (the image has no curl) ---------------------------------
HDR="$(mktemp)"
status_of() { curl -sS -o /dev/null -w '%{http_code}' "$@"; }
token_of() { sed -n 's/.*#token=\([A-Za-z0-9_-]*\).*/\1/p' | head -n 1; }
cookie_of() { sed -n 's/^[Ss]et-[Cc]ookie: \(__Host-noetelia_session=[^;]*\).*/\1/p' "$HDR" | head -n 1; }
redeem() { # token, password -> status
  curl -sS -o /dev/null -D "$HDR" -w '%{http_code}' -X POST "$(BASE)/api/v1/auth/link/redeem" \
    -H 'content-type: application/json' --data-binary "{\"token\":\"$1\",\"password\":\"$2\"}"
}
login() { # password; headers in $HDR, body on stdout
  curl -sS -D "$HDR" -X POST "$(BASE)/api/v1/auth/login" -H 'content-type: application/json' \
    --data-binary "{\"username\":\"owner\",\"password\":\"$1\"}"
}

V1_TABLES="app_user principal session login_link login_throttle audit_log system_metadata"
snapshot_ids() { # directory: the primary keys of every v0.1.0 table, one file per table
  mkdir -p "$1"
  for t in $V1_TABLES; do
    col=id
    [ "$t" = system_metadata ] && col=key
    [ "$t" = login_throttle ] && col="1" # rows are counters, compared by count
    query "select $col from $t order by 1" >"$1/$t" 2>/dev/null || return 1
  done
}
ids_retained() { # before, after: every earlier row is still there
  for t in $V1_TABLES; do
    [ "$t" = login_throttle ] && continue
    [ -z "$(comm -23 "$1/$t" "$2/$t")" ] || return 1
  done
}
ids_equal() { # before, after
  for t in $V1_TABLES; do cmp -s "$1/$t" "$2/$t" || return 1; done
}
audit_digest() { # md5 over the stable columns of the audit rows that existed before the upgrade
  query "select md5(string_agg(id::text || ':' || action || ':' || occurred_at::text, '|' order by id)) from audit_log where id::text = any(string_to_array('$1', ','))"
}

# =====================================================================================================
step "preflight"
command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || die "docker with the compose plugin is required"
command -v curl >/dev/null || die "curl is required"
use a "$OLD_IMAGE" 0
docker pull "$OLD_IMAGE" >/dev/null 2>&1 || docker image inspect "$OLD_IMAGE" >/dev/null 2>&1 || die "cannot pull $OLD_IMAGE"
OLD_DIGEST="$(docker image inspect "$OLD_IMAGE" --format '{{index .RepoDigests 0}}' 2>/dev/null || echo unknown)"
OLD_REVISION="$(docker image inspect "$OLD_IMAGE" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')"
OLD_ARCH="$(docker image inspect "$OLD_IMAGE" --format '{{.Architecture}}')"
printf 'previous release: %s\n  digest   %s\n  revision %s (%s)\n' "$OLD_IMAGE" "$OLD_DIGEST" "$OLD_REVISION" "$OLD_ARCH" | tee "$OUT/environment.txt"
if TAG_SHA="$(git rev-parse -q --verify 'v0.1.0^{commit}' 2>/dev/null)"; then
  [ "$TAG_SHA" = "$OLD_REVISION" ] && record PRE-1 PASS "the previous image was built from tag v0.1.0 ($TAG_SHA)" \
    || record PRE-1 FAIL "image revision $OLD_REVISION differs from tag v0.1.0 ($TAG_SHA)"
  if git show 'v0.1.0:compose.yaml' | cmp -s - compose.yaml; then
    record PRE-2 PASS "compose.yaml is byte-identical to the one of v0.1.0 (one file serves both releases)"
  else
    record PRE-2 FAIL "compose.yaml differs from v0.1.0: the old phases would not run the released deployment"
  fi
else
  printf 'tag v0.1.0 is not available in this checkout: image revision %s recorded only\n' "$OLD_REVISION" | tee -a "$OUT/environment.txt"
fi
CANDIDATE_REVISION="${CANDIDATE_REVISION:-$(git rev-parse HEAD 2>/dev/null || echo unknown)}"
printf 'candidate: %s (git %s)\n' "$NEW_IMAGE" "$CANDIDATE_REVISION" | tee -a "$OUT/environment.txt"
if [ "${SKIP_BUILD:-}" != 1 ]; then
  docker build -q --build-arg "REVISION=$CANDIDATE_REVISION" --build-arg "VERSION=candidate" -t "$NEW_IMAGE" . >/dev/null || die "the candidate image did not build"
fi
docker image inspect "$NEW_IMAGE" >/dev/null 2>&1 || die "candidate image $NEW_IMAGE is missing"
record PRE-3 PASS "candidate image built from this checkout"

# =====================================================================================================
step "1. populate a v0.1.0 deployment (the released image)"
use a "$OLD_IMAGE" 0
dc up -d --wait --wait-timeout 240 >/dev/null 2>&1 || die "the v0.1.0 stack did not become healthy"
ready || die "v0.1.0 is not ready"
PASSWORD="verify-first-passphrase-$$-lantern"
link="$(dc exec -T app noetelia auth setup 2>/dev/null)" || die "v0.1.0 owner setup failed"
[ "$(redeem "$(printf '%s' "$link" | token_of)" "$PASSWORD")" = 200 ] || die "setup link was refused"
login "$PASSWORD" >/dev/null # an early session: the recovery below ends it, as designed
link="$(dc exec -T app noetelia auth recover 2>/dev/null)" || die "v0.1.0 recovery failed"
PASSWORD="verify-second-passphrase-$$-harbor"
[ "$(redeem "$(printf '%s' "$link" | token_of)" "$PASSWORD")" = 200 ] || die "recovery link was refused"
status_of -X POST "$(BASE)/api/v1/auth/login" -H 'content-type: application/json' --data-binary '{"username":"owner","password":"wrong-password-long-enough"}' >/dev/null
login "$PASSWORD" >/dev/null
SESSION_COOKIE="$(cookie_of)"
[ -n "$SESSION_COOKIE" ] || die "no session after the v0.1.0 population"
login "$PASSWORD" >/dev/null # a second concurrent session
query "insert into system_metadata (key, value) values ('upgrade-verify-marker', 'v0.1.0')" >/dev/null
V1_MIGRATIONS="$(query "select string_agg(name, ',' order by name) from kysely_migration")"
assert V1-1 "v0.1.0 recorded exactly 0001_baseline, 0002_identity, 0003_audit_log" test "$V1_MIGRATIONS" = "0001_baseline,0002_identity,0003_audit_log"
snapshot_ids "$WORK/ids/v1" || die "cannot snapshot the v0.1.0 tables"
V1_ROWS="$(for t in app_user session audit_log; do printf '%s=%s ' "$t" "$(wc -l <"$WORK/ids/v1/$t" | tr -d ' ')"; done)"
INSTANCE_ID="$(query "select value from system_metadata where key = 'instance_id'")"
V1_IDS_CSV="$(paste -sd, "$WORK/ids/v1/audit_log")"
V1_AUDIT_DIGEST="$(audit_digest "$V1_IDS_CSV")"
record V1-2 PASS "populated v0.1.0: $V1_ROWS instance_id=$INSTANCE_ID"
printf 'populated v0.1.0 database: %s\n' "$V1_ROWS" >>"$OUT/environment.txt"

step "2. pre-upgrade backup (database dump + media volume), taken from the stopped v0.1.0 application"
backup_to "$WORK/pre" || die "the pre-upgrade backup failed"
assert BK-1 "pre-upgrade dump is a valid custom-format archive" docker run --rm -v "$WORK/pre:/b:ro" "$PG_IMAGE" pg_restore --list /b/db.dump
cat "$WORK/pre/SHA256SUMS" >>"$OUT/environment.txt"

# =====================================================================================================
step "3. upgrade: the candidate image on the v0.1.0 volumes"
use a "$NEW_IMAGE" 0
START="$(date +%s)"
ready || { dc logs --no-color --tail=40 app >&2; die "the candidate did not become ready on the v0.1.0 database"; }
record UP-0 PASS "upgrade completed and /health/ready is green after $(($(date +%s) - START)) s (pull excluded)"
V2_MIGRATIONS="$(query "select string_agg(name, ',' order by name) from kysely_migration")"
EXPECTED="$(ls apps/server/src/db/migrations | sed 's/\.ts$//' | sort | paste -sd, -)"
assert UP-1 "the nine migrations are recorded in order ($V2_MIGRATIONS)" test "$V2_MIGRATIONS" = "$EXPECTED"
snapshot_ids "$WORK/ids/v2" || die "cannot snapshot after the upgrade"
assert UP-2 "every v0.1.0 row (users, principals, sessions, links, audit, metadata) survived with its ID" ids_retained "$WORK/ids/v1" "$WORK/ids/v2"
assert UP-3 "the audit entries of v0.1.0 are unchanged (id, action, time)" test "$(audit_digest "$V1_IDS_CSV")" = "$V1_AUDIT_DIGEST"
assert UP-4 "the instance ID is unchanged" test "$(query "select value from system_metadata where key = 'instance_id'")" = "$INSTANCE_ID"
assert UP-5 "the v0.1.0 marker row is unchanged" test "$(query "select value from system_metadata where key = 'upgrade-verify-marker'")" = "v0.1.0"
assert UP-6 "the old owner password signs in on the upgraded instance" test "$(status_of -X POST "$(BASE)/api/v1/auth/login" -H 'content-type: application/json' --data-binary "{\"username\":\"owner\",\"password\":\"$PASSWORD\"}")" = 200
assert UP-7 "a session of the old release is still valid" test "$(status_of -H "cookie: $SESSION_COOKIE" "$(BASE)/api/v1/auth/session")" = 200
assert UP-8 "the knowledge schema is there (article, search index, trash tables)" test "$(query "select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('article','section','claim','source','media','revision','trash_entry')")" = 7
assert UP-9 "the extension of the search migration is installed" test "$(query "select count(*) from pg_extension where extname = 'pg_trgm'")" = 1

step "4. integrated knowledge workflows on the upgraded instance"
workflow run >"$OUT/workflow-run.json" 2>"$OUT/workflow-run.log"
WF_STATUS=$?
grep -E '^(ok  |FAIL)' "$OUT/workflow-run.log" | sed 's/^/  /'
WF_OK="$(grep -c '^ok  ' "$OUT/workflow-run.log")"
WF_FAIL="$(grep -c '^FAIL' "$OUT/workflow-run.log")"
if [ "$WF_STATUS" = 0 ] && [ "$WF_FAIL" = 0 ] && [ "$WF_OK" -gt 0 ]; then
  record WF-1 PASS "$WF_OK workflow checks passed on the upgraded instance"
else
  record WF-1 FAIL "workflow driver exit $WF_STATUS, $WF_OK ok, $WF_FAIL failed (see workflow-run.log)"
fi
STATE="$(sed -n '1s/^{"state":\(.*\),"checks":.*$/\1/p' "$OUT/workflow-run.json")"
[ -n "$STATE" ] || die "the workflow driver printed no state"
FINDINGS="$(sed -n 's/.*"findings":\(\[.*\]\)}$/\1/p' "$OUT/workflow-run.json")"
printf 'findings reported by the driver: %s\n' "${FINDINGS:-[]}" | tee -a "$OUT/environment.txt"
assert WF-2 "the driver's own audit trail exists (article, section, revision, trash and purge entries)" test "$(query "select count(distinct action) from audit_log where action like 'article.%' or action like 'section.%' or action like 'trash.%' or action like 'revision.%' or action like 'media.%'")" -ge 4
assert WF-3 "media garbage collection dry run reports and changes nothing (exit 0)" dc exec -T app noetelia media gc --dry-run

step "5. reverse migration is unsupported: the v0.1.0 image against the migrated database"
dc stop app >/dev/null 2>&1
BEFORE_REV="$(query "select string_agg(name, ',' order by name) from kysely_migration")"
IMAGE="$OLD_IMAGE"
# the previous release would serve if the downgrade were accepted: bound the run, and let a hang fail
export -f dc
export P IMAGE PORT
timeout 180 bash -c 'dc run --rm -T --no-deps app' >"$OUT/reverse-start.log" 2>&1
REV_STATUS=$?
IMAGE="$NEW_IMAGE"
assert REV-1 "the v0.1.0 image exits with status 1 on a database migrated by the candidate (exit $REV_STATUS)" test "$REV_STATUS" = 1
assert REV-1b "its log names the migration history as the reason" grep -qi 'migration' "$OUT/reverse-start.log"
assert REV-2 "it never opened its HTTP listener" test "$(grep -c 'Server listening' "$OUT/reverse-start.log")" = 0
assert REV-3 "the refused start left the migration history untouched" test "$(query "select string_agg(name, ',' order by name) from kysely_migration")" = "$BEFORE_REV"
grep -m1 -i 'migrat' "$OUT/reverse-start.log" | cut -c1-300 | sed 's/^/  refusal: /' | tee -a "$OUT/environment.txt"
ready || die "the candidate does not return to ready after the refused downgrade"
record REV-4 PASS "the candidate resumes service on the same database after the refused downgrade"

step "6. backup of the upgraded instance (database dump + media volume)"
backup_to "$WORK/post" || die "the post-upgrade backup failed"
assert BK-2 "the post-upgrade media archive holds the uploaded files" test -s "$WORK/post/media.sums"
cat "$WORK/post/SHA256SUMS" >>"$OUT/environment.txt"
MEDIA_FILES="$(wc -l <"$WORK/post/media.sums" | tr -d ' ')"
printf 'media files in the volume: %s\n' "$MEDIA_FILES" >>"$OUT/environment.txt"
teardown a

# =====================================================================================================
step "7. recovery from the PRE-upgrade backup, fresh volumes, previous release"
use b "$OLD_IMAGE" 1
START="$(date +%s)"
prepare_empty_stack || die "cannot prepare the recovery stack"
restore_db "$WORK/pre" && record RC-0 PASS "pre-upgrade dump restored with pg_restore" || die "pg_restore of the pre-upgrade dump failed"
restore_media "$WORK/pre" || die "cannot restore the pre-upgrade media archive"
ready || { dc logs --no-color --tail=40 app >&2; die "v0.1.0 did not become ready on the restored pre-upgrade backup"; }
record RC-1 PASS "v0.1.0 is ready on the restored backup after $(($(date +%s) - START)) s"
snapshot_ids "$WORK/ids/restored1" || die "cannot snapshot the restored database"
assert RC-2 "restored v0.1.0 tables hold exactly the rows of the backup (users, sessions, audit)" ids_equal "$WORK/ids/v1" "$WORK/ids/restored1"
assert RC-3 "the restored audit entries are unchanged" test "$(audit_digest "$V1_IDS_CSV")" = "$V1_AUDIT_DIGEST"
assert RC-4 "the restored instance has none of the knowledge tables of the failed upgrade path" test "$(query "select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'article'")" = 0
assert RC-5 "the owner signs in with the password of the backup" test "$(status_of -X POST "$(BASE)/api/v1/auth/login" -H 'content-type: application/json' --data-binary "{\"username\":\"owner\",\"password\":\"$PASSWORD\"}")" = 200
assert RC-6 "the knowledge API does not exist on the restored v0.1.0 (content created after the backup is gone, as designed)" test "$(status_of -H "cookie: $SESSION_COOKIE" "$(BASE)/api/v1/articles")" = 404
step "7b. forward fix: upgrade the restored database again with the candidate"
use b "$NEW_IMAGE" 1
ready || die "the candidate did not become ready on the restored pre-upgrade database"
assert RC-7 "the restored database upgrades again to the nine migrations" test "$(query "select string_agg(name, ',' order by name) from kysely_migration")" = "$EXPECTED"
snapshot_ids "$WORK/ids/restored2" || die "cannot snapshot after the second upgrade"
assert RC-8 "the rows of the backup survive the second upgrade" ids_retained "$WORK/ids/v1" "$WORK/ids/restored2"
teardown b

# =====================================================================================================
step "8. database restored WITHOUT its media volume: detected, never served as success"
use c "$NEW_IMAGE" 2
prepare_empty_stack || die "cannot prepare the media-less recovery stack"
restore_db "$WORK/post" || die "pg_restore of the post-upgrade dump failed"
ready || die "the candidate did not become ready on the restored post-upgrade database"
MEDIA_ID="$(printf '%s' "$STATE" | sed -n 's/.*"media":{"id":"\([^"]*\)".*/\1/p')"
workflow verify -e "STATE=$STATE" >"$OUT/verify-without-media.json" 2>"$OUT/verify-without-media.log"
NOMEDIA_STATUS=$?
assert MD-1 "verification fails when the media volume is missing (exit $NOMEDIA_STATUS)" test "$NOMEDIA_STATUS" -ne 0
assert MD-2 "it is the media bytes that fail, not the database content" grep -q '^FAIL retained: every media rendition' "$OUT/verify-without-media.log"
assert MD-3 "no content check other than the media bytes failed" test "$(grep -c '^FAIL' "$OUT/verify-without-media.log")" = 1
teardown c

step "9. recovery from the POST-upgrade backup: retained content and associated media"
use d "$NEW_IMAGE" 3
START="$(date +%s)"
prepare_empty_stack || die "cannot prepare the recovery stack"
restore_db "$WORK/post" && record RC-9 PASS "post-upgrade dump restored with pg_restore" || die "pg_restore of the post-upgrade dump failed"
restore_media "$WORK/post" || die "cannot restore the post-upgrade media archive"
ready || { dc logs --no-color --tail=40 app >&2; die "the candidate did not become ready on the restored database and media"; }
record RC-10 PASS "the candidate is ready on the restored backup after $(($(date +%s) - START)) s"
assert RC-11 "the media volume is byte-identical to the volume at backup time (sha256 of every file)" test "$(media_sums | sha256sum | cut -d' ' -f1)" = "$(sha256sum <"$WORK/post/media.sums" | cut -d' ' -f1)"
workflow verify -e "STATE=$STATE" >"$OUT/verify-restored.json" 2>"$OUT/verify-restored.log"
VERIFY_STATUS=$?
grep -E '^(ok  |FAIL)' "$OUT/verify-restored.log" | sed 's/^/  /'
V_OK="$(grep -c '^ok  ' "$OUT/verify-restored.log")"
V_FAIL="$(grep -c '^FAIL' "$OUT/verify-restored.log")"
if [ "$VERIFY_STATUS" = 0 ] && [ "$V_FAIL" = 0 ] && [ "$V_OK" -gt 0 ]; then
  record RC-12 PASS "$V_OK retention checks passed: content, revisions, claims, citations, sources, tags, relationships, trash, search and every media rendition"
else
  record RC-12 FAIL "verification exit $VERIFY_STATUS, $V_OK ok, $V_FAIL failed (see verify-restored.log)"
fi
assert RC-13 "media garbage collection dry run runs on the restored instance" dc exec -T app noetelia media gc --dry-run
assert RC-14 "the restored instance accepts new writes (a folder and an article are created)" workflow write
teardown d

finish 0
