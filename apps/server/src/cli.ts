import { pathToFileURL } from 'node:url';

import { loadCliConfig, type CliConfig, type Env } from './config.ts';
import { createDatabase, waitForDatabase, type DatabaseHandle } from './db/database.ts';
import { getMigrationStatus } from './db/migrate.ts';
import { createLogger } from './logger.ts';
import { issueLoginLink, LOGIN_LINK_TTL_SECONDS, USERNAME_PATTERN } from './auth/service.ts';

/**
 * Owner-operated host CLI (D-036), run inside the application container:
 *
 *     noetelia auth setup [--username NAME]   first-run setup: creates the owner, prints a login link
 *     noetelia auth recover                   forgotten password: prints a new login link
 *
 * The link is single-use, valid for 15 minutes, and shown only on stdout of this command; the
 * database keeps a digest of it. There is no public first-visitor setup and no e-mail reset.
 * The link carries its token in the URL *fragment*, which browsers never send to servers or in
 * `Referer`, so it stays out of request logs (docs/SECURITY.md §2.1).
 */

export const USAGE = `Usage:
  noetelia auth setup [--username NAME]   Create the owner account and print a one-time login link
  noetelia auth recover                   Print a one-time login link to set a new owner password

The link is valid for ${String(LOGIN_LINK_TTL_SECONDS / 60)} minutes and can be used once.
Configuration comes from the environment of the application container (DATABASE_*, PUBLIC_ORIGIN).
`;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

export interface CliDeps {
  readonly env: Env;
  readonly io: CliIo;
  readonly clock?: () => Date;
}

/** The URL an owner opens to set the password; the token is in the fragment. */
export function loginLinkUrl(publicOrigin: string, token: string): string {
  return `${publicOrigin}/auth/link#token=${token}`;
}

interface ParsedArgs {
  readonly command: 'setup' | 'recover';
  readonly username: string | undefined;
}

function parseArgs(args: readonly string[]): ParsedArgs | string {
  const [group, command, ...rest] = args;
  if (group !== 'auth' || (command !== 'setup' && command !== 'recover')) {
    return 'Unknown command.';
  }
  let username: string | undefined;
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (command === 'setup' && argument === '--username' && index + 1 < rest.length) {
      username = rest[index + 1]?.toLowerCase();
      index += 1;
    } else if (command === 'setup' && argument?.startsWith('--username=') === true) {
      username = argument.slice('--username='.length).toLowerCase();
    } else {
      return `Unexpected argument: ${argument ?? ''}`;
    }
  }
  if (username !== undefined && !USERNAME_PATTERN.test(username)) {
    return 'Invalid username: use 1-64 characters of a-z, 0-9, ".", "_" and "-", starting with a letter or digit.';
  }
  return { command, username };
}

/** Runs the CLI; resolves to the process exit status (0 success, 1 failure, 2 usage error). */
export async function runCli(args: readonly string[], deps: CliDeps): Promise<number> {
  const { io } = deps;
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    io.out(USAGE);
    return args.length === 0 ? 2 : 0;
  }
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') {
    io.err(`${parsed}\n\n${USAGE}`);
    return 2;
  }

  let config: CliConfig;
  try {
    config = loadCliConfig(deps.env);
  } catch (error) {
    // Configuration errors never contain secret values (config.ts).
    io.err(
      `Configuration error: ${error instanceof Error ? error.message : 'invalid configuration'}\n`,
    );
    return 1;
  }

  let database: DatabaseHandle | undefined;
  try {
    database = createDatabase(config.database, createLogger('silent'));
    await waitForDatabase(
      database.db,
      createLogger('silent'),
      Math.min(config.database.startupTimeoutMs, 15_000),
    );
    const status = await getMigrationStatus(database.db);
    if (status.pending.length > 0 || status.unknown.length > 0) {
      io.err(
        'The database schema is not current. Start the application first so that it can migrate.\n',
      );
      return 1;
    }

    const result = await issueLoginLink(
      database.db,
      deps.clock ?? (() => new Date()),
      parsed.command === 'setup' ? 'setup' : 'recovery',
      parsed.command === 'setup' ? parsed.username : undefined,
    );
    if (result.kind === 'already_set_up') {
      io.err(
        'The owner account already has a password. Use "noetelia auth recover" if it was forgotten.\n',
      );
      return 1;
    }
    if (result.kind === 'not_set_up') {
      io.err('No owner account with a password exists yet. Use "noetelia auth setup".\n');
      return 1;
    }
    if (result.kind === 'username_conflict') {
      io.err(
        `The owner account already exists with the username "${result.existing}". Run setup again without --username, or with that exact name.\n`,
      );
      return 1;
    }
    io.err(
      `${result.createdOwner ? `Owner account "${result.username}" created.\n` : ''}Open this link within ${String(LOGIN_LINK_TTL_SECONDS / 60)} minutes (expires ${result.expiresAt.toISOString()}) to set the owner password. It can be used once and is not shown again:\n`,
    );
    io.out(`${loginLinkUrl(config.publicOrigin, result.token)}\n`);
    io.err(
      `The page removes the token from the address bar as soon as it opens, so a reload needs a new link (run this command again). Afterwards sign in at ${config.publicOrigin}/login.\n`,
    );
    return 0;
  } catch (error) {
    io.err(`Failed: ${error instanceof Error ? error.message : 'unexpected error'}\n`);
    return 1;
  } finally {
    await database?.destroy().catch(() => undefined);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    io: {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    },
  });
}
