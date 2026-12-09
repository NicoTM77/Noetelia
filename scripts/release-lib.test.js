import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import {
  changelogSection,
  collectRevisions,
  compareRevisions,
  parseVersion,
  REVISION_LABEL,
} from './release-lib.js';

const lib = resolve(import.meta.dirname, 'release-lib.js');
const tagGuard = resolve(import.meta.dirname, 'image-tag-guard.sh');
const headGuard = resolve(import.meta.dirname, 'branch-head-guard.sh');
const commitA = 'a'.repeat(40);
const commitB = 'b'.repeat(40);

const platformImage = (revision) => ({
  architecture: 'amd64',
  config: { Labels: revision === undefined ? {} : { [REVISION_LABEL]: revision } },
});

test('parseVersion accepts plain SemVer only', () => {
  assert.equal(parseVersion('0.1.0'), '0.1.0');
  assert.equal(parseVersion('12.0.34'), '12.0.34');
  for (const bad of [
    'v0.1.0',
    '0.1',
    '0.1.0-rc.1',
    '0.1.0+build',
    '01.2.3',
    '',
    ' 1.2.3',
    undefined,
  ]) {
    assert.throws(() => parseVersion(bad), /plain SemVer/u, String(bad));
  }
});

test('collectRevisions finds the label in single- and multi-platform output', () => {
  assert.deepEqual(collectRevisions(platformImage(commitA)), [commitA]);
  assert.deepEqual(
    collectRevisions({
      'linux/amd64': platformImage(commitA),
      'linux/arm64': platformImage(commitB),
    }),
    [commitA, commitB],
  );
  assert.deepEqual(collectRevisions(platformImage(undefined)), []);
});

test('compareRevisions: same only if every image carries the commit (PRC-CI-008)', () => {
  const both = (a, b) =>
    JSON.stringify({ 'linux/amd64': platformImage(a), 'linux/arm64': platformImage(b) });
  assert.equal(compareRevisions(JSON.stringify(platformImage(commitA)), commitA), 'same');
  assert.equal(compareRevisions(both(commitA, commitA), commitA), 'same');
  assert.equal(compareRevisions(both(commitA, commitB), commitA), 'different');
  assert.equal(compareRevisions(JSON.stringify(platformImage(commitB)), commitA), 'different');
  // An image without revision label cannot be proven to be the same content.
  assert.equal(compareRevisions(JSON.stringify(platformImage(undefined)), commitA), 'different');
  assert.equal(compareRevisions('{}', commitA), 'different');
  assert.throws(() => compareRevisions('{}', 'abc123'), /full commit SHA/u);
});

test('changelogSection extracts the section of one version', () => {
  const text = [
    '# Changelog',
    '',
    '## [0.2.0] - 2027-01-01',
    'Second.',
    '',
    '## [0.1.0] - 2026-12-31',
    '### Added',
    '- First.',
    '',
    '## 0.0.1',
    'Older.',
  ].join('\n');
  assert.equal(changelogSection(text, '0.1.0'), '### Added\n- First.');
  assert.equal(changelogSection(text, '0.2.0'), 'Second.');
  assert.equal(changelogSection(text, '0.0.1'), 'Older.');
  assert.throws(() => changelogSection(text, '0.3.0'), /No changelog section/u);
  // 0.1.0 must not match 0.1.01 or 10.1.0
  assert.throws(() => changelogSection('## 10.1.0\nx', '0.1.0'), /No changelog section/u);
  assert.throws(() => changelogSection('## 0.1.0\n\n## 0.0.9\nx', '0.1.0'), /is empty/u);
});

test('CLI: meta prints version, revision, short tag, created and epoch from the commit', () => {
  const repo = mkdtempSync(join(tmpdir(), 'release-lib-meta-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  git('add', 'package.json');
  execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '-q', '-m', 'x'],
    {
      cwd: repo,
      env: {
        ...process.env,
        GIT_COMMITTER_DATE: '2026-12-09T10:00:00Z',
        GIT_AUTHOR_DATE: '2026-12-09T10:00:00Z',
      },
    },
  );
  const sha = git('rev-parse', 'HEAD');
  const env = { ...process.env };
  delete env.GITHUB_SHA;
  const run = () => spawnSync('node', [lib, 'meta'], { cwd: repo, encoding: 'utf8', env });
  const out = run();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(
    out.stdout.trim(),
    [
      'version=0.1.0',
      `revision=${sha}`,
      `short=sha-${sha.slice(0, 12)}`,
      'created=2026-12-09T10:00:00Z',
      'source_date_epoch=1796810400',
    ].join('\n'),
  );
  assert.equal(run().stdout, out.stdout, 'deterministic for the same commit');

  writeFileSync(join(repo, 'package.json'), JSON.stringify({ version: '0.1.0-rc.1' }));
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /plain SemVer/u);
});

// --- shell guards with fake `docker` / `gh` executables -------------------------------------

function fakeBin(name, body) {
  const dir = mkdtempSync(join(tmpdir(), `fake-${name}-`));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return dir;
}

function runTagGuard(dockerBody, commit = commitA) {
  const bin = fakeBin('docker', dockerBody);
  return spawnSync('bash', [tagGuard, 'ghcr.io/x/y:1.0.0', commit], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
}

test('image-tag-guard: absent tag passes, same commit passes, other commit fails', () => {
  const absent = runTagGuard('echo "ERROR: ghcr.io/x/y:1.0.0: not found" >&2; exit 1');
  assert.equal(absent.status, 0);
  assert.equal(absent.stdout.trim(), 'absent');

  const unknown = runTagGuard('echo "manifest unknown" >&2; exit 1');
  assert.equal(unknown.stdout.trim(), 'absent');

  const same = runTagGuard(`echo '${JSON.stringify({ 'linux/amd64': platformImage(commitA) })}'`);
  assert.equal(same.status, 0);
  assert.equal(same.stdout.trim(), 'same');

  const different = runTagGuard(
    `echo '${JSON.stringify({ 'linux/amd64': platformImage(commitB) })}'`,
  );
  assert.equal(different.status, 1);
  assert.equal(different.stdout.trim(), 'different');
});

test('image-tag-guard: an unreadable registry is never treated as absent', () => {
  const denied = runTagGuard('echo "unauthorized: authentication required" >&2; exit 1');
  assert.equal(denied.status, 2);
  assert.doesNotMatch(denied.stdout, /absent/u);
  const network = runTagGuard('echo "dial tcp: i/o timeout" >&2; exit 1');
  assert.equal(network.status, 2);
});

test('branch-head-guard: only the current head may publish', () => {
  const run = (head, sha = commitA) => {
    const bin = fakeBin('gh', `echo ${head}`);
    return spawnSync('bash', [headGuard, 'develop', sha], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r' },
    });
  };
  assert.equal(run(commitA).status, 0);
  const stale = run(commitB);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /no longer the head/u);
  assert.equal(run('garbage').status, 2);
});

test('image-smoke and the guards are shell-syntax valid', () => {
  for (const script of ['image-smoke.sh', 'image-tag-guard.sh', 'branch-head-guard.sh']) {
    const result = spawnSync('bash', ['-n', resolve(import.meta.dirname, script)], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
  assert.ok(
    readFileSync(resolve(import.meta.dirname, 'image-smoke.sh'), 'utf8').includes(
      'set -euo pipefail',
    ),
  );
});
