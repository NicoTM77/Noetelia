#!/usr/bin/env bash
# Release preparation (D-057, D-058; PRC-CI-008/009, PRC-REL-002; docs/RELEASE_MANAGEMENT.md §2,
# docs/CI_CD.md §4–§5). Shared by release.yml (real run) and the pull-request "Release dry run":
#
#   1. the version is read from package.json of the checked-out commit, never from a Git tag
#      (PRC-CI-009), and must be a plain SemVer X.Y.Z of at least 0.1.0 (D-057);
#   2. the Git tag vX.Y.Z must not exist for another commit (never moved);
#   3. the image tag X.Y.Z must not exist for another commit (never silently replaced); a tag
#      that already points to this commit is accepted, so a re-run completes a partial release;
#   4. the changelog must have a section for the version (the GitHub Release is built from it).
#
# DRY_RUN=true  reports every problem as a warning and exits 0 (pull requests, workflow_dispatch).
# DRY_RUN=false any problem fails the run, and nothing continues to publication.
# Writes version, revision and short to $GITHUB_OUTPUT when set. Needs `docker buildx` and a prior
# `docker login ghcr.io` (read access is enough). Environment: GITHUB_REPOSITORY, GITHUB_SHA,
# IMAGE (default ghcr.io/nicotm77/noetelia), CHANGELOG (default CHANGELOG.md).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$here/.."

image="${IMAGE:-ghcr.io/nicotm77/noetelia}"
dry_run="${DRY_RUN:-false}"
changelog="${CHANGELOG:-CHANGELOG.md}"
problems=0

problem() {
  problems=$((problems + 1))
  if [ "$dry_run" = "true" ]; then
    echo "::warning title=Release dry run::$*"
  else
    echo "::error title=Release preparation::$*"
  fi
}

meta="$(node scripts/release-lib.js meta)"
value() { printf '%s\n' "$meta" | sed -n "s/^$1=//p"; }
version="$(value version)"
revision="$(value revision)"
short="$(value short)"
echo "version=${version} revision=${revision} dry_run=${dry_run}"

# The first release is 0.1.0 (D-057): anything below it (0.0.x, including the 0.0.0 placeholder) is
# not a released version.
case "$version" in
  0.0.*)
    problem "package.json has version ${version}, below the first release 0.1.0; the release-preparation PR must set the released version (D-057)"
    ;;
esac

state=0
tag_state="$(bash scripts/git-tag-guard.sh "v${version}" "$revision")" || state=$?
case "$state" in
  0) echo "git tag v${version}: ${tag_state}" ;;
  1) problem "git tag v${version} exists for a different commit; never moved (PRC-CI-008)" ;;
  *) problem "cannot read the git tags of ${GITHUB_REPOSITORY:-the repository}" ;;
esac

state=0
image_state="$(bash scripts/image-tag-guard.sh "${image}:${version}" "$revision")" || state=$?
case "$state" in
  0) echo "image tag ${image}:${version}: ${image_state}" ;;
  1) problem "image tag ${image}:${version} exists for a different commit; never replaced (PRC-CI-008)" ;;
  *) problem "cannot determine the state of ${image}:${version}" ;;
esac

if [ -f "$changelog" ] && node scripts/release-lib.js changelog "$version" "$changelog" >/dev/null; then
  echo "changelog: section for ${version} found in ${changelog}"
else
  problem "no usable changelog section for ${version} in ${changelog} (finalized in the release-preparation PR, D-057)"
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  {
    echo "version=${version}"
    echo "revision=${revision}"
    echo "short=${short}"
  } >> "$GITHUB_OUTPUT"
fi

if [ "$problems" -gt 0 ]; then
  if [ "$dry_run" = "true" ]; then
    echo "dry run: ${problems} problem(s) would stop a real release"
    exit 0
  fi
  exit 1
fi
echo "release preparation OK"
