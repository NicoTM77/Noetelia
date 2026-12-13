import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bearer } from '../test/knowledge-support.ts';
import { pdf, png } from '../test/media-fixtures.ts';
import {
  API,
  auditActions,
  eventually,
  fixture,
  listFiles,
  lowered,
  mediaRows,
  nothingLeft,
  type Fixture,
} from '../test/media-support.ts';
import { browserHeaders } from '../test/auth-harness.ts';
import { defaultMediaPolicy } from './policy.ts';
import { createWorkerRunner, type ProcessRunner } from './runner.ts';

/**
 * Limits and timing of `media.upload` (MEDIA_STORAGE.md §2, §2.2, §2.6; D-085 O-9): the byte limit
 * from the header and from the stream, the decoded bounds, the processing budget, stalled and
 * dropped uploads, the bounded wait for a processing slot and admission under concurrent uploads.
 */

describe('byte, decoded and processing limits', () => {
  let f: Fixture;
  const stub: { run: ProcessRunner['run'] | undefined } = { run: undefined };
  const real = createWorkerRunner();

  beforeAll(async () => {
    const base = defaultMediaPolicy();
    f = await fixture({
      policy: {
        ...base,
        types: base.types.map((type) =>
          type.type === 'image/png'
            ? { ...type, maxUploadBytes: 3000, decoded: { ...type.decoded, maxPixels: 100 } }
            : type.type === 'application/pdf'
              ? { ...type, maxUploadBytes: 400 }
              : type,
        ),
        timings: { ...base.timings, processingBudgetSeconds: 0.2 },
      },
      runner: {
        run: (request, budgetMs) => (stub.run ?? real.run)(request, budgetMs),
      },
    });
  });
  afterAll(async () => {
    await f.harness.close();
  });

  it('refuses a declared Content-Length above the limit before reading the body', async () => {
    const response = await f.upload('application/pdf', Buffer.concat([pdf(), Buffer.alloc(500)]));
    const problem = f.problem(response, 413, 'payload_too_large');
    expect(problem.limit).toBe('bytes');
    expect(response.headers.connection).toBe('close');
    await nothingLeft(f);
    // The same type within the limit is accepted.
    expect((await f.upload('application/pdf', pdf())).status).toBe(201);
  });

  it('counts a body without Content-Length as it streams and closes the connection at the limit', async () => {
    const before = (await mediaRows(f)).length;
    const chunked = f.harness.open(
      'POST',
      API,
      browserHeaders(f.owner, {
        'content-type': 'application/pdf',
        'transfer-encoding': 'chunked',
      }),
    );
    for (let i = 0; i < 6; i += 1) chunked.req.write(Buffer.alloc(100, 0x41));
    chunked.req.end();
    const response = await chunked.response;
    expect(f.problem(response, 413, 'payload_too_large').limit).toBe('bytes');
    expect(response.headers.connection).toBe('close');
    await eventually(
      async () => (await mediaRows(f)).length === before,
      'the refused copy to be discarded',
    );
    expect((await listFiles(f.harness.mediaDir)).every((name) => name.startsWith('objects/'))).toBe(
      true,
    );
  });

  it('refuses a decoded size above the bound with limit "decoded", from the header', async () => {
    const before = (await mediaRows(f)).length;
    const response = await f.upload('image/png', await png(20, 20));
    expect(f.problem(response, 413, 'payload_too_large').limit).toBe('decoded');
    expect((await mediaRows(f)).length).toBe(before);
    expect((await auditActions(f, 'media.upload.rejected')).at(-1)?.metadata).toEqual({
      reason: 'upload-over-decoded-limit',
      limit: 'decoded',
      media_type: 'image/png',
    });
  });

  it('aborts processing that exceeds the budget with limit "processing_budget" and stores nothing', async () => {
    const before = (await mediaRows(f)).length;
    let budget = -1;
    stub.run = (_request, budgetMs) => {
      budget = budgetMs;
      return new Promise((resolve) =>
        setTimeout(() => {
          resolve({ ok: false, kind: 'processing_budget' });
        }, budgetMs),
      );
    };
    try {
      const started = Date.now();
      const response = await f.upload('image/png', await png(8, 8));
      expect(f.problem(response, 413, 'payload_too_large').limit).toBe('processing_budget');
      expect(budget).toBe(200);
      expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    } finally {
      stub.run = undefined;
    }
    expect((await mediaRows(f)).length).toBe(before);
  });

  it('kills a real worker job that outlives the budget', async () => {
    const slow = await fixture({
      policy: lowered((base) => ({
        timings: { ...base.timings, processingBudgetSeconds: 0.001 },
      })),
    });
    try {
      const response = await slow.upload('image/png', await png(2500, 2500));
      expect(slow.problem(response, 413, 'payload_too_large').limit).toBe('processing_budget');
      await nothingLeft(slow);
    } finally {
      await slow.harness.close();
    }
  });
});

// --------------------------------------------------------------------------------------------

describe('stalled uploads and the bounded wait for a processing slot', () => {
  let f: Fixture;
  const release: { fns: (() => void)[] } = { fns: [] };

  beforeAll(async () => {
    f = await fixture({
      policy: lowered((base) => ({
        timings: {
          ...base.timings,
          uploadIdleTimeoutSeconds: 0.3,
          uploadRequestDeadlineSeconds: 1.2,
          pendingTtlSeconds: 30,
        },
      })),
      runner: {
        // A job that holds the only processing slot until the test lets it go.
        run: (request) =>
          new Promise((resolve) => {
            release.fns.push(() => {
              resolve({
                ok: true,
                result: {
                  storedType: request.policy.type,
                  stored: undefined,
                  renditions: [],
                },
              });
            });
          }),
      },
    });
  });
  afterAll(async () => {
    for (const fn of release.fns) fn();
    await f.harness.close();
  });

  const slow = (length = 5000) =>
    f.harness.open(
      'POST',
      API,
      browserHeaders(f.owner, {
        'content-type': 'application/pdf',
        'content-length': String(length),
      }),
    );

  it('answers 408 upload_timeout when the body goes silent, closes the connection and keeps nothing', async () => {
    const open = slow();
    open.req.write(pdf().subarray(0, 10));
    const started = Date.now();
    const response = await open.response;
    const problem = f.problem(response, 408, 'upload_timeout');
    expect(problem.retryable).toBe(true);
    expect(response.headers.connection).toBe('close');
    expect(Date.now() - started).toBeLessThan(1200);
    await nothingLeft(f);
  });

  it('answers 408 when a trickling body runs past the request deadline', async () => {
    const open = slow();
    const timer = setInterval(() => {
      open.req.write('x');
    }, 100);
    const started = Date.now();
    try {
      f.problem(await open.response, 408, 'upload_timeout');
    } finally {
      clearInterval(timer);
      open.req.destroy();
    }
    expect(Date.now() - started).toBeGreaterThanOrEqual(1100);
    expect(Date.now() - started).toBeLessThan(3000);
    await nothingLeft(f);
  });

  it('discards the copy when the client drops the connection', async () => {
    const open = slow();
    open.req.on('error', () => undefined);
    open.response.catch(() => undefined);
    open.req.write(pdf().subarray(0, 10));
    await eventually(async () => (await mediaRows(f)).length === 1, 'the pending copy');
    open.req.destroy();
    await eventually(async () => (await mediaRows(f)).length === 0, 'the dropped upload to go');
    await nothingLeft(f);
  });

  it('bounds the wait for the processing slot by the request deadline', async () => {
    const one = f.upload('application/pdf', pdf('first'));
    await eventually(
      () => Promise.resolve(release.fns.length === 1),
      'the first job to hold the slot',
    );
    const started = Date.now();
    const second = await f.upload('application/pdf', pdf('second'));
    const waited = Date.now() - started;
    // The waiter gave up at its own deadline, not when the job finished.
    f.problem(second, 408, 'upload_timeout');
    expect(waited).toBeGreaterThanOrEqual(900);
    expect(waited).toBeLessThan(2500);
    release.fns[0]?.();
    const first = await one;
    expect(first.status, first.text).toBe(201);
    const rows = await mediaRows(f);
    expect(rows.map((row) => row.state)).toEqual(['live']);
  });
});

// --------------------------------------------------------------------------------------------

describe('admission under concurrent uploads', () => {
  const free = { bytes: 100 * 1024 ** 3 };
  let f: Fixture;

  beforeAll(async () => {
    f = await fixture({
      policy: lowered((base) => ({ freeSpaceReserveBytes: 1000, timings: base.timings })),
      freeSpace: () => Promise.resolve(free.bytes),
    });
  });
  afterAll(async () => {
    await f.harness.close();
  });

  const stalled = (headers: Record<string, string>, length = 10_000) => {
    const open = f.harness.open('POST', API, {
      ...headers,
      'content-type': 'application/pdf',
      'content-length': String(length),
    });
    open.req.on('error', () => undefined);
    open.response.catch(() => undefined);
    open.req.write(pdf().subarray(0, 8));
    return open;
  };

  it('admits two uploads per principal, refuses the third with 429 and Retry-After, then admits again', async () => {
    free.bytes = 100 * 1024 ** 3;
    const a = stalled(browserHeaders(f.owner));
    const b = stalled(browserHeaders(f.owner));
    await eventually(async () => (await mediaRows(f)).length === 2, 'two admitted uploads');
    const third = await f.upload('application/pdf', pdf());
    const problem = f.problem(third, 429, 'rate_limited');
    expect(problem.retryable).toBe(true);
    expect(Number(third.headers['retry-after'])).toBeGreaterThan(0);
    // An agent is another principal and is admitted.
    const other = await f.harness.http('POST', API, {
      headers: { ...bearer(f.agent.token), 'content-type': 'application/pdf' },
      bytes: pdf(),
    });
    expect(other.status, other.text).toBe(201);
    a.req.destroy();
    b.req.destroy();
    await eventually(async () => (await mediaRows(f)).length === 1, 'the dropped uploads to go');
    expect((await f.upload('application/pdf', pdf())).status).toBe(201);
  });

  it('takes the reserve atomically: simultaneous uploads cannot together exceed it', async () => {
    // Room for two 10 000-byte reservations beyond the reserve of 1 000 bytes, not for three.
    const base = (await mediaRows(f)).length;
    free.bytes = 1000 + 2 * 10_000 + 5000;
    const agents = await Promise.all([f.addAgent(), f.addAgent(), f.addAgent(), f.addAgent()]);
    const statuses: number[] = [];
    const opens = agents.map((client) => {
      const open = stalled(bearer(client.token));
      open.response.then(
        (response) => statuses.push(response.status),
        () => undefined,
      );
      return open;
    });
    await eventually(() => Promise.resolve(statuses.length === 2), 'two refusals');
    expect(statuses).toEqual([503, 503]);
    expect((await mediaRows(f)).length).toBe(base + 2);
    for (const { req } of opens) req.destroy();
    free.bytes = 100 * 1024 ** 3;
    await eventually(async () => (await mediaRows(f)).length === base, 'the dropped uploads to go');
  });

  it('refuses with 503 unavailable when the volume is below the reserve', async () => {
    free.bytes = 1000 + 10;
    const response = await f.upload('application/pdf', pdf());
    const problem = f.problem(response, 503, 'unavailable');
    expect(problem.retryable).toBe(true);
    // The retry waits for an operator to act (MEDIA_STORAGE.md §7): there is no time to offer.
    expect(response.headers['retry-after']).toBeUndefined();
    free.bytes = 100 * 1024 ** 3;
    expect((await auditActions(f, 'media.upload.rejected')).at(-1)?.metadata).toEqual({
      reason: 'upload-storage-low',
      media_type: 'application/pdf',
    });
  });
});
