import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { REVISION_LABEL } from './release-lib.js';

const scriptsDir = import.meta.dirname;
const SCRIPTS = ['release-prepare.sh', 'release-lib.js', 'git-tag-guard.sh', 'image-tag-guard.sh'];

// A throw-away project: package.json + the release scripts, a bare "remote", one commit.
function project({ version = '0.1.0', changelog } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-prepare-'));
  const remote = join(root, 'remote.git');
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git(root, 'init', '-q', '--bare', remote);
  git(root, 'init', '-q', repo);
  for (const file of SCRIPTS) copyFileSync(join(scriptsDir, file), join(repo, 'scripts', file));
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ version }));
  if (changelog !== undefined) writeFileSync(join(repo, 'CHANGELOG.md'), changelog);
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '-q', '-m', 'x');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return {
    root,
    repo,
    remote,
    sha: git(repo, 'rev-parse', 'HEAD'),
    git: (...a) => git(repo, ...a),
  };
}

function fakeBin(name, body) {
  const dir = mkdtempSync(join(tmpdir(), `fake-${name}-`));
  writeFileSync(join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
  return dir;
}

const notFound = 'echo "ERROR: not found" >&2; exit 1';
const imageWith = (revision) =>
  `echo '${JSON.stringify({ 'linux/amd64': { config: { Labels: { [REVISION_LABEL]: revision } } } })}'`;

function prepare(p, { dryRun, docker = notFound, remote = p.remote } = {}) {
  // git-tag-guard reads the remote of the repository; the test points it at the bare repository.
  const bin = fakeBin('docker', docker);
  const wrapper = fakeBin(
    'git',
    `if [ "$1" = "ls-remote" ]; then shift 3; exec ${JSON.stringify(
      execFileSync('which', ['git'], { encoding: 'utf8' }).trim(),
    )} ls-remote --tags ${JSON.stringify(remote)} "$@"; fi\nexec ${JSON.stringify(
      execFileSync('which', ['git'], { encoding: 'utf8' }).trim(),
    )} "$@"`,
  );
  const env = {
    ...process.env,
    PATH: `${wrapper}:${bin}:${process.env.PATH}`,
    GITHUB_REPOSITORY: 'o/r',
    DRY_RUN: String(dryRun),
  };
  delete env.GITHUB_SHA;
  delete env.GITHUB_OUTPUT;
  return spawnSync('bash', [join(p.repo, 'scripts', 'release-prepare.sh')], {
    cwd: p.repo,
    encoding: 'utf8',
    env,
  });
}

const CHANGELOG = '# Changelog\n\n## [0.1.0] - 2026-12-31\n- First release.\n';

test('git-tag-guard: absent, same (lightweight and annotated), different', () => {
  const p = project();
  const guard = (tag) =>
    spawnSync('bash', [join(scriptsDir, 'git-tag-guard.sh'), tag, p.sha, p.remote], {
      encoding: 'utf8',
    });
  assert.equal(guard('v0.1.0').stdout.trim(), 'absent');

  p.git('tag', 'v0.1.0');
  p.git('push', '-q', 'origin', 'v0.1.0');
  assert.deepEqual([guard('v0.1.0').status, guard('v0.1.0').stdout.trim()], [0, 'same']);

  p.git(
    '-c',
    'user.name=T',
    '-c',
    'user.email=t@example.org',
    'tag',
    '-a',
    'v0.2.0',
    '-m',
    'annotated',
  );
  p.git('push', '-q', 'origin', 'v0.2.0');
  assert.deepEqual([guard('v0.2.0').status, guard('v0.2.0').stdout.trim()], [0, 'same']);

  writeFileSync(join(p.repo, 'other.txt'), 'x');
  p.git('add', '.');
  p.git('-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '-q', '-m', 'y');
  p.git('tag', 'v0.3.0');
  p.git('push', '-q', 'origin', 'v0.3.0');
  const moved = guard('v0.3.0');
  assert.equal(moved.status, 1);
  assert.equal(moved.stdout.trim(), 'different');

  const unreadable = spawnSync(
    'bash',
    [join(scriptsDir, 'git-tag-guard.sh'), 'v0.1.0', p.sha, join(p.root, 'missing.git')],
    { encoding: 'utf8' },
  );
  assert.equal(unreadable.status, 2);
});

test('release-prepare: a clean release passes in both modes', () => {
  const p = project({ changelog: CHANGELOG });
  for (const dryRun of [true, false]) {
    const result = prepare(p, { dryRun });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /release preparation OK/u);
    assert.match(result.stdout, /git tag v0\.1\.0: absent/u);
    assert.match(result.stdout, /changelog: section for 0\.1\.0 found/u);
  }
});

test('release-prepare: problems fail a real run and only warn in a dry run', () => {
  const cases = {
    'version still 0.0.0': { p: project({ version: '0.0.0', changelog: '## 0.0.0\nx\n' }) },
    'version 0.0.7 is below the first release': {
      p: project({ version: '0.0.7', changelog: '## 0.0.7\nx\n' }),
    },
    'missing changelog': { p: project() },
    'image tag exists for another commit': {
      p: project({ changelog: CHANGELOG }),
      docker: imageWith('f'.repeat(40)),
    },
    'registry unreadable': {
      p: project({ changelog: CHANGELOG }),
      docker: 'echo "unauthorized" >&2; exit 1',
    },
  };
  for (const [name, { p, docker }] of Object.entries(cases)) {
    const real = prepare(p, { dryRun: false, docker });
    assert.equal(real.status, 1, `${name}: ${real.stdout}${real.stderr}`);
    assert.match(real.stdout, /::error title=Release preparation::/u, name);

    const dry = prepare(p, { dryRun: true, docker });
    assert.equal(dry.status, 0, `${name}: ${dry.stdout}${dry.stderr}`);
    assert.match(dry.stdout, /::warning title=Release dry run::/u, name);
  }
});

test('release-prepare: an image already published for this commit is accepted (idempotent retry)', () => {
  const p = project({ changelog: CHANGELOG });
  const result = prepare(p, { dryRun: false, docker: imageWith(p.sha) });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /:0\.1\.0: same/u);
});

test('release-prepare: a git tag moved to another commit fails a real run', () => {
  const p = project({ changelog: CHANGELOG });
  writeFileSync(join(p.repo, 'other.txt'), 'x');
  p.git('add', '.');
  p.git('-c', 'user.name=T', '-c', 'user.email=t@example.org', 'commit', '-q', '-m', 'y');
  const newer = p.git('rev-parse', 'HEAD');
  p.git('tag', 'v0.1.0', p.sha);
  p.git('push', '-q', 'origin', 'v0.1.0');
  // The checked-out commit is `newer`, the tag v0.1.0 points to the earlier commit.
  assert.notEqual(newer, p.sha);
  const result = prepare(p, { dryRun: false });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /git tag v0\.1\.0 exists for a different commit/u);
});
