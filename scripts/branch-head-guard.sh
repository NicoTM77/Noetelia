#!/usr/bin/env bash
# Stale-publication guard (PRC-CI-007; docs/CI_CD.md §4): succeeds only if <sha> is still the head
# of <branch>. Run immediately before a tag such as `:dev` moves, so that an older run can never
# overwrite a newer one. Needs the GitHub CLI with GH_TOKEN (contents: read) and GITHUB_REPOSITORY.
#
# usage: scripts/branch-head-guard.sh <branch> <full-commit-sha>
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <branch> <full-commit-sha>" >&2
  exit 2
fi
branch="$1"
sha="$2"

head="$(gh api "repos/${GITHUB_REPOSITORY}/git/ref/heads/${branch}" --jq .object.sha)"
if ! printf '%s' "$head" | grep -Eq '^[0-9a-f]{40}$'; then
  echo "branch-head-guard: cannot read the head of ${branch}" >&2
  exit 2
fi
if [ "$head" != "$sha" ]; then
  echo "branch-head-guard: ${sha} is no longer the head of ${branch} (now ${head}); not publishing" >&2
  exit 1
fi
echo "${sha} is the head of ${branch}"
