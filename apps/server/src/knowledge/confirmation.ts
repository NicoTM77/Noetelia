import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { canonicalJson } from '../http/idempotency.ts';
import { ApiError, type ValidationItem } from '../http/problem.ts';

/**
 * Dry run and confirmation token of the write safeguards (docs/API_SPECIFICATION.md §14.3 "Dry run
 * and confirmation", "Confirmation token"; D-051, D-055, D-6/D-086). The token is stateless: a
 * signed statement that a dry run of exactly this request was evaluated at this revision for this
 * session less than ten minutes ago, plus a digest of the dependents that dry run showed. Nothing
 * is stored, so there is nothing to clean up and a restart does not invalidate a pending dialog.
 *
 * A token confirms a write only if the same operation, target, `If-Match` revision, session and
 * request fingerprint are presented (`mismatch`, never saying which part differs), at most ten
 * minutes have passed (`expired`) and the dependents are still those previewed (`void`: the
 * target's state changed in a way that does not change its revision).
 */

export const CONFIRMATION_TTL_MS = 600_000;

const TOKEN_HEADER_PATH = '/X-Confirmation-Token';
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/u;
const SIGNATURE_LENGTH = 43; // base64url of 32 bytes

export type InvalidReason = 'expired' | 'void' | 'mismatch';

/**
 * What a dry run reports of what depends on the entity it would remove: for a claim removal
 * (§14.3 "Claim removal") entity type `claim` and kind `citation` or `relationship`; for a delete
 * the entity type is the kind of entity that has the dependents and `kind` is an open set
 * (`DependentSummary` of `v1.yaml`: `citation`, `relationship`, `child_section`, ...).
 */
export interface DependentSummary {
  readonly entity_type:
    'article' | 'section' | 'claim' | 'source' | 'folder' | 'tag' | 'relationship';
  readonly kind: string;
  readonly count: number;
}

export interface ClaimRemoval {
  /** The removed claims that have dependents, sorted. */
  readonly claimIds: readonly string[];
  readonly dependents: readonly DependentSummary[];
}

export interface Warning {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface DryRunResult {
  readonly dry_run: true;
  readonly valid: true;
  readonly warnings: readonly Warning[];
  readonly dependents: readonly DependentSummary[];
  readonly affected_objectives: readonly { id: string }[];
  readonly confirmation_required: boolean;
  readonly confirmation_token: string;
  readonly expires_at: string;
}

export function confirmationRequired(): ApiError {
  return new ApiError('state_conflict', {
    errors: [
      {
        location: 'header',
        path: TOKEN_HEADER_PATH,
        code: 'confirmation_required',
        message: 'This write needs the confirmation token of a matching dry run.',
      },
    ],
  });
}

export function confirmationInvalid(reason: InvalidReason): ApiError {
  const item: ValidationItem = {
    location: 'header',
    path: TOKEN_HEADER_PATH,
    code: 'confirmation_invalid',
    message: 'The confirmation token cannot confirm this write.',
    details: { reason },
  };
  return new ApiError('state_conflict', { errors: [item] });
}

/** A malformed token is a syntax problem of the header (`400`), reported with the others. */
export function parseConfirmationHeader(
  header: string | string[] | undefined,
  items: ValidationItem[],
): string | undefined {
  if (header === undefined) return undefined;
  const value = Array.isArray(header) ? header.join(', ') : header;
  if (!TOKEN_PATTERN.test(value)) {
    items.push({
      location: 'header',
      path: TOKEN_HEADER_PATH,
      code: 'invalid_format',
      message: 'Not a confirmation token.',
    });
    return undefined;
  }
  return value;
}

const digestOf = (value: unknown): string =>
  createHash('sha256').update(canonicalJson(value), 'utf8').digest('base64url').slice(0, 22);

function sign(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export interface GateOptions {
  /** HMAC key derived from the instance ID. */
  readonly key: Buffer;
  readonly now: Date;
  readonly operation: string;
  readonly targetId: string;
  /** The `If-Match` revision of the write. */
  readonly expectedRevision: string;
  /** The authenticated session: a token is never valid for another one. */
  readonly sessionId: string;
  /** SHA-256 of the request without `dry_run` (§9 form), see `requestFingerprint`. */
  readonly fingerprint: string;
  readonly dryRun: boolean;
  readonly token: string | undefined;
}

/**
 * The safeguard state of one conditional write: call `precheck` after the target was resolved and
 * its revision compared, write, then `settle` with what the write found.
 */
export class WriteGate {
  private readonly options: GateOptions;
  private presentedState: string | undefined;

  constructor(options: GateOptions) {
    this.options = options;
  }

  get dryRun(): boolean {
    return this.options.dryRun;
  }

  private bound(): string {
    const { operation, targetId, expectedRevision, sessionId, fingerprint } = this.options;
    return digestOf({ operation, targetId, expectedRevision, sessionId, fingerprint });
  }

  /**
   * Before anything is written. A `superseded` write needs a token (`confirmation_required`); a
   * token that is presented must match (`confirmation_invalid`). Returns whether a valid token was
   * presented, which is what permits removing claims that have dependents. A dry run needs no
   * token and reports instead of refusing.
   */
  precheck(superseded: boolean): { confirmed: boolean } {
    const { token, now, key } = this.options;
    if (this.options.dryRun) return { confirmed: true };
    if (token === undefined) {
      if (superseded) throw confirmationRequired();
      return { confirmed: false };
    }
    if (token.length <= SIGNATURE_LENGTH) throw confirmationInvalid('mismatch');
    const payload = token.slice(0, -SIGNATURE_LENGTH);
    const presented = Buffer.from(token.slice(-SIGNATURE_LENGTH));
    const expected = Buffer.from(sign(key, payload));
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
      throw confirmationInvalid('mismatch');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw confirmationInvalid('mismatch');
    }
    const claim = parsed as { h?: unknown; d?: unknown; e?: unknown } | null;
    if (
      claim === null ||
      typeof claim !== 'object' ||
      typeof claim.h !== 'string' ||
      typeof claim.d !== 'string' ||
      typeof claim.e !== 'number' ||
      claim.h !== this.bound()
    ) {
      throw confirmationInvalid('mismatch');
    }
    if (now.getTime() >= claim.e) throw confirmationInvalid('expired');
    this.presentedState = claim.d;
    return { confirmed: true };
  }

  /**
   * After the write ran in the open transaction. A presented token must still describe the
   * dependents found now (`void`; the throw rolls the write back). A dry run returns its result.
   */
  settle(
    superseded: boolean,
    removal: ClaimRemoval | undefined,
    warnings: readonly Warning[],
  ): DryRunResult | undefined {
    return this.finish(
      digestOf({
        claim_ids: removal?.claimIds ?? [],
        dependents: removal?.dependents ?? [],
      }),
      removal?.dependents ?? [],
      superseded || (removal?.claimIds.length ?? 0) > 0,
      warnings,
    );
  }

  /**
   * The same for a delete: the token binds the dependents the dry run showed (`void` when they
   * changed without changing the target's revision); the dry run says whether they need the
   * token.
   */
  settleDelete(
    dependents: readonly DependentSummary[],
    confirmationRequired: boolean,
  ): DryRunResult | undefined {
    return this.finish(
      digestOf({ claim_ids: [], dependents }),
      dependents,
      confirmationRequired,
      [],
    );
  }

  private finish(
    state: string,
    dependents: readonly DependentSummary[],
    confirmationRequired: boolean,
    warnings: readonly Warning[],
  ): DryRunResult | undefined {
    const { now, key } = this.options;
    if (!this.options.dryRun) {
      if (this.presentedState !== undefined && this.presentedState !== state) {
        throw confirmationInvalid('void');
      }
      return undefined;
    }
    const expires = now.getTime() + CONFIRMATION_TTL_MS;
    const payload = Buffer.from(JSON.stringify({ h: this.bound(), d: state, e: expires })).toString(
      'base64url',
    );
    return {
      dry_run: true,
      valid: true,
      warnings,
      dependents,
      affected_objectives: [],
      confirmation_required: confirmationRequired,
      confirmation_token: `${payload}${sign(key, payload)}`,
      expires_at: new Date(expires).toISOString(),
    };
  }
}
