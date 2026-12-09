import { sql, type Kysely } from 'kysely';

/**
 * Append-only audit log (D-048, D-076; docs/DATA_MODEL.md §9). Separate from operational logs and
 * retained indefinitely.
 *
 * It stores identifiers and flat metadata only, never content or secrets (D-076); `metadata` is
 * restricted to a JSON object. `principal_id` is NULL for operations without an authenticated
 * principal (failed logins, CLI actions). Triggers reject UPDATE, DELETE and TRUNCATE, so no
 * application interface can rewrite history; a purge never deletes rows (D-053/D-076 mark
 * references as purged instead).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table audit_log (
      id uuid primary key default uuidv7(),
      occurred_at timestamptz not null,
      principal_id uuid references principal (id),
      action text not null check (action ~ '^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$'),
      entity_type text check (entity_type ~ '^[a-z][a-z0-9_]*$'),
      entity_id uuid,
      revision_id uuid,
      metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object')
    )`.execute(db);
  await sql`create index audit_log_occurred_at on audit_log (occurred_at, id)`.execute(db);
  await sql`create index audit_log_principal on audit_log (principal_id, occurred_at)`.execute(db);
  await sql`create index audit_log_action on audit_log (action, occurred_at)`.execute(db);

  await sql`
    create function audit_log_reject_change() returns trigger language plpgsql as $$
    begin
      raise exception 'audit_log is append-only' using errcode = '55000';
    end
    $$`.execute(db);
  await sql`
    create trigger audit_log_no_update_delete
      before update or delete on audit_log
      for each row execute function audit_log_reject_change()`.execute(db);
  await sql`
    create trigger audit_log_no_truncate
      before truncate on audit_log
      for each statement execute function audit_log_reject_change()`.execute(db);
}
