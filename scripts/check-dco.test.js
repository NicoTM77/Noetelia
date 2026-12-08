import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function run(base, head, extraEnv = {}) {
  return spawnSync('bash', [script, base, head], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, DCO_BASELINE: baseline, ...extraEnv },
  });
}

// A squash commit as GitHub creates it: authored by the bot, sign-off typed by the merger.
function squashCommit(message, signoffEmail) {
  const file = `${message.replace(/[^a-z]+/gi, '-')}.txt`;
  writeFileSync(join(repo, file), `${message}\n`);
  git('add', file);
  git(
    '-c',
    'user.email=bot@example.org',
    '-c',
    'user.name=Bot',
    'commit',
    '-q',
    '-m',
    `${message}\n\nSigned-off-by: Bot <${signoffEmail}>`,
  );
  return git('rev-parse', 'HEAD');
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

test('release range: an already-merged squash commit with a mismatched sign-off is exempt only by its full SHA', () => {
  // Shape of the develop -> main release PR: main..develop re-checks every squash commit on develop.
  git('checkout', '-q', '-b', 'release-main');
  const main = commit('chore: main tip');
  git('checkout', '-q', '-b', 'release-develop');
  const good = squashCommit('feat: squash with matching sign-off (#1)', 'bot@example.org');
  const mismatched = squashCommit('feat: squash with typed sign-off (#2)', 'typed@example.org');
  const head = squashCommit('feat: squash with matching sign-off (#3)', 'bot@example.org');
  assert.notEqual(good, mismatched);

  // Fail-closed: without an exemption the release range is rejected.
  const strict = run(main, head, { DCO_EXEMPT_COMMITS: '' });
  assert.equal(strict.status, 1, strict.stdout + strict.stderr);
  assert.match(strict.stdout, /MISSING .* squash with typed sign-off/);

  // The named commit passes; the other commits are still checked.
  const exempt = run(main, head, { DCO_EXEMPT_COMMITS: mismatched });
  assert.equal(exempt.status, 0, exempt.stdout + exempt.stderr);
  assert.match(exempt.stdout, /exempt .* squash with typed sign-off/);
  assert.match(
    exempt.stdout,
    /2 commit\(s\) checked, 0 without a valid sign-off, 1 individually exempt/,
  );

  // An abbreviated SHA does not match, and a later bad commit is not excused by the list.
  const abbreviated = run(main, head, { DCO_EXEMPT_COMMITS: mismatched.slice(0, 7) });
  assert.equal(abbreviated.status, 1, abbreviated.stdout + abbreviated.stderr);
  const later = squashCommit('feat: squash with typed sign-off (#4)', 'typed@example.org');
  const notExcused = run(main, later, { DCO_EXEMPT_COMMITS: mismatched });
  assert.equal(notExcused.status, 1, notExcused.stdout + notExcused.stderr);
  assert.match(notExcused.stdout, /MISSING .* \(#4\)/);
  git('checkout', '-q', 'main');
});

test('the built-in exemption list is exactly the already-merged develop commit 91506a2', () => {
  const text = readFileSync(script, 'utf8');
  const match = text.match(/^DCO_EXEMPT_COMMITS="\$\{DCO_EXEMPT_COMMITS-([^}]*)\}"$/m);
  assert.ok(match, 'default exemption list not found');
  assert.equal(match[1], '91506a29c5a8b3bb0def6ecb08455766481bc738');
});

test('an unknown revision fails closed', () => {
  const result = run('0000000000000000000000000000000000000000', 'HEAD');
  assert.equal(result.status, 2, result.stdout + result.stderr);
});
