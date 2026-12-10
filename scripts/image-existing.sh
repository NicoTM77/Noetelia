#!/usr/bin/env bash
# Reuse of an earlier publication of the same commit (PRC-CI-008, D-058; docs/CI_CD.md §4): the
# immutable tags (`sha-<short>`, `X.Y.Z`) are never re-pointed to a new build. If any of them already
# exists for this commit, the existing manifest is the one to publish (and to record in the release
# notes); a rebuild of the same commit produces different digests and must not replace it.
#
# usage: scripts/image-existing.sh <image> <full-commit-sha> <immutable-tag>...
# stdout (key=value lines, for $GITHUB_OUTPUT):
#   reuse=false                                       none of the tags exists: publish the new build
#   reuse=true, index-digest, amd64-digest,           at least one exists for this commit and all of
#   arm64-digest                                      those resolve to the same two-platform manifest
# Exit codes: 0 decided; 1 a tag exists for another commit or the existing tags disagree (nothing
# may be published); 2 the registry state could not be determined (never treated as absent).
# Needs `docker buildx` and, for a private package, a prior `docker login`.
set -euo pipefail

if [ "$#" -lt 3 ]; then
  echo "usage: $0 <image> <full-commit-sha> <immutable-tag>..." >&2
  exit 2
fi
image="$1"
commit="$2"
shift 2
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

manifests=""
for tag in "$@"; do
  state=0
  verdict="$(bash "$here/image-tag-guard.sh" "${image}:${tag}" "$commit")" || state=$?
  case "$state" in
    0) ;;
    1)
      echo "image-existing: ${image}:${tag} exists for a different commit; never replaced" >&2
      exit 1
      ;;
    *) exit 2 ;;
  esac
  [ "$verdict" = "same" ] || continue
  manifest="$(docker buildx imagetools inspect "${image}:${tag}" --format '{{json .Manifest}}')" || exit 2
  manifests="${manifests}${manifest}"$'\n'
done

if [ -z "$manifests" ]; then
  echo "reuse=false"
  exit 0
fi
found="$(printf '%s' "$manifests" | node "$here/release-lib.js" existing)" || exit 1
echo "reuse=true"
printf '%s\n' "$found"
