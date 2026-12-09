import { createHash } from 'node:crypto';

import { sql, type Transaction } from 'kysely';

import type { ThrottleConfig } from '../config.ts';
import type { Db, DatabaseSchema } from '../db/database.ts';

/**
 * Progressive login delays per account and per source address (D-036, SEC-P1, docs/SECURITY.md
 * §2.1/§2.2, docs/API_SPECIFICATION.md §4.3).
 *
 * Every attempt is *charged* before the credential is verified, inside a short transaction that
 * holds an advisory lock per key. Concurrent guesses therefore cannot all slip through before the
 * first failure is recorded, and a locked key answers 429 for correct and incorrect credentials
 * alike. A successful verification refunds the charge (the account counter is reset, the source
 * counter is reduced by one); a failed one needs no further bookkeeping.
 *
 * An attempt that is refused while a lockout is active is not charged again, so hammering a locked
 * key cannot extend its own lockout. Counters are forgotten after `windowSeconds` without a
 * failure. Keys are stored as SHA-256 digests.
 */

export type Clock = () => Date;

export interface ThrottleKeys {
  /** Account identifier (normalized username); omitted for operations without an account. */
  readonly account?: string;
  /** Source address resolved through the trusted-proxy configuration. */
  readonly source: string;
}

export interface ThrottleCharge {
  readonly keys: readonly { readonly scope: 'account' | 'source'; readonly keyHash: string }[];
  /** Seconds the account key is now locked for (0 = not locked); for the audit record. */
  readonly accountLockSeconds: number;
  readonly sourceLockSeconds: number;
}

export type ThrottleDecision =
  | { readonly allowed: true; readonly charge: ThrottleCharge }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

/**
 * Lockout after the `failures`-th consecutive failure: nothing for the first `free` failures, then
 * 2^(failures − free) seconds, capped at `max` (SEC-P1: 2 s, 4 s, 8 s … 900 s).
 */
export function lockoutSeconds(failures: number, free: number, max: number): number {
  if (failures <= free) return 0;
  const exponent = failures - free;
  return exponent >= 31 ? max : Math.min(2 ** exponent, max);
}

function digest(scope: string, value: string): string {
  return createHash('sha256').update(`${scope}\0${value}`).digest('hex');
}

/** Normalizes an address so that IPv4-mapped IPv6 and IPv4 count as the same source. */
export function normalizeSourceAddress(address: string): string {
  const lower = address.toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/u.exec(lower);
  return mapped?.[1] ?? lower;
}

interface Row {
  failures: number;
  locked_until: Date | null;
  last_failure_at: Date;
}

export class LoginThrottle {
  private readonly db: Db;
  private readonly config: ThrottleConfig;
  private readonly clock: Clock;

  constructor(db: Db, config: ThrottleConfig, clock: Clock) {
    this.db = db;
    this.config = config;
    this.clock = clock;
  }

  /** Checks the keys and, if none is locked, charges one failure to each. */
  async begin(keys: ThrottleKeys): Promise<ThrottleDecision> {
    const now = this.clock();
    const entries = [
      ...(keys.account === undefined
        ? []
        : [{ scope: 'account' as const, keyHash: digest('account', keys.account) }]),
      { scope: 'source' as const, keyHash: digest('source', normalizeSourceAddress(keys.source)) },
    ];

    return this.db.transaction().execute(async (trx) => {
      // A fixed lock order (sorted by key) rules out deadlocks between concurrent attempts.
      for (const entry of [...entries].sort((a, b) => a.keyHash.localeCompare(b.keyHash))) {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`login:${entry.scope}:${entry.keyHash}`}, 0))`.execute(
          trx,
        );
      }
      await this.purgeExpired(trx, now);

      const rows = new Map<string, Row | undefined>();
      let retryAfterMs = 0;
      for (const entry of entries) {
        const row = await trx
          .selectFrom('login_throttle')
          .select(['failures', 'locked_until', 'last_failure_at'])
          .where('scope', '=', entry.scope)
          .where('key_hash', '=', entry.keyHash)
          .executeTakeFirst();
        rows.set(entry.scope, row);
        if (row?.locked_until != null && row.locked_until > now) {
          retryAfterMs = Math.max(retryAfterMs, row.locked_until.getTime() - now.getTime());
        }
      }
      if (retryAfterMs > 0) {
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
      }

      const locks: Record<'account' | 'source', number> = { account: 0, source: 0 };
      for (const entry of entries) {
        const failures = (rows.get(entry.scope)?.failures ?? 0) + 1;
        const free =
          entry.scope === 'account'
            ? this.config.accountFreeFailures
            : this.config.sourceFreeFailures;
        const seconds = lockoutSeconds(failures, free, this.config.maxDelaySeconds);
        locks[entry.scope] = seconds;
        const lockedUntil = seconds === 0 ? null : new Date(now.getTime() + seconds * 1000);
        await trx
          .insertInto('login_throttle')
          .values({
            scope: entry.scope,
            key_hash: entry.keyHash,
            failures,
            locked_until: lockedUntil,
            last_failure_at: now,
          })
          .onConflict((conflict) =>
            conflict.columns(['scope', 'key_hash']).doUpdateSet({
              failures,
              locked_until: lockedUntil,
              last_failure_at: now,
            }),
          )
          .execute();
      }
      return {
        allowed: true,
        charge: {
          keys: entries,
          accountLockSeconds: locks.account,
          sourceLockSeconds: locks.source,
        },
      };
    });
  }

  /** The credential was correct: forget the account's failures and refund the source charge. */
  async succeed(charge: ThrottleCharge): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      for (const entry of [...charge.keys].sort((a, b) => a.keyHash.localeCompare(b.keyHash))) {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`login:${entry.scope}:${entry.keyHash}`}, 0))`.execute(
          trx,
        );
      }
      for (const entry of charge.keys) {
        if (entry.scope === 'account') {
          await trx
            .deleteFrom('login_throttle')
            .where('scope', '=', 'account')
            .where('key_hash', '=', entry.keyHash)
            .execute();
          continue;
        }
        const row = await trx
          .selectFrom('login_throttle')
          .select(['failures'])
          .where('scope', '=', 'source')
          .where('key_hash', '=', entry.keyHash)
          .executeTakeFirst();
        if (row === undefined) continue;
        const failures = Math.max(0, row.failures - 1);
        if (failures === 0) {
          await trx
            .deleteFrom('login_throttle')
            .where('scope', '=', 'source')
            .where('key_hash', '=', entry.keyHash)
            .execute();
        } else {
          await trx
            .updateTable('login_throttle')
            .set({
              failures,
              ...(failures <= this.config.sourceFreeFailures ? { locked_until: null } : {}),
            })
            .where('scope', '=', 'source')
            .where('key_hash', '=', entry.keyHash)
            .execute();
        }
      }
    });
  }

  private async purgeExpired(trx: Transaction<DatabaseSchema>, now: Date): Promise<void> {
    const cutoff = new Date(now.getTime() - this.config.windowSeconds * 1000);
    await trx.deleteFrom('login_throttle').where('last_failure_at', '<=', cutoff).execute();
  }
}
