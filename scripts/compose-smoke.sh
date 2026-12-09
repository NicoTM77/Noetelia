#!/usr/bin/env bash
# Compose smoke test (NFR-DEP-001/002, NFR-REL-002; docs/DEPLOYMENT.md §6):
#   clean `docker compose up` -> readiness green -> data written -> restart and down/up
#   -> data still there, readiness green again; owner setup/recovery through the CLI inside the
#   container, then login, CSRF, session and logout over HTTP (FR-AUTH-002/006, D-036).
# Uses a throw-away project and port; removes only its own containers, networks and volumes.
#
# usage: scripts/compose-smoke.sh            (needs docker with the compose plugin and curl)
#        SMOKE_PORT=3199 KEEP=1 scripts/compose-smoke.sh   (KEEP=1 leaves the project running)
set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT="noetelia-smoke-$$"
export NOETELIA_HTTP_PORT="${SMOKE_PORT:-3199}"
export NOETELIA_HTTP_BIND=127.0.0.1
compose() { docker compose -p "$PROJECT" "$@"; }
step() { printf '\n== %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; compose logs --no-color --tail=60 >&2 || true; exit 1; }

cleanup() {
  if [ "${KEEP:-}" = "1" ]; then
    printf '\nKEEP=1: project %s left running (docker compose -p %s down -v to remove)\n' "$PROJECT" "$PROJECT"
  else
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

query() { compose exec -T db psql -U noetelia -d noetelia -Atc "$1"; }

wait_ready() {
  # `--wait` returns when the app container is healthy, i.e. liveness AND readiness answered.
  compose up -d --wait --wait-timeout 240 >/dev/null || fail "stack did not become healthy"
  local body
  body="$(curl -fsS "http://127.0.0.1:${NOETELIA_HTTP_PORT}/health/ready")" || fail "/health/ready is not green"
  printf 'readiness: %s\n' "$body"
  case "$body" in *'"status":"ready"'*) ;; *) fail "unexpected readiness body" ;; esac
  curl -fsS "http://127.0.0.1:${NOETELIA_HTTP_PORT}/health/live" >/dev/null || fail "/health/live is not green"
}

step "clean start (docker compose up --build)"
compose up -d --build --wait --wait-timeout 240 >/dev/null || fail "initial start failed"
wait_ready

step "database is private (no published port)"
bindings="$(docker inspect -f '{{json .HostConfig.PortBindings}}' "$(compose ps -q db)")"
[ "$bindings" = "{}" ] || fail "PostgreSQL publishes ports: $bindings"
echo "ok: db publishes no port"

step "write data"
instance_id="$(query "select value from system_metadata where key = 'instance_id'")"
[ -n "$instance_id" ] || fail "baseline migration did not create instance_id"
query "insert into system_metadata (key, value) values ('smoke-marker', 'persisted')" >/dev/null
printf 'instance_id=%s\n' "$instance_id"

step "docker compose restart"
compose restart >/dev/null
wait_ready
[ "$(query "select value from system_metadata where key = 'instance_id'")" = "$instance_id" ] || fail "instance_id changed after restart"
[ "$(query "select value from system_metadata where key = 'smoke-marker'")" = "persisted" ] || fail "marker lost after restart"
echo "ok: data survived restart"

step "docker compose down (volumes kept) and up again"
compose down >/dev/null
wait_ready
[ "$(query "select value from system_metadata where key = 'instance_id'")" = "$instance_id" ] || fail "instance_id changed after down/up"
[ "$(query "select value from system_metadata where key = 'smoke-marker'")" = "persisted" ] || fail "marker lost after down/up"
echo "ok: data survived down/up"

step "migrations were applied exactly once"
[ "$(query "select count(*) > 0 and count(*) = count(distinct name) from kysely_migration")" = "t" ] \
  || fail "unexpected migration history"
echo "ok"

BASE="http://127.0.0.1:${NOETELIA_HTTP_PORT}"
ORIGIN="http://localhost:${NOETELIA_HTTP_PORT}" # the compose default PUBLIC_ORIGIN
PASSWORD="smoke-test-passphrase-$$-lantern"
HDR="$(mktemp)"
trap 'rm -f "$HDR"; cleanup' EXIT
json() { printf '%s' "$1"; }
token_of() { sed -n 's/.*#token=\([A-Za-z0-9_-]*\).*/\1/p' | head -n 1; }
status_of() { curl -sS -o /dev/null -w '%{http_code}' "$@"; }
login_body() { printf '{"username":"owner","password":"%s"}' "$1"; }
redeem() { # $1 = token; prints the status code, response headers in $HDR
  curl -sS -o /dev/null -D "$HDR" -w '%{http_code}' -X POST "$BASE/api/v1/auth/link/redeem" \
    -H 'content-type: application/json' --data-binary "{\"token\":\"$1\",\"password\":\"$PASSWORD\"}"
}
cookie_of() { sed -n 's/^[Ss]et-[Cc]ookie: \(__Host-noetelia_session=[^;]*\).*/\1/p' "$HDR" | head -n 1; }
login() { # $1 = password; body on stdout, response headers in $HDR
  curl -sS -D "$HDR" -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
    --data-binary "$(login_body "$1")"
}

step "sign-in pages are served by the image with the approved headers (D-082)"
CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
for path in /login /auth/link /auth/assets/auth.js /auth/assets/auth.css; do
  [ "$(curl -sS -o /dev/null -D "$HDR" -w '%{http_code}' "$BASE$path")" = "200" ] || fail "$path was not served"
  tr -d '\r' <"$HDR" | grep -qixF "content-security-policy: $CSP" || fail "$path: Content-Security-Policy differs from the approved profile"
  grep -qi '^referrer-policy: no-referrer' "$HDR" || fail "$path: Referrer-Policy"
  grep -qi '^cache-control: no-store' "$HDR" || fail "$path: Cache-Control"
  grep -qi '^x-content-type-options: nosniff' "$HDR" || fail "$path: X-Content-Type-Options"
done
echo "ok: four URLs, exact CSP and header profile"

step "owner setup through the CLI inside the container"
link="$(compose exec -T app noetelia auth setup 2>/dev/null)" || fail "noetelia auth setup failed"
case "$link" in "$ORIGIN"/auth/link#token=*) ;; *) fail "unexpected setup link shape" ;; esac
token="$(printf '%s' "$link" | token_of)"
[ "$(redeem "$token")" = "200" ] || fail "setup link was not accepted"
[ -n "$(cookie_of)" ] || fail "no session cookie after setup"
[ "$(redeem "$token")" = "401" ] || fail "setup link is not single-use"
compose exec -T app noetelia auth setup >/dev/null 2>&1 && fail "setup is possible after the owner has a password"
echo "ok: owner created, link single-use, setup refused afterwards"

step "login, session and logout over HTTP"
[ "$(status_of -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  --data-binary "$(login_body wrong-password-long-enough)")" = "401" ] || fail "wrong password was not answered with 401"
body="$(login "$PASSWORD")" || fail "login failed"
cookie="$(cookie_of)"; [ -n "$cookie" ] || fail "no session cookie after login"
grep -qi '^set-cookie:.*; Secure; HttpOnly; SameSite=Lax' "$HDR" || fail "session cookie attributes"
csrf="$(printf '%s' "$body" | sed -n 's/.*"csrf_token":"\([^"]*\)".*/\1/p')"
[ -n "$csrf" ] || fail "no csrf token in the login response"
[ "$(status_of -H "cookie: $cookie" "$BASE/api/v1/auth/session")" = "200" ] || fail "session not accepted"
[ "$(status_of -X POST -H "cookie: $cookie" -H "origin: $ORIGIN" "$BASE/api/v1/auth/logout")" = "403" ] \
  || fail "logout without a CSRF token was not refused"
[ "$(status_of -X POST -H "cookie: $cookie" -H "origin: $ORIGIN" -H "x-csrf-token: $csrf" \
  "$BASE/api/v1/auth/logout")" = "204" ] || fail "logout failed"
[ "$(status_of -H "cookie: $cookie" "$BASE/api/v1/auth/session")" = "401" ] || fail "revoked session still accepted"
echo "ok: login, CSRF, logout"

step "owner recovery through the CLI revokes sessions only when the link is used"
login "$PASSWORD" >/dev/null
cookie="$(cookie_of)"
link="$(compose exec -T app noetelia auth recover 2>/dev/null)" || fail "noetelia auth recover failed"
[ "$(status_of -H "cookie: $cookie" "$BASE/api/v1/auth/session")" = "200" ] \
  || fail "issuing a recovery link revoked a session"
OLD_PASSWORD="$PASSWORD"
PASSWORD="smoke-test-new-passphrase-$$-harbor"
[ "$(redeem "$(printf '%s' "$link" | token_of)")" = "200" ] || fail "recovery link was not accepted"
[ "$(status_of -H "cookie: $cookie" "$BASE/api/v1/auth/session")" = "401" ] \
  || fail "recovery did not revoke the earlier session"
[ "$(status_of -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
  --data-binary "$(login_body "$OLD_PASSWORD")")" = "401" ] || fail "the old password still works"
[ "$(query "select count(*) from audit_log where action = 'auth.link.redeemed'")" = "2" ] \
  || fail "audit entries for the redeemed links are missing"
[ "$(query "select count(*) from audit_log where metadata::text like '%${PASSWORD}%' or metadata::text like '%${OLD_PASSWORD}%' or metadata::text like '%${token}%'")" = "0" ] \
  || fail "a secret was found in the audit log"
echo "ok: recovery, audit"

printf '\nSMOKE OK (project %s)\n' "$PROJECT"
