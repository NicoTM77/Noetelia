#!/usr/bin/env bash
# Tag integrity guard (PRC-CI-008; docs/CI_CD.md §4): a registry tag may only be (re)published for
# the commit it already points to; it is never silently replaced with different content.
#
# usage: scripts/image-tag-guard.sh <image:tag> <full-commit-sha>
# prints and exits:  absent    (0)  the tag does not exist yet
#                    same      (0)  it exists and every image in it was built from <commit>
#                    different (1)  it exists for another commit (or carries no revision label)
#                    (anything else, 2)  the state could not be determined (never treated as absent)
# Needs `docker buildx` (preinstalled on GitHub-hosted runners) and, for a private package, a prior
# `docker login`. SCRIPT_DIR/release-lib.js does the label comparison.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <image:tag> <full-commit-sha>" >&2
  exit 2
fi
ref="$1"
commit="$2"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

status=0
inspect="$(docker buildx imagetools inspect --format '{{json .Image}}' "$ref" 2>&1)" || status=$?
if [ "$status" -ne 0 ]; then
  # Only an explicit "does not exist" answer counts as absent. An authorization or network error
  # must not be read as "free to publish".
  if printf '%s' "$inspect" | grep -Eiq 'not found|manifest unknown|name unknown'; then
    echo absent
    exit 0
  fi
  printf '%s\n' "$inspect" >&2
  echo "image-tag-guard: cannot determine the state of $ref" >&2
  exit 2
fi

verdict="$(printf '%s' "$inspect" | node "$here/release-lib.js" revisions "$commit")"
echo "$verdict"
[ "$verdict" = "same" ]
