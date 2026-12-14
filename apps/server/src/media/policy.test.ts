import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  acceptedTypes,
  defaultMediaPolicy,
  lookupType,
  MAX_GC_GRACE_SECONDS,
  withGcGrace,
  withUploadLimits,
  type DecodedBounds,
} from './policy.ts';
import { mediaHeaders } from './serve.ts';
import { matchesDeclared, sniff } from './sniff.ts';

interface SpecType {
  type: string;
  kind: string;
  sniff: string;
  disposition: string;
  max_upload_bytes: number;
  decoded: Record<string, number>;
}

const spec = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../spec/openapi/media-policy.json', import.meta.url)),
    'utf8',
  ),
) as {
  upload_byte_ceiling: number;
  types: SpecType[];
  renditions: { widths: number[] };
  timings: Record<string, number>;
  collection: { minimum_age_seconds: number };
  concurrency: Record<string, number>;
  storage: { free_space_reserve_bytes: number };
  response_headers: {
    every_media_response: Record<string, string>;
    attachment_types: Record<string, string>;
  };
};

const CAMEL: Record<string, keyof DecodedBounds> = {
  max_pixels: 'maxPixels',
  max_side: 'maxSide',
  max_frames: 'maxFrames',
  max_total_pixels: 'maxTotalPixels',
  max_elements: 'maxElements',
  max_depth: 'maxDepth',
  max_rendition_side: 'maxRenditionSide',
  max_duration_seconds: 'maxDurationSeconds',
  max_tracks: 'maxTracks',
  max_boxes: 'maxBoxes',
  max_box_depth: 'maxBoxDepth',
};

describe('the policy equals spec/openapi/media-policy.json', () => {
  const policy = defaultMediaPolicy();

  it('has the same types, in the same order, with the same limits and bounds', () => {
    expect(policy.types.map((entry) => entry.type)).toEqual(spec.types.map((entry) => entry.type));
    for (const expected of spec.types) {
      const actual = policy.types.find((entry) => entry.type === expected.type);
      expect(actual?.kind).toBe(expected.kind);
      expect(actual?.sniff).toBe(expected.sniff);
      expect(actual?.disposition).toBe(expected.disposition);
      expect(actual?.maxUploadBytes).toBe(expected.max_upload_bytes);
      const decoded = Object.fromEntries(
        Object.entries(expected.decoded).map(([key, value]): [string, number] => [
          CAMEL[key] ?? key,
          value,
        ]),
      );
      expect(actual?.decoded).toEqual(decoded);
    }
  });

  it('has the same ceiling, widths, timings, concurrency and reserve', () => {
    expect(policy.uploadByteCeiling).toBe(spec.upload_byte_ceiling);
    expect([...policy.renditionWidths]).toEqual(spec.renditions.widths);
    expect(policy.timings).toEqual({
      pendingTtlSeconds: spec.timings['pending_ttl_seconds'],
      uploadRequestDeadlineSeconds: spec.timings['upload_request_deadline_seconds'],
      uploadIdleTimeoutSeconds: spec.timings['upload_idle_timeout_seconds'],
      processingBudgetSeconds: spec.timings['processing_budget_seconds'],
      sweepMarginSeconds: spec.timings['sweep_margin_seconds'],
      claimLeaseSeconds: spec.timings['claim_lease_seconds'],
    });
    expect(policy.collection).toEqual({
      graceSeconds: spec.timings['gc_grace_seconds'],
      graceMinSeconds: spec.timings['gc_grace_min_seconds'],
    });
    // The two numbers of the collection block are the same decision (O-1).
    expect(policy.collection.graceSeconds).toBe(spec.collection.minimum_age_seconds);
    expect(policy.concurrency).toEqual({
      maxInFlightPerPrincipal: spec.concurrency['max_in_flight_uploads_per_principal'],
      maxInFlightTotal: spec.concurrency['max_in_flight_uploads_total'],
      processingSlots: spec.concurrency['processing_slots'],
    });
    expect(policy.freeSpaceReserveBytes).toBe(spec.storage.free_space_reserve_bytes);
  });

  it('keeps the request deadline below the pending lifetime and the lease above the budget', () => {
    expect(policy.timings.uploadRequestDeadlineSeconds).toBeLessThan(
      policy.timings.pendingTtlSeconds,
    );
    expect(policy.timings.claimLeaseSeconds).toBeGreaterThan(
      policy.timings.processingBudgetSeconds,
    );
  });

  it('sends the headers of the contract on every media response', () => {
    const headers = mediaHeaders('0193a5c4-7e40-7a00-8000-000000000001', 'inline');
    for (const [name, value] of Object.entries(spec.response_headers.every_media_response)) {
      expect(headers[name.toLowerCase()]).toBe(value);
    }
    expect(headers['content-disposition']).toBeUndefined();
    const pdf = mediaHeaders('0193a5c4-7e40-7a00-8000-000000000001', 'attachment');
    expect(pdf['content-disposition']).toBe(
      spec.response_headers.attachment_types['Content-Disposition']?.replace(
        '<id>',
        '0193a5c4-7e40-7a00-8000-000000000001',
      ),
    );
  });
});

describe('the declared type', () => {
  const policy = defaultMediaPolicy();

  it('is compared case-insensitively and without parameters', () => {
    expect(lookupType(policy, 'IMAGE/PNG')?.type).toBe('image/png');
    expect(lookupType(policy, ' image/png ')?.type).toBe('image/png');
    for (const bad of [
      'image/png; charset=utf-8',
      'text/html',
      'image/svg',
      'application/octet-stream',
      'image/png,image/jpeg',
      '',
      undefined,
    ]) {
      expect(lookupType(policy, bad), String(bad)).toBeUndefined();
    }
    expect(acceptedTypes(policy)).toHaveLength(8);
  });

  it('is checked against what the bytes are', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(matchesDeclared(sniff(png), 'png')).toBe(true);
    expect(matchesDeclared(sniff(png), 'jpeg')).toBe(false);
  });
});

describe('MEDIA_GC_GRACE_SECONDS', () => {
  it('sets only the grace period, within [24 hours, ten years]', () => {
    const changed = withGcGrace(defaultMediaPolicy(), '172800');
    expect(changed.collection).toEqual({ graceSeconds: 172_800, graceMinSeconds: 86_400 });
    expect(changed.types).toEqual(defaultMediaPolicy().types);
    expect(withGcGrace(defaultMediaPolicy(), undefined)).toEqual(defaultMediaPolicy());
    expect(withGcGrace(defaultMediaPolicy(), ' ')).toEqual(defaultMediaPolicy());
    expect(withGcGrace(defaultMediaPolicy(), '86400').collection.graceSeconds).toBe(86_400);
    expect(
      withGcGrace(defaultMediaPolicy(), String(MAX_GC_GRACE_SECONDS)).collection.graceSeconds,
    ).toBe(MAX_GC_GRACE_SECONDS);
    for (const bad of [
      '86399',
      '0',
      '-1',
      '1e6',
      '12.5',
      'abc',
      String(MAX_GC_GRACE_SECONDS + 1),
    ]) {
      expect(() => withGcGrace(defaultMediaPolicy(), bad), bad).toThrow(
        /Invalid MEDIA_GC_GRACE_SECONDS/u,
      );
    }
  });
});

describe('MEDIA_UPLOAD_LIMITS', () => {
  it('changes only the named types', () => {
    const changed = withUploadLimits(defaultMediaPolicy(), 'image/gif=5');
    expect(lookupType(changed, 'image/gif')?.maxUploadBytes).toBe(5);
    expect(lookupType(changed, 'image/png')?.maxUploadBytes).toBe(26_214_400);
    expect(withUploadLimits(defaultMediaPolicy(), undefined)).toEqual(defaultMediaPolicy());
    expect(withUploadLimits(defaultMediaPolicy(), '  ')).toEqual(defaultMediaPolicy());
  });
});
