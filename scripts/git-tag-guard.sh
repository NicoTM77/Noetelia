#!/usr/bin/env bash
# Git tag integrity guard (PRC-CI-008, D-057/D-058; docs/CI_CD.md §4): a release tag `vX.Y.Z` may
# only exist for the commit being released; it is never moved.
#
# usage: scripts/git-tag-guard.sh <tag> <full-commit-sha> [remote]
#   remote defaults to https://github.com/$GITHUB_REPOSITORY.git
# prints and exits:  absent (0)  no such tag
#                    same (0)    the tag (annotated or lightweight) points to <commit>
#                    different (1)  it points elsewhere
#                    (anything else, 2)  the remote could not be read
set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "usage: $0 <tag> <full-commit-sha> [remote]" >&2
  exit 2
fi
tag="$1"
commit="$2"
remote="${3:-https://github.com/${GITHUB_REPOSITORY:?GITHUB_REPOSITORY or a remote argument is required}.git}"

if ! refs="$(git ls-remote --tags "$remote" "refs/tags/${tag}" "refs/tags/${tag}^{}")"; then
  echo "git-tag-guard: cannot read tags of ${remote}" >&2
  exit 2
fi
if [ -z "$refs" ]; then
  echo absent
  exit 0
fi
# An annotated tag lists the tag object and, with ^{}, the commit it points to; use the latter.
target="$(printf '%s\n' "$refs" | awk -v t="refs/tags/${tag}^{}" '$2 == t { print $1 }')"
[ -n "$target" ] || target="$(printf '%s\n' "$refs" | awk -v t="refs/tags/${tag}" '$2 == t { print $1 }')"
if [ "$target" = "$commit" ]; then
  echo same
else
  echo different
  exit 1
fi
