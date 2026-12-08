#!/usr/bin/env bash
# DCO sign-off check (D-063; docs/CI_CD.md §2; docs/GIT_WORKFLOW.md).
#
# Every non-merge commit in BASE..HEAD must carry a `Signed-off-by: Name <email>` trailer whose
# e-mail address equals the commit author's e-mail (`git commit -s` produces exactly that).
# Merge commits (release and back-merge PRs, D-057) are not checked; the commits they bring in were
# checked in their own PRs.
#
# Commits reachable from DCO_BASELINE are exempt: the planning history that predates D-063/D-080
# (implementation start) and cannot be rewritten.
#
# DCO_EXEMPT_COMMITS lists individual commits (full 40-character SHA-1, space-separated) that are
# exempt although they fall in the range. It exists for squash commits already merged to `develop`
# whose sign-off e-mail differs from the author e-mail (the merger wrote it by hand) and that cannot
# be rewritten: a release PR (develop -> main) re-checks every such commit. A SHA identifies exactly
# one immutable commit, so an entry never excuses any other or future commit. Do not add entries for
# commits of an open PR; fix their sign-off instead. See docs/CI_CD.md §2.1.
#
# usage: scripts/check-dco.sh <base-sha> <head-sha>
set -euo pipefail

# docs: D-080 — implementation authorized (#2). Overridable only so that the script's own tests can
# run in a throw-away repository; CI never sets it.
DCO_BASELINE="${DCO_BASELINE:-d81ea237a29fccb3c32a01362ae68e4ccf7d4c87}"

# 91506a2: squash merge of PR #16 (v0.1-6), signed off as <axiom-hermes-agent@users.noreply.github.com>
# while the author is <348340010+axiom-hermes-agent[bot]@users.noreply.github.com>. Overridable (also
# to empty) only for the script's own tests; CI never sets it.
DCO_EXEMPT_COMMITS="${DCO_EXEMPT_COMMITS-91506a29c5a8b3bb0def6ecb08455766481bc738}"

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <base-sha> <head-sha>" >&2
  exit 2
fi
base="$1"
head="$2"

# Fail closed on an unusable range instead of silently checking nothing.
git rev-parse --verify --quiet "${base}^{commit}" >/dev/null || { echo "ERROR: base ${base} not found (fetch-depth: 0 needed)" >&2; exit 2; }
git rev-parse --verify --quiet "${head}^{commit}" >/dev/null || { echo "ERROR: head ${head} not found" >&2; exit 2; }
git rev-parse --verify --quiet "${DCO_BASELINE}^{commit}" >/dev/null || { echo "ERROR: DCO baseline ${DCO_BASELINE} not found (fetch-depth: 0 needed)" >&2; exit 2; }

checked=0
failed=0
exempted=0
while IFS= read -r commit; do
  [ -n "$commit" ] || continue
  if git merge-base --is-ancestor "$commit" "$DCO_BASELINE"; then
    continue
  fi
  case " ${DCO_EXEMPT_COMMITS} " in
    *" ${commit} "*)
      exempted=$((exempted + 1))
      printf 'exempt  %s %s\n' "$(git log -1 --format='%h' "$commit")" "$(git log -1 --format='%s' "$commit")"
      continue
      ;;
  esac
  checked=$((checked + 1))
  author_email="$(git log -1 --format='%ae' "$commit")"
  author_email_lc="$(printf '%s' "$author_email" | tr '[:upper:]' '[:lower:]')"
  ok=0
  while IFS= read -r line; do
    case "$line" in
      Signed-off-by:*)
        email="${line##*<}"
        email="${email%%>*}"
        email_lc="$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]')"
        if [ "$email_lc" = "$author_email_lc" ]; then ok=1; fi
        ;;
    esac
  done < <(git log -1 --format='%B' "$commit" | git interpret-trailers --parse)
  if [ "$ok" -eq 1 ]; then
    printf 'ok      %s %s\n' "$(git log -1 --format='%h' "$commit")" "$(git log -1 --format='%s' "$commit")"
  else
    failed=$((failed + 1))
    printf 'MISSING %s %s\n        no "Signed-off-by:" trailer matching author <%s> (use `git commit -s`)\n' \
      "$(git log -1 --format='%h' "$commit")" "$(git log -1 --format='%s' "$commit")" "$author_email"
  fi
done < <(git rev-list --no-merges "${base}..${head}")

echo "DCO: ${checked} commit(s) checked, ${failed} without a valid sign-off, ${exempted} individually exempt."
[ "$failed" -eq 0 ]
