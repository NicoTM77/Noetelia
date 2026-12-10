import { sql, type Kysely } from 'kysely';

/**
 * Identity and authentication tables (D-036, D-037; docs/DATA_MODEL.md §2 "Identity").
 *
 * - `app_user`: the explicit user. A unique index on a constant expression allows at most one row,
 *   so "exactly one user in v1" holds in the database, not merely in application code (D-037).
 *   `password_hash` is NULL until the owner has redeemed the CLI setup link (no public bootstrap).
 * - `principal`: the acting identities of a user (`session` now; `device` and `agent` follow with
 *   their milestones). Audit rows reference principals, so principals are never deleted.
 * - `session`: interactive web sessions. Only a SHA-256 digest of the cookie value is stored.
 * - `login_link`: single-use, expiring CLI setup/recovery credentials, stored as a digest.
 * - `login_throttle`: progressive-delay counters per account and per source address (SEC-P1).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table app_user (
      id uuid primary key default uuidv7(),
      username text not null check (username ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
      password_hash text,
      password_changed_at timestamptz,
      created_at timestamptz not null default now()
    )`.execute(db);
  await sql`create unique index app_user_single_user on app_user ((true))`.execute(db);

  await sql`
    create table principal (
      id uuid primary key default uuidv7(),
      user_id uuid not null references app_user (id),
      kind text not null check (kind in ('session', 'device', 'agent')),
      display_name text,
      created_at timestamptz not null default now(),
      revoked_at timestamptz
    )`.execute(db);
  await sql`create index principal_user_kind on principal (user_id, kind)`.execute(db);

  await sql`
    create table session (
      id uuid primary key default uuidv7(),
      principal_id uuid not null unique references principal (id),
      token_hash bytea not null unique check (octet_length(token_hash) = 32),
      csrf_token text not null check (length(csrf_token) between 32 and 128),
      created_at timestamptz not null,
      last_seen_at timestamptz not null,
      expires_at timestamptz not null,
      revoked_at timestamptz,
      revoked_reason text check (
        revoked_reason in ('logout', 'owner', 'password_change', 'recovery', 'setup')
      ),
      source_address text check (length(source_address) <= 64),
      user_agent text check (length(user_agent) <= 200),
      check ((revoked_at is null) = (revoked_reason is null))
    )`.execute(db);
  await sql`
    create index session_listing on session (created_at desc, id desc) where revoked_at is null
  `.execute(db);

  await sql`
    create table login_link (
      id uuid primary key default uuidv7(),
      user_id uuid not null references app_user (id),
      purpose text not null check (purpose in ('setup', 'recovery')),
      token_hash bytea not null unique check (octet_length(token_hash) = 32),
      created_at timestamptz not null,
      expires_at timestamptz not null,
      used_at timestamptz,
      superseded_at timestamptz
    )`.execute(db);

  await sql`
    create table login_throttle (
      scope text not null check (scope in ('account', 'source')),
      key_hash text not null check (length(key_hash) = 64),
      failures integer not null check (failures >= 0),
      locked_until timestamptz,
      last_failure_at timestamptz not null,
      primary key (scope, key_hash)
    )`.execute(db);
  await sql`create index login_throttle_last_failure on login_throttle (last_failure_at)`.execute(
    db,
  );
}
