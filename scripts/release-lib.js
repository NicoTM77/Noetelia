#!/usr/bin/env node
// Pure helpers of the image and release workflows (docs/CI_CD.md §3–§6, docs/RELEASE_MANAGEMENT.md
// §2; PRC-CI-007/008/009/010, PRC-REL-002; D-057, D-058). The workflows call the sub-commands;
// scripts/release-lib.test.js covers the logic without any registry or Docker daemon.
//
//   node scripts/release-lib.js meta
//       Prints key=value lines (append to $GITHUB_OUTPUT): version (root package.json, strict
//       SemVer X.Y.Z, PRC-CI-009: read from the checked-out commit, never from a tag), revision
//       (full commit SHA), short (sha-<12 hex> build tag), created (commit time, ISO 8601 UTC) and
//       source_date_epoch (commit time, seconds). Everything derives from the commit, so a rebuild
//       of the same commit gets the same values (reproducible builds, D-058).
//   node scripts/release-lib.js revisions <commit>   (stdin: `docker buildx imagetools inspect
//       --format '{{json .Image}}'` output)
//       Prints `same` when every image found carries org.opencontainers.image.revision == <commit>,
//       `different` when at least one differs or none carries a revision (PRC-CI-008).
//   node scripts/release-lib.js changelog <version> [file]
//       Prints the body of the `## [X.Y.Z]` / `## X.Y.Z` section of the changelog (default
//       CHANGELOG.md); exits 1 when it is missing or empty (D-057: release notes come from it).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const REVISION_LABEL = 'org.opencontainers.image.revision';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

/** Strict `X.Y.Z` only: no pre-release or build suffix, no leading zeros, no `v` prefix. */
export function parseVersion(value) {
  if (typeof value !== 'string' || !SEMVER.test(value)) {
    throw new Error(`Version must be a plain SemVer X.Y.Z (got ${JSON.stringify(value)})`);
  }
  return value;
}

/** Every value of the revision label found anywhere in the (single- or multi-platform) JSON. */
export function collectRevisions(node, found = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRevisions(item, found);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === REVISION_LABEL && typeof value === 'string') found.push(value);
      else collectRevisions(value, found);
    }
  }
  return found;
}

/** `same` only if at least one revision was found and all equal `commit`; otherwise `different`. */
export function compareRevisions(inspectJson, commit) {
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error(`Not a full commit SHA: ${commit}`);
  const revisions = collectRevisions(JSON.parse(inspectJson));
  return revisions.length > 0 && revisions.every((revision) => revision === commit)
    ? 'same'
    : 'different';
}

export function changelogSection(text, version) {
  parseVersion(version);
  const lines = text.split(/\r?\n/u);
  const heading = new RegExp(`^##\\s+\\[?v?${version.replaceAll('.', '\\.')}\\]?(\\s|$)`, 'u');
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) throw new Error(`No changelog section for ${version}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^##\s/u.test(line));
  const body = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
  if (body === '') throw new Error(`The changelog section for ${version} is empty`);
  return body;
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function meta() {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const version = parseVersion(pkg.version);
  const revision = process.env.GITHUB_SHA ?? git('rev-parse', 'HEAD');
  if (!/^[0-9a-f]{40}$/u.test(revision)) throw new Error(`Not a full commit SHA: ${revision}`);
  // The commit time of the commit being built; for a PR merge ref this is the merge commit.
  const epoch = Number(git('log', '-1', '--format=%ct', 'HEAD'));
  if (!Number.isInteger(epoch) || epoch <= 0) throw new Error('Cannot read the commit time');
  const created = new Date(epoch * 1000).toISOString().replace(/\.\d{3}Z$/u, 'Z');
  return [
    `version=${version}`,
    `revision=${revision}`,
    `short=sha-${revision.slice(0, 12)}`,
    `created=${created}`,
    `source_date_epoch=${String(epoch)}`,
  ];
}

function main(argv) {
  const [command, ...args] = argv;
  switch (command) {
    case 'meta':
      console.log(meta().join('\n'));
      return 0;
    case 'revisions':
      if (args.length !== 1)
        throw new Error('usage: release-lib.js revisions <commit> < inspect.json');
      console.log(compareRevisions(readFileSync(0, 'utf8'), args[0]));
      return 0;
    case 'changelog':
      if (args.length < 1) throw new Error('usage: release-lib.js changelog <version> [file]');
      console.log(changelogSection(readFileSync(args[1] ?? 'CHANGELOG.md', 'utf8'), args[0]));
      return 0;
    default:
      throw new Error(
        'usage: release-lib.js meta | revisions <commit> | changelog <version> [file]',
      );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`release-lib: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
