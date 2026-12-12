import { describe, expect, it } from 'vitest';

import { ApiError } from '../http/problem.ts';
import { createAdmission, createProcessingSlots, SlotTimeout } from './admission.ts';
import { defaultMediaPolicy, type MediaPolicy } from './policy.ts';

/**
 * Reservation under concurrent uploads (MEDIA_STORAGE.md §2.6, D-085 O-9 item 2): the in-flight
 * limits, the free-space reserve and the processing slot are checked and taken atomically, and a
 * wait for a slot is bounded by the caller's deadline.
 */

const GIB = 1024 ** 3;
const policy = (overrides: Partial<MediaPolicy> = {}): MediaPolicy => ({
  ...defaultMediaPolicy(),
  ...overrides,
});

async function refusal(promise: Promise<unknown>): Promise<ApiError | undefined> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  return undefined;
}

describe('in-flight limits', () => {
  it('admit two uploads per principal and four in total, and refuse the rest with Retry-After', async () => {
    const admission = createAdmission(policy(), () => Promise.resolve(100 * GIB));
    const results = await Promise.allSettled(
      ['a', 'a', 'a', 'b', 'b', 'c', 'c', 'd'].map((who) => admission.acquire(who, 1)),
    );
    // a: 2 of 3 admitted; b: 2; total of 4 reached, so c and d are refused although they are new.
    const outcomes = results.map((result) => result.status);
    expect(outcomes.filter((status) => status === 'fulfilled')).toHaveLength(4);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(4);
    for (const { reason } of refused) {
      expect(reason).toBeInstanceOf(ApiError);
      expect((reason as ApiError).code).toBe('rate_limited');
      expect((reason as ApiError).retryAfterSeconds).toBeGreaterThan(0);
    }
    expect(admission.stats().inFlight).toBe(4);
  });

  it('gives a slot back on release, once', async () => {
    const admission = createAdmission(policy(), () => Promise.resolve(100 * GIB));
    const first = await admission.acquire('a', 10);
    const second = await admission.acquire('a', 10);
    expect((await refusal(admission.acquire('a', 10)))?.code).toBe('rate_limited');
    first.release();
    first.release();
    expect(admission.stats()).toEqual({ inFlight: 1, reservedBytes: 10 });
    const third = await admission.acquire('a', 10);
    second.release();
    third.release();
    expect(admission.stats()).toEqual({ inFlight: 0, reservedBytes: 0 });
  });
});

describe('free-space reserve', () => {
  it('takes the reserve and every earlier reservation into account at once', async () => {
    // 1 GiB reserve + room for exactly three 400 MiB reservations on a 2.3 GiB volume.
    const free = 2.3 * GIB;
    const admission = createAdmission(
      policy({
        concurrency: { maxInFlightPerPrincipal: 50, maxInFlightTotal: 50, processingSlots: 1 },
      }),
      () => Promise.resolve(free),
    );
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => admission.acquire('a', 400 * 1024 ** 2)),
    );
    const admitted = results.filter((result) => result.status === 'fulfilled');
    expect(admitted).toHaveLength(3);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect((result.reason as ApiError).code).toBe('unavailable');
      }
    }
    // The decision does not depend on the order in which the free-space reads return.
    expect(admission.stats().reservedBytes).toBe(3 * 400 * 1024 ** 2);
  });

  it('is not fooled by free-space reads that finish out of order', async () => {
    const delays = [30, 0, 15, 5, 25, 10];
    let call = 0;
    const admission = createAdmission(
      policy({
        concurrency: { maxInFlightPerPrincipal: 50, maxInFlightTotal: 50, processingSlots: 1 },
      }),
      () => {
        const delay = delays[call++ % delays.length] ?? 0;
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(1.6 * GIB);
          }, delay);
        });
      },
    );
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => admission.acquire('a', 300 * 1024 ** 2)),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
  });

  it('counts the real size at adjustment and refuses what no longer fits', async () => {
    let free = 5 * GIB;
    const admission = createAdmission(policy(), () => Promise.resolve(free));
    const lease = await admission.acquire('a', 10);
    await lease.adjust(3 * GIB);
    expect(admission.stats().reservedBytes).toBe(3 * GIB);
    // Another upload now sees the adjusted reservation.
    expect((await refusal(admission.acquire('b', 2 * GIB)))?.code).toBe('unavailable');
    free = 3.5 * GIB;
    expect((await refusal(lease.adjust(3 * GIB)))?.code).toBe('unavailable');
    lease.release();
    expect(admission.stats()).toEqual({ inFlight: 0, reservedBytes: 0 });
  });
});

describe('processing slots', () => {
  it('serve waiters in order and release once', async () => {
    const slots = createProcessingSlots(1);
    const order: string[] = [];
    const first = await slots.acquire(1000);
    const second = slots.acquire(1000).then((release) => {
      order.push('second');
      return release;
    });
    const third = slots.acquire(1000).then((release) => {
      order.push('third');
      return release;
    });
    expect(slots.stats()).toEqual({ running: 1, waiting: 2 });
    first();
    first();
    (await second)();
    (await third)();
    expect(order).toEqual(['second', 'third']);
    expect(slots.stats()).toEqual({ running: 0, waiting: 0 });
  });

  it('bound the wait: a waiter leaves the queue when its time is up', async () => {
    const slots = createProcessingSlots(1);
    const holder = await slots.acquire(1000);
    const started = Date.now();
    await expect(slots.acquire(50)).rejects.toBeInstanceOf(SlotTimeout);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(slots.stats()).toEqual({ running: 1, waiting: 0 });
    // The slot is still usable by the next waiter, and nobody is granted a slot twice.
    const next = slots.acquire(1000);
    holder();
    (await next)();
    expect(slots.stats()).toEqual({ running: 0, waiting: 0 });
  });

  it('never grant more slots than configured', async () => {
    const slots = createProcessingSlots(2);
    const a = await slots.acquire(10);
    const b = await slots.acquire(10);
    await expect(slots.acquire(10)).rejects.toBeInstanceOf(SlotTimeout);
    a();
    b();
    expect(slots.stats().running).toBe(0);
  });
});
