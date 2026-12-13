import { stat, truncate, unlink } from 'node:fs/promises';

import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bearer } from '../test/knowledge-support.ts';
import { MARKER, pdf, png } from '../test/media-fixtures.ts';
import {
  API,
  auditActions,
  eventually,
  fixture,
  KEY,
  listFiles,
  mediaRows,
  nothingLeft,
  sha256,
  type Descriptor,
  type Fixture,
} from '../test/media-support.ts';
import { sweepAbandoned } from './lifecycle.ts';
import { mediaFiles } from './store.ts';
import type { UploadHooks } from './upload.ts';

/**
 * The expired-upload barrier (MEDIA_STORAGE.md §4.3, invariants I1-I4; D-085 O-9): a cleaner that
 * wins against a finalizing upload leaves no dangling record or file, the upload answers a
 * retryable `409 upload_expired`, and a retry succeeds. Also the idempotent replay of an upload and
 * the defined answer for a published copy whose file is gone.
 */

/** The hooks the tests set per test; the server holds one object. */
const current: { hooks: UploadHooks } = { hooks: {} };
const hooks: UploadHooks = {
  afterReserve: (id) => current.hooks.afterReserve?.(id),
  beforeRecord: (id) => current.hooks.beforeRecord?.(id),
  beforeMove: (id) => current.hooks.beforeMove?.(id),
  beforePublish: (id) => current.hooks.beforePublish?.(id),
};

describe('the expired-upload barrier', () => {
  let f: Fixture;
  const sweep = () =>
    sweepAbandoned(f.harness.handle.db, mediaFiles(f.harness.mediaDir), {
      sweepMarginSeconds: 0,
      leaseSeconds: 60,
      renditionWidths: [320, 640, 1280, 2560],
      now: () => f.harness.now(),
    });
  /** The pending lifetime has run out. */
  const expire = (id: string) =>
    sql`update media set expires_at = clock_timestamp() - interval '1 hour' where id = ${id}`.execute(
      f.harness.handle.db,
    );

  beforeAll(async () => {
    f = await fixture({ hooks });
  });
  afterAll(async () => {
    current.hooks = {};
    await f.harness.close();
  });

  /** An upload of a PNG with renditions, so that every kind of file is in play. */
  const upload = async (headers: Record<string, string> = {}) =>
    f.upload('image/png', await png(700, 500), headers);

  const retryable409 = (response: Awaited<ReturnType<typeof upload>>) => {
    const problem = f.problem(response, 409, 'upload_expired');
    expect(problem.retryable).toBe(true);
    return problem;
  };

  /** After a lost race: nothing of the failed upload remains, and a retry publishes a copy. */
  const retrySucceeds = async (headers: Record<string, string> = {}) => {
    current.hooks = {};
    const response = await upload(headers);
    expect(response.status, response.text).toBe(201);
    const { id } = response.json<Descriptor>();
    const rows = await mediaRows(f);
    expect(rows.map((row) => [row.id, row.state])).toEqual([[id, 'live']]);
    expect((await f.read(id)).status).toBe(200);
    expect((await f.read(id, '?rendition=w320')).status).toBe(200);
    const files = await listFiles(f.harness.mediaDir);
    expect(files).toHaveLength(3);
    expect(files.every((name) => name.includes(id))).toBe(true);
    return id;
  };

  const reset = async () => {
    for (const row of await mediaRows(f)) {
      await sql`update media set state = 'pending', expires_at = clock_timestamp() - interval '1 hour' where id = ${row.id}`.execute(
        f.harness.handle.db,
      );
    }
    await sweep();
    await nothingLeft(f);
  };

  it('cleanup wins before the hash is recorded: 409, nothing left, retry succeeds', async () => {
    current.hooks = {
      beforeRecord: async (id) => {
        await expire(id);
        expect((await sweep()).count).toBe(1);
      },
    };
    retryable409(await upload());
    await nothingLeft(f);
    await retrySucceeds();
    await reset();
  });

  it('cleanup wins between recording and the move: no file is left behind by the late move', async () => {
    current.hooks = {
      beforeMove: async (id) => {
        await expire(id);
        // The cleaner removes what the recorded row names (none of it is in place yet) and the row.
        expect((await sweep()).count).toBe(1);
        expect(await mediaRows(f)).toEqual([]);
      },
    };
    retryable409(await upload());
    await nothingLeft(f);
    await retrySucceeds();
    await reset();
  });

  it('cleanup wins just before publication: 409 with no dangling record or object', async () => {
    let seenAfterCleanup: string[] = [];
    current.hooks = {
      beforePublish: async (id) => {
        // Every file is already in its final place when the cleaner runs.
        expect(await listFiles(f.harness.mediaDir)).toHaveLength(3);
        await expire(id);
        expect((await sweep()).count).toBe(1);
        seenAfterCleanup = await listFiles(f.harness.mediaDir);
      },
    };
    retryable409(await upload());
    expect(seenAfterCleanup).toEqual([]);
    await nothingLeft(f);
    await retrySucceeds();
    await reset();
  });

  it('expiry without a cleaner is the same barrier: the upload discards its own copy', async () => {
    current.hooks = { beforePublish: (id) => expire(id).then(() => undefined) };
    retryable409(await upload());
    await nothingLeft(f);
    await retrySucceeds();
    await reset();
  });

  it('a cleaner still holding its claim finishes the removal; the upload leaves its row alone', async () => {
    let claimed = '';
    current.hooks = {
      beforePublish: async (id) => {
        claimed = id;
        await expire(id);
        // The claim is taken but not finished: the row is `retiring`, the lease running.
        await sql`update media set state = 'retiring', claim_token = gen_random_uuid(),
          claim_expires_at = clock_timestamp() + interval '1 minute' where id = ${id}`.execute(
          f.harness.handle.db,
        );
      },
    };
    retryable409(await upload());
    const rows = await mediaRows(f);
    expect(rows.map((row) => [row.id, row.state])).toEqual([[claimed, 'retiring']]);
    // The lease runs out and the next pass completes the claim: files and row are gone.
    await sql`update media set claim_expires_at = clock_timestamp() - interval '1 second'`.execute(
      f.harness.handle.db,
    );
    expect((await sweep()).count).toBe(1);
    await nothingLeft(f);
    await retrySucceeds();
    await reset();
  });

  it('never touches a live copy: a sweep and a late discard leave a published copy readable', async () => {
    const id = (await upload()).json<Descriptor>().id;
    expect((await sweep()).count).toBe(0);
    await sql`update media set expires_at = clock_timestamp() - interval '1 hour' where id = ${id}`.execute(
      f.harness.handle.db,
    );
    expect((await sweep()).count).toBe(0);
    expect((await f.read(id)).status).toBe(200);
    expect(await listFiles(f.harness.mediaDir)).toHaveLength(3);
    // `reset` expires every row, live ones included, to empty the fixture for the next test.
    await reset();
  });

  it('the failed attempt records no idempotency outcome: the retry with the same key creates the copy', async () => {
    current.hooks = {
      beforePublish: async (id) => {
        await expire(id);
        await sweep();
      },
    };
    retryable409(await upload({ 'idempotency-key': KEY }));
    expect(
      await f.harness.handle.db.selectFrom('idempotency_record').selectAll().execute(),
    ).toEqual([]);
    const id = await retrySucceeds({ 'idempotency-key': KEY });
    const replay = await upload({ 'idempotency-key': KEY });
    expect(replay.status).toBe(201);
    expect(replay.json<Descriptor>().id).toBe(id);
    await reset();
  });
});

// --------------------------------------------------------------------------------------------

describe('idempotent upload', () => {
  let f: Fixture;
  const gate: { release: (() => void) | undefined; entered: boolean } = {
    release: undefined,
    entered: false,
  };

  const isHeld = (): boolean => gate.release !== undefined;
  const openGate = (): void => {
    gate.release?.();
  };

  beforeAll(async () => {
    f = await fixture({
      hooks: {
        afterReserve: async () => {
          if (!gate.entered || gate.release !== undefined) return;
          await new Promise<void>((resolve) => {
            gate.release = resolve;
          });
        },
      },
    });
  });
  afterAll(async () => {
    await f.harness.close();
  });

  it('replays the recorded 201 for the same key and bytes, without a second copy', async () => {
    const bytes = await png(40, 30);
    const first = await f.upload('image/png', bytes, { 'idempotency-key': KEY });
    expect(first.status, first.text).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const second = await f.upload('image/png', bytes, { 'idempotency-key': KEY });
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(second.headers.location).toBe(first.headers.location);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(await mediaRows(f)).toHaveLength(1);
    expect(await listFiles(f.harness.mediaDir)).toHaveLength(1);
    expect(await auditActions(f, 'media.uploaded')).toHaveLength(1);
  });

  it('refuses the same key for other bytes or another declared type with 409, creating nothing', async () => {
    const before = (await mediaRows(f)).length;
    const bytes = await png(41, 31);
    const other = await f.upload('image/png', bytes, { 'idempotency-key': KEY });
    expect(f.problem(other, 409, 'idempotency_key_reused').retryable).toBe(false);
    const differentType = await f.upload('application/pdf', pdf(), { 'idempotency-key': KEY });
    f.problem(differentType, 409, 'idempotency_key_reused');
    expect(await mediaRows(f)).toHaveLength(before);
    expect(await listFiles(f.harness.mediaDir)).toHaveLength(before);
  });

  it('keeps keys apart per principal', async () => {
    const bytes = await png(40, 30);
    const own = await f.harness.http('POST', API, {
      headers: { ...bearer(f.agent.token), 'content-type': 'image/png', 'idempotency-key': KEY },
      bytes,
    });
    expect(own.status, own.text).toBe(201);
    expect(own.headers['idempotent-replayed']).toBeUndefined();
    expect(await mediaRows(f)).toHaveLength(2);
  });

  it('refuses a malformed key with 400', async () => {
    for (const key of ['short', 'has spaces in it 0123456789', 'x'.repeat(65)]) {
      const response = await f.upload('image/png', await png(), { 'idempotency-key': key });
      expect(f.problem(response, 400, 'invalid_request').errors?.[0]?.code).toBe(
        'invalid_idempotency_key',
      );
    }
  });

  it('answers a concurrent request with the same key 409 idempotency_in_progress and Retry-After', async () => {
    const bytes = await png(30, 20);
    const key = 'concurrent-key-0123456789';
    gate.entered = true;
    gate.release = undefined;
    const first = f.upload('image/png', bytes, { 'idempotency-key': key });
    await eventually(() => Promise.resolve(isHeld()), 'the first upload to be held');
    const second = await f.upload('image/png', bytes, { 'idempotency-key': key });
    const problem = f.problem(second, 409, 'idempotency_in_progress');
    expect(problem.retryable).toBe(true);
    expect(Number(second.headers['retry-after'])).toBeGreaterThan(0);
    openGate();
    const done = await first;
    expect(done.status, done.text).toBe(201);
    gate.entered = false;
    const replay = await f.upload('image/png', bytes, { 'idempotency-key': key });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json<Descriptor>().id).toBe(done.json<Descriptor>().id);
  });

  it('admits only one of two requests that arrive together with the same key', async () => {
    // The key is taken before the first `await` of the upload (admission reads the volume), so
    // two requests dispatched at the same moment cannot both pass the in-flight check.
    const bytes = await png(60, 40);
    const key = 'simultaneous-key-0123456789';
    const before = (await mediaRows(f)).length;
    const [one, two] = await Promise.all([
      f.upload('image/png', bytes, { 'idempotency-key': key }),
      f.upload('image/png', bytes, { 'idempotency-key': key }),
    ]);
    expect([one.status, two.status].sort()).toEqual([201, 409]);
    const refused = one.status === 409 ? one : two;
    f.problem(refused, 409, 'idempotency_in_progress');
    expect(await mediaRows(f)).toHaveLength(before + 1);
  });

  it('replays the recorded outcome even if the copy was withdrawn by a later purge (D-085 L1)', async () => {
    const key = 'replay-withdrawn-0123456789';
    const bytes = await png(20, 20);
    const first = await f.upload('image/png', bytes, { 'idempotency-key': key });
    const { id } = first.json<Descriptor>();
    await sql`update media set state = 'withdrawn' where id = ${id}`.execute(f.harness.handle.db);
    const replay = await f.upload('image/png', bytes, { 'idempotency-key': key });
    // The replay is the recorded response (within the retention); the copy itself reads 404.
    expect(replay.status).toBe(201);
    expect(replay.json<Descriptor>().id).toBe(id);
    f.problem(await f.read(id), 404, 'not_found');
  });
});

// --------------------------------------------------------------------------------------------

describe('a published copy whose file is missing', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await fixture();
  });
  afterAll(async () => {
    await f.harness.close();
  });

  const publish = async (width = 700) => {
    const response = await f.upload('image/png', await png(width, 500));
    expect(response.status, response.text).toBe(201);
    const { id } = response.json<Descriptor>();
    const row = await f.harness.handle.db
      .selectFrom('media')
      .select(['content_hash', 'byte_size'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    const files = mediaFiles(f.harness.mediaDir);
    return { id, hash: String(row.content_hash), size: Number(row.byte_size), files };
  };

  /** What may not appear in a response or in a log: the path, the hash, the file name. */
  const leaks = (text: string, hash: string): string[] =>
    [f.harness.mediaDir, hash, 'objects/', '/data/media', 'ENOENT'].filter((needle) =>
      text.includes(needle),
    );

  it('answers 500 media_file_missing without a path or hash, logs the ID only, audits once', async () => {
    const { id, hash, files } = await publish();
    await unlink(files.object(id, hash));
    const logStart = f.harness.logs.length;

    const first = await f.read(id);
    const problem = f.problem(first, 500, 'media_file_missing');
    expect(problem.retryable).toBe(false);
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(leaks(first.text, hash)).toEqual([]);
    // Not cacheable and not a 404: the copy is published but cannot be served.
    expect(first.headers['cache-control']).toMatch(/no-store|no-cache/u);

    const again = await f.read(id);
    f.problem(again, 500, 'media_file_missing');

    const logged = f.harness.logs.slice(logStart).join('\n');
    expect(logged).toContain(id);
    expect(logged).toContain('file_missing');
    expect(leaks(logged, hash)).toEqual([]);

    // One audit entry on the first detection, none for the repeat; the row is marked.
    const entries = (await auditActions(f, 'media.integrity.failed')).filter(
      (entry) => entry.entity_id === id,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.metadata).toEqual({ reason: 'missing' });
    const row = await f.harness.handle.db
      .selectFrom('media')
      .select(['state', 'missing_since'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(row.state).toBe('live');
    expect(row.missing_since).not.toBeNull();
    // A conditional request does not hide the failure behind a 304.
    f.problem(await f.read(id, '', { 'if-none-match': `"${hash}"` }), 500, 'media_file_missing');
  });

  it('refuses to serve a file whose size differs from the record', async () => {
    const { id, hash, size, files } = await publish(710);
    await truncate(files.object(id, hash), size - 1);
    const response = await f.read(id);
    f.problem(response, 500, 'media_file_missing');
    expect(leaks(response.text, hash)).toEqual([]);
    const entry = (await auditActions(f, 'media.integrity.failed')).find(
      (candidate) => candidate.entity_id === id,
    );
    expect(entry?.metadata).toEqual({ reason: 'size_mismatch' });
  });

  it('fails only the damaged rendition: the original and the other renditions stay readable', async () => {
    const { id, hash, files } = await publish(720);
    await unlink(files.objectRendition(id, hash, 320));
    f.problem(await f.read(id, '?rendition=w320'), 500, 'media_file_missing');
    expect((await f.read(id)).status).toBe(200);
    expect((await f.read(id, '?rendition=w640')).status).toBe(200);
  });

  it('serves a healthy copy as stored and keeps ETag equal to the content hash', async () => {
    const { id, hash, size, files } = await publish(730);
    const read = await f.read(id);
    expect(read.status).toBe(200);
    expect((await stat(files.object(id, hash))).size).toBe(size);
    expect(read.headers.etag).toBe(`"${hash}"`);
    expect(sha256(read.raw)).toBe(hash);
  });

  it('keeps hostile input, names and content out of the logs', async () => {
    const logStart = f.harness.logs.length;
    await f.upload('image/png', Buffer.from(`not a png ${MARKER}`), {
      'content-disposition': 'attachment; filename="../../secret-name.png"',
      'x-file-name': 'secret-name.png',
    });
    await f.upload('text/html', Buffer.from(`<html>${MARKER}</html>`));
    const ok = await f.upload('image/png', await png(16, 12, true));
    expect(ok.status).toBe(201);
    const logged = f.harness.logs.slice(logStart).join('\n');
    expect(logged).not.toContain(MARKER);
    expect(logged).not.toContain('secret-name');
    expect(logged).not.toContain(f.harness.mediaDir);
    expect(logged).not.toMatch(/[0-9a-f]{64}/u);
  });
});
