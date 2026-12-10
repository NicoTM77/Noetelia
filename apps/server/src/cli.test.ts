import { describe, expect, it } from 'vitest';

import { loginLinkUrl, runCli, USAGE } from './cli.ts';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
  };
}

describe('noetelia CLI (D-036)', () => {
  it('prints usage and fails without arguments', async () => {
    const { io, out } = capture();
    expect(await runCli([], { env: {}, io })).toBe(2);
    expect(out.join('')).toBe(USAGE);
  });

  it('prints usage for --help and exits successfully', async () => {
    const { io, out } = capture();
    expect(await runCli(['auth', 'setup', '--help'], { env: {}, io })).toBe(0);
    expect(out.join('')).toContain('noetelia auth setup');
    expect(out.join('')).toContain('noetelia auth recover');
  });

  it.each([
    [['users', 'list']],
    [['auth']],
    [['auth', 'reset']],
    [['auth', 'recover', '--username', 'x']],
    [['auth', 'setup', '--password', 'x']],
    [['auth', 'setup', '--username', 'Bad Name!']],
    [['auth', 'setup', '--username']],
  ])('rejects %j as a usage error without touching the database', async (args) => {
    const { io, err } = capture();
    expect(await runCli(args, { env: {}, io })).toBe(2);
    expect(err.join('')).toContain('Usage:');
  });

  it('reports a missing PUBLIC_ORIGIN or database configuration without secrets', async () => {
    const { io, err } = capture();
    expect(
      await runCli(['auth', 'setup'], {
        env: { DATABASE_HOST: 'db', DATABASE_PASSWORD: 'super-secret-password' },
        io,
      }),
    ).toBe(1);
    expect(err.join('')).toContain('PUBLIC_ORIGIN is required');
    expect(err.join('')).not.toContain('super-secret-password');
  });

  it('builds a link whose token is in the URL fragment, never in the query', () => {
    const url = loginLinkUrl('https://noetelia.example', 'TOKEN');
    expect(url).toBe('https://noetelia.example/auth/link#token=TOKEN');
    const parsed = new URL(url);
    expect(parsed.search).toBe('');
    expect(parsed.hash).toBe('#token=TOKEN');
  });

  it('documents the 15-minute single-use rule', () => {
    expect(USAGE).toContain('15 minutes');
    expect(USAGE).toContain('once');
  });
});
