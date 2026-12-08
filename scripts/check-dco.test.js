import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

const script = resolve(import.meta.dirname, 'check-dco.sh');
let repo = '';
let baseline = '';
let root = '';

function git(...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function commit(message, { email = 'dev@example.org', signoff = true } = {}) {
  const file = `${message.replace(/[^a-z]+/gi, '-')}.txt`; // distinct files: merges never conflict
  writeFileSync(join(repo, file), `${message}\n`);
  git('add', file);
  const args = ['-c', `user.email=${email}`, '-c', 'user.name=Dev', 'commit', '-q', '-m', message];
  if (signoff) args.push('-s');
  git(...args);
  return git('rev-parse', 'HEAD');
}

function run(base, head) {
  return spawnSync('bash', [script, base, head], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, DCO_BASELINE: baseline },
  });
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'dco-test-'));
  git('init', '-q', '-b', 'main');
  root = commit('unsigned root', { signoff: false });
  baseline = commit('unsigned planning history', { signoff: false });
});

after(() => {
  rmSync(repo, { recursive: true, force: true });
});

test('signed-off commits pass', () => {
  const base = git('rev-parse', 'HEAD');
  commit('feat: signed one');
  const head = commit('feat: signed two');
  const result = run(base, head);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /2 commit\(s\) checked, 0 without/);
});

test('a commit without Signed-off-by fails', () => {
  const base = git('rev-parse', 'HEAD');
  commit('feat: signed');
  const head = commit('feat: unsigned', { signoff: false });
  const result = run(base, head);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /MISSING .* feat: unsigned/);
});

test('a sign-off that does not match the author e-mail fails', () => {
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'file.txt'), 'forged\n');
  git('add', 'file.txt');
  git(
    '-c',
    'user.email=author@example.org',
    '-c',
    'user.name=Author',
    'commit',
    '-q',
    '-m',
    'feat: forged\n\nSigned-off-by: Someone Else <else@example.org>',
  );
  const result = run(base, git('rev-parse', 'HEAD'));
  assert.equal(result.status, 1, result.stdout + result.stderr);
});

test('commits reachable from the baseline are exempt; merge commits are not checked', () => {
  const result = run(root, baseline);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /0 commit\(s\) checked/);
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'side');
  commit('feat: side change');
  git('checkout', '-q', 'main');
  commit('feat: main change');
  git(
    '-c',
    'user.email=dev@example.org',
    '-c',
    'user.name=Dev',
    'merge',
    '-q',
    '--no-ff',
    '-m',
    'Merge side',
    'side',
  );
  const merged = run(base, git('rev-parse', 'HEAD'));
  assert.equal(merged.status, 0, merged.stdout + merged.stderr);
});

test('an unknown revision fails closed', () => {
  const result = run('0000000000000000000000000000000000000000', 'HEAD');
  assert.equal(result.status, 2, result.stdout + result.stderr);
});
