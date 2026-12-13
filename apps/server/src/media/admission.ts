import { ApiError } from '../http/problem.ts';
import type { MediaPolicy } from './policy.ts';

/**
 * Admission of uploads (docs/MEDIA_STORAGE.md §2.3, §2.6): the in-flight limits and the free-space
 * reserve are checked **and taken in one synchronous step**, so simultaneous uploads cannot
 * together exceed them (a time-of-check/time-of-use gap is an acceptance failure, D-085 O-9).
 * Nothing is awaited between reading the shared counters and updating them; the only awaited
 * input, the free space of the volume, is read before and compared against the reservations of
 * everyone admitted so far.
 *
 * The application is one process (D-066), so the counters live in memory and cannot outlive a
 * crash: a restart starts with no in-flight uploads, and the pending rows they left are collected
 * by recovery.
 */

export interface UploadLease {
  /** Bytes this upload may still need beyond what it has written. */
  readonly reservedBytes: number;
  /**
   * Replaces the estimate by the exact bytes the stored copy and its renditions will occupy and
   * checks the reserve again. Throws `503 unavailable` when the volume cannot hold them.
   */
  adjust(actualBytes: number): Promise<void>;
  /** Gives the reservation back; safe to call twice. */
  release(): void;
}

export interface Admission {
  /** Takes a slot and reserves `bytes`; throws `429 rate_limited` or `503 unavailable`. */
  acquire(principalId: string, bytes: number): Promise<UploadLease>;
  /** Snapshot for tests and operational insight. */
  stats(): { inFlight: number; reservedBytes: number };
}

export function createAdmission(
  policy: MediaPolicy,
  freeSpace: () => Promise<number>,
  retryAfterSeconds = 5,
): Admission {
  const perPrincipal = new Map<string, number>();
  let total = 0;
  let reserved = 0;

  const hasRoom = (free: number, needed: number, others: number): boolean =>
    free - others - needed >= policy.freeSpaceReserveBytes;

  return {
    async acquire(principalId, bytes) {
      const free = await freeSpace();
      // From here to the return there is no `await`: the checks and the takes are atomic.
      const own = perPrincipal.get(principalId) ?? 0;
      if (
        own >= policy.concurrency.maxInFlightPerPrincipal ||
        total >= policy.concurrency.maxInFlightTotal
      ) {
        throw new ApiError('rate_limited', { retryAfterSeconds });
      }
      if (!hasRoom(free, bytes, reserved)) throw new ApiError('unavailable');
      perPrincipal.set(principalId, own + 1);
      total += 1;
      reserved += bytes;
      let held = bytes;
      let released = false;
      return {
        get reservedBytes() {
          return held;
        },
        async adjust(actual) {
          const now = await freeSpace();
          if (released) return;
          const others = reserved - held;
          if (!hasRoom(now, actual, others)) throw new ApiError('unavailable');
          reserved = others + actual;
          held = actual;
        },
        release() {
          if (released) return;
          released = true;
          reserved -= held;
          total -= 1;
          const remaining = (perPrincipal.get(principalId) ?? 1) - 1;
          if (remaining <= 0) perPrincipal.delete(principalId);
          else perPrincipal.set(principalId, remaining);
        },
      };
    },
    stats: () => ({ inFlight: total, reservedBytes: reserved }),
  };
}

/**
 * Concurrent decode/re-encode/sanitize jobs (`processing_slots`). A waiting upload waits **inside
 * its own deadline**: the wait is bounded, and when the deadline passes first the waiter leaves
 * the queue and is refused (`408 upload_timeout`), so a stuck job cannot hold requests forever.
 */
export interface ProcessingSlots {
  /** Resolves with a release function; rejects when `waitMs` elapses first. */
  acquire(waitMs: number): Promise<() => void>;
  stats(): { running: number; waiting: number };
}

export class SlotTimeout extends Error {
  constructor() {
    super('The processing slot was not free in time.');
    this.name = 'SlotTimeout';
  }
}

export function createProcessingSlots(count: number): ProcessingSlots {
  let running = 0;
  const waiters: { grant(): void }[] = [];

  const release = (): void => {
    running -= 1;
    const next = waiters.shift();
    if (next !== undefined) {
      running += 1;
      next.grant();
    }
  };

  return {
    acquire(waitMs) {
      if (running < count) {
        running += 1;
        return Promise.resolve(once(release));
      }
      return new Promise<() => void>((resolve, reject) => {
        const waiter = {
          grant: () => {
            clearTimeout(timer);
            resolve(once(release));
          },
        };
        const timer = setTimeout(
          () => {
            const index = waiters.indexOf(waiter);
            if (index >= 0) waiters.splice(index, 1);
            reject(new SlotTimeout());
          },
          Math.max(0, waitMs),
        );
        waiters.push(waiter);
      });
    },
    stats: () => ({ running, waiting: waiters.length }),
  };
}

function once(action: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    action();
  };
}
