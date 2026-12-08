#!/usr/bin/env bash
# Compose smoke test (NFR-DEP-001/002, NFR-REL-002; docs/DEPLOYMENT.md §6):
#   clean `docker compose up` -> readiness green -> data written -> restart and down/up
#   -> data still there, readiness green again.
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
[ "$(query "select count(*) from kysely_migration")" = "1" ] || fail "unexpected migration history"
echo "ok"

printf '\nSMOKE OK (project %s)\n' "$PROJECT"
