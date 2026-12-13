#!/usr/bin/env bash
# Native smoke test of one image (D-010; docs/CI_CD.md §3; NFR-DEP-001): the container starts as an
# unprivileged user on the expected architecture, runs its migrations against an empty PostgreSQL
# 18 database, and answers the liveness and readiness endpoints. Uses a throw-away network and
# containers named after this process and removes only those.
#
# usage: scripts/image-smoke.sh <image-ref> <amd64|arm64>
# Needs docker and curl; the image must already be available to the local daemon.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <image-ref> <amd64|arm64>" >&2
  exit 2
fi
image="$1"
arch="$2"

# Same digest-pinned PostgreSQL 18 image as the CI service container (D-042, D-058).
postgres_image="${POSTGRES_IMAGE:-postgres:18-alpine@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411}"
run="noetelia-smoke-$$"
network="$run"
db="$run-db"
app="$run-app"
# The media volume the application insists on writing to at start-up (compose.yaml mounts the same).
media="$run-media"
# Random throw-away password: it only protects a container that is private to this network.
password="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"

step() { printf '\n== %s\n' "$*"; }
fail() {
  printf 'SMOKE FAIL (%s): %s\n' "$arch" "$*" >&2
  docker logs --tail 80 "$app" >&2 2>&1 || true
  docker logs --tail 20 "$db" >&2 2>&1 || true
  exit 1
}
cleanup() {
  docker rm -f -v "$app" "$db" >/dev/null 2>&1 || true
  docker volume rm "$media" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT

step "image metadata"
actual_arch="$(docker image inspect --format '{{.Architecture}}' "$image")"
[ "$actual_arch" = "$arch" ] || fail "image architecture is '$actual_arch', expected '$arch'"
user="$(docker image inspect --format '{{.Config.User}}' "$image")"
case "$user" in '' | 0 | root | 0:* | root:*) fail "image runs as root (User='$user')" ;; esac
revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")"
version="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$image")"
[ -n "$revision" ] && [ -n "$version" ] || fail "OCI revision/version labels are missing"
printf 'architecture=%s user=%s version=%s revision=%s\n' "$actual_arch" "$user" "$version" "$revision"

step "start PostgreSQL (empty database)"
docker network create "$network" >/dev/null
docker run -d --name "$db" --network "$network" --network-alias db \
  -e POSTGRES_DB=noetelia -e POSTGRES_USER=noetelia -e POSTGRES_PASSWORD="$password" \
  "$postgres_image" >/dev/null
# Probe over TCP: the temporary server of the image's first-start initialization listens on the
# Unix socket only, so a socket-based check can succeed just before that server is shut down.
db_ready() { docker exec "$db" pg_isready -h 127.0.0.1 -U noetelia -d noetelia >/dev/null 2>&1; }
for _ in $(seq 1 90); do
  db_ready && break
  sleep 1
done
db_ready || fail "PostgreSQL did not become ready"

step "start the application (hardened like compose.yaml)"
docker run -d --name "$app" --network "$network" \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$media:/data/media" \
  -p 127.0.0.1::3000 \
  -e DATABASE_HOST=db -e DATABASE_PORT=5432 -e DATABASE_NAME=noetelia -e DATABASE_USER=noetelia \
  -e DATABASE_PASSWORD="$password" \
  -e PUBLIC_ORIGIN="http://localhost:3000" \
  "$image" >/dev/null
[ "$(docker exec "$app" id -u)" != "0" ] || fail "the container process runs as root"
port="$(docker port "$app" 3000/tcp | head -n 1 | sed 's/.*://')"
[ -n "$port" ] || fail "cannot determine the published port"

step "liveness and readiness (migrations on an empty database)"
base="http://127.0.0.1:${port}"
live=0
for _ in $(seq 1 90); do
  if curl -fsS --max-time 3 "$base/health/live" >/dev/null 2>&1; then live=1; break; fi
  [ "$(docker inspect -f '{{.State.Running}}' "$app")" = "true" ] || fail "the container exited"
  sleep 1
done
[ "$live" = "1" ] || fail "/health/live did not answer within 90 s"
echo "live: ok"
ready=""
for _ in $(seq 1 60); do
  ready="$(curl -fsS --max-time 3 "$base/health/ready" 2>/dev/null || true)"
  case "$ready" in *'"status":"ready"'*) break ;; esac
  sleep 1
done
case "$ready" in *'"status":"ready"'*) ;; *) fail "/health/ready is not green (last answer: '$ready')" ;; esac
echo "ready: $ready"

step "owner CLI wrapper (D-036)"
docker exec "$app" noetelia --help >/dev/null || fail "the noetelia CLI wrapper does not run"
echo "noetelia --help: ok"

printf '\nSMOKE OK (%s, %s)\n' "$arch" "$image"
