import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { browserHeaders } from '../test/auth-harness.ts';
import { bearer, insertMedia } from '../test/knowledge-support.ts';
import {
  H264,
  AAC,
  MARKER,
  SVG_PLAIN,
  animatedWebp,
  gif,
  jpeg,
  mp4,
  pdf,
  png,
  webp,
} from '../test/media-fixtures.ts';
import {
  API,
  auditActions,
  fixture,
  KEY,
  listFiles,
  mediaRows,
  nothingLeft,
  sha256,
  type Descriptor,
  type Fixture,
} from '../test/media-support.ts';

/**
 * Conformance of `media.upload` and `media.read` against the merged REST contract
 * (docs/API_SPECIFICATION.md §8.5.1, §14.3; spec/openapi/v1.yaml; docs/MEDIA_STORAGE.md), end to
 * end on a real PostgreSQL and a real media volume: authentication, CSRF, principal type, scope,
 * `404`, every allow-listed type, and declared type against actual bytes.
 */

const NOT_FOUND_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8cff';
const PENDING_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c02';
const WITHDRAWN_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c03';
const RETIRING_ID = '0193a5c4-7e10-7a3b-8c2d-4f5e6a7b8c04';

describe('authentication, authorization and visibility', () => {
  let f: Fixture;
  let readable: string;

  beforeAll(async () => {
    f = await fixture();
    const response = await f.upload('image/png', await png());
    readable = response.json<Descriptor>().id;
    const db = f.harness.handle.db;
    await insertMedia(db, { id: PENDING_ID, state: 'pending', mediaType: null });
    await insertMedia(db, { id: WITHDRAWN_ID, state: 'withdrawn' });
    await insertMedia(db, { id: RETIRING_ID, state: 'retiring' });
  });
  afterAll(async () => {
    await f.harness.close();
  });

  it('refuses a missing or invalid credential with 401 before it looks at the body', async () => {
    const bytes = await png();
    for (const headers of [
      {},
      { authorization: 'Bearer nope-not-a-token' },
      { authorization: 'Basic abc' },
      { cookie: '__Host-noetelia_session=not-a-session' },
    ]) {
      const post = await f.harness.http('POST', API, {
        headers: { 'content-type': 'image/png', ...headers },
        bytes,
      });
      f.problem(post, 401, 'unauthenticated');
      expect(post.headers['www-authenticate']).toMatch(/^Bearer realm="noetelia"/u);
      f.problem(
        await f.harness.http('GET', `${API}/${readable}`, { headers }),
        401,
        'unauthenticated',
      );
    }
    // Authentication precedes the size (413) and type (415) checks: an anonymous caller learns nothing.
    const huge = await f.harness.http('POST', API, {
      headers: { 'content-type': 'text/html', 'content-length': '999999999999' },
      bytes: new Uint8Array(0),
    });
    f.problem(huge, 401, 'unauthenticated');
    expect(await mediaRows(f)).toHaveLength(4);
  });

  it('requires the CSRF token of a browser session on the upload', async () => {
    const bytes = await png();
    const base = {
      cookie: f.owner.cookie,
      'content-type': 'image/png',
      origin: 'https://noetelia.example',
    };
    for (const headers of [
      base,
      { ...base, 'x-csrf-token': 'wrong' },
      { ...base, 'x-csrf-token': f.owner.csrf, origin: 'https://evil.example' },
    ]) {
      f.problem(await f.harness.http('POST', API, { headers, bytes }), 403, 'csrf_failed');
    }
    // Reads are safe methods: no token is needed.
    expect((await f.read(readable)).status).toBe(200);
    expect(await mediaRows(f)).toHaveLength(4);
  });

  it('allows an agent with both scopes, refuses a device and an agent missing either scope', async () => {
    const bytes = await png();
    const as = (token: string) =>
      f.harness.http('POST', API, {
        headers: { ...bearer(token), 'content-type': 'image/png' },
        bytes,
      });
    const created = await as(f.agent.token);
    expect(created.status, created.text).toBe(201);
    f.conforms('MediaDescriptor', created.json());

    f.problem(await as(f.device.token), 403, 'principal_not_permitted');
    for (const client of [f.readOnlyAgent, f.writeOnlyAgent]) {
      const refused = f.problem(await as(client.token), 403, 'insufficient_scope');
      expect(refused.required_scopes).toEqual(['knowledge:write', 'knowledge:read']);
    }
  });

  it('reads with knowledge:read for a session, a device and an agent, and refuses without it', async () => {
    const asBearer = (token: string) =>
      f.harness.http('GET', `${API}/${readable}`, { headers: bearer(token) });
    for (const client of [f.agent, f.readOnlyAgent, f.device]) {
      expect((await asBearer(client.token)).status).toBe(200);
    }
    for (const client of [f.writeOnlyAgent, f.deviceNoRead]) {
      const refused = f.problem(await asBearer(client.token), 403, 'insufficient_scope');
      expect(refused.required_scopes).toEqual(['knowledge:read']);
    }
    // The scope is checked before the target is resolved: no existence oracle for a caller without it.
    const unknown = await f.harness.http('GET', `${API}/${NOT_FOUND_ID}`, {
      headers: bearer(f.writeOnlyAgent.token),
    });
    f.problem(unknown, 403, 'insufficient_scope');
  });

  it('answers the same 404 for an unknown, pending, withdrawn and retiring copy', async () => {
    const bodies = new Set<string>();
    for (const id of [NOT_FOUND_ID, PENDING_ID, WITHDRAWN_ID, RETIRING_ID]) {
      const response = await f.read(id);
      f.problem(response, 404, 'not_found');
      const body = response.json();
      delete body['request_id'];
      bodies.add(JSON.stringify(body));
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    }
    expect(bodies.size).toBe(1);
  });

  it('refuses a malformed ID or query before any file is touched', async () => {
    for (const path of [
      '..%2F..%2F..%2Fetc%2Fpasswd',
      '%2e%2e',
      `${readable}%00`,
      `${readable}%2F..%2F${readable}`,
      readable.toUpperCase(),
      'not-a-uuid',
      `${readable}.png`,
    ]) {
      const response = await f.harness.http('GET', `${API}/${path}`, {
        headers: { cookie: f.owner.cookie },
      });
      expect([400, 404], `${path}: ${response.text}`).toContain(response.status);
      expect(response.headers['content-type']).toContain('application/problem+json');
    }
    f.problem(await f.read(readable, '?rendition=../../etc/passwd'), 400, 'invalid_request');
    f.problem(await f.read(readable, '?rendition=w999'), 400, 'invalid_request');
    f.problem(await f.read(readable, '?rendition=original&rendition=w320'), 400, 'invalid_request');
    f.problem(await f.read(readable, '?x=1'), 400, 'invalid_request');
    const key = await f.harness.http('GET', `${API}/${readable}`, {
      headers: { cookie: f.owner.cookie, 'idempotency-key': KEY },
    });
    expect(f.problem(key, 400, 'invalid_request').errors?.[0]?.code).toBe(
      'idempotency_unsupported',
    );
  });

  it('answers other methods on the media routes with 405', async () => {
    const put = await f.harness.http('PUT', `${API}/${readable}`, {
      headers: browserHeaders(f.owner),
      body: {},
    });
    f.problem(put, 405, 'method_not_allowed');
    const del = await f.harness.http('DELETE', `${API}/${readable}`, {
      headers: browserHeaders(f.owner),
    });
    f.problem(del, 405, 'method_not_allowed');
  });
});

// --------------------------------------------------------------------------------------------

describe('upload and serving of every allow-listed type', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await fixture();
  });
  afterAll(async () => {
    await f.harness.close();
  });

  async function stored(type: string, bytes: Uint8Array) {
    const response = await f.upload(type, bytes);
    expect(response.status, response.text).toBe(201);
    const descriptor = response.json<Descriptor>();
    f.conforms('MediaDescriptor', descriptor);
    expect(descriptor.media_type).toBe(type);
    expect(response.headers.location).toBe(`${API}/${descriptor.id}`);
    expect(response.headers['cache-control']).toBe('no-store');
    const read = await f.read(descriptor.id);
    expect(read.status).toBe(200);
    expect(read.headers['content-type']).toBe(type);
    expect(read.raw).toHaveLength(descriptor.byte_size);
    // Strong ETag over the SHA-256 of the served bytes, equal at upload and at read.
    expect(read.headers.etag).toBe(`"${sha256(read.raw)}"`);
    expect(response.headers.etag).toBe(read.headers.etag);
    for (const [name, value] of Object.entries({
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, no-cache',
    })) {
      expect(read.headers[name], name).toBe(value);
    }
    expect(read.headers['accept-ranges']).toBeUndefined();
    return { descriptor, read, response };
  }

  it('re-encodes a PNG, strips metadata and offers renditions only below its width', async () => {
    const upload = await png(700, 500, true);
    const { descriptor, read } = await stored('image/png', upload);
    expect(read.raw.toString('latin1')).not.toContain(MARKER);
    expect(descriptor).toMatchObject({ kind: 'raster', width: 700, height: 500 });
    expect(descriptor.renditions.map((r) => [r.rendition, r.width, r.height])).toEqual([
      ['original', 700, 500],
      ['w320', 320, 229],
      ['w640', 640, 457],
    ]);
    const rendition = await f.read(descriptor.id, '?rendition=w320');
    expect(rendition.status).toBe(200);
    expect(rendition.headers['content-type']).toBe('image/png');
    expect(rendition.headers.etag).toBe(`"${sha256(rendition.raw)}"`);
    expect(rendition.headers.etag).not.toBe(read.headers.etag);
    expect((await f.read(descriptor.id, '?rendition=original')).raw.equals(read.raw)).toBe(true);
    f.problem(await f.read(descriptor.id, '?rendition=w1280'), 404, 'not_found');
  });

  it('re-encodes a JPEG and drops its EXIF block', async () => {
    const { descriptor, read } = await stored('image/jpeg', await jpeg(64, 32, {}));
    expect(read.raw.toString('latin1')).not.toContain(MARKER);
    expect(read.raw.toString('latin1')).not.toContain('Exif');
    expect([descriptor.width, descriptor.height]).toEqual([64, 32]);
  });

  it('stores a WebP, an animated WebP and a GIF without their metadata', async () => {
    const still = await stored('image/webp', await webp(16, 12, { metadata: true }));
    expect(still.read.raw.toString('latin1')).not.toContain(MARKER);
    const animated = await stored('image/webp', await animatedWebp(3));
    expect(animated.read.raw.toString('latin1')).not.toContain(MARKER);
    expect(animated.descriptor.renditions.map((r) => r.rendition)).toEqual(['original']);
    const animation = await stored('image/gif', gif(2, 8, 6, true));
    expect(animation.read.raw.toString('latin1')).not.toContain(MARKER);
    expect(animation.read.raw.toString('latin1')).not.toContain('<html>');
  });

  it('sanitizes an SVG, serves it sandboxed and renders its PNG renditions', async () => {
    const hostile =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" onload="alert(1)"><script>alert(2)</script>' +
      '<rect width="100" height="50" fill="red" onclick="alert(3)"/></svg>';
    const { descriptor, read } = await stored('image/svg+xml', Buffer.from(hostile));
    expect(read.raw.toString()).not.toMatch(/script|alert|onload|onclick/u);
    expect(read.raw.toString()).toContain('<rect');
    expect(descriptor.kind).toBe('vector');
    const rendition = await f.read(descriptor.id, '?rendition=w640');
    expect(rendition.status).toBe(200);
    expect(rendition.headers['content-type']).toBe('image/png');
    expect(rendition.raw.subarray(1, 4).toString()).toBe('PNG');
  });

  it('stores MP4 video and M4A audio byte for byte', async () => {
    const video = mp4({ tracks: [H264, AAC], durationSeconds: 7 });
    const v = await stored('video/mp4', video);
    expect(v.read.raw.equals(video)).toBe(true);
    expect(v.descriptor).toMatchObject({
      kind: 'video',
      width: 320,
      height: 240,
      duration_seconds: 7,
    });
    expect(v.descriptor.renditions).toEqual([]);
    const audio = mp4({ brand: 'M4A ', tracks: [AAC], durationSeconds: 3 });
    const a = await stored('audio/mp4', audio);
    expect(a.read.raw.equals(audio)).toBe(true);
    expect(a.descriptor).toMatchObject({ kind: 'audio', duration_seconds: 3 });
    expect(a.descriptor.width).toBeUndefined();
  });

  it('stores a PDF unchanged as a private, download-only copy', async () => {
    const document = pdf('private source');
    const { descriptor, read } = await stored('application/pdf', document);
    expect(read.raw.equals(document)).toBe(true);
    expect(read.headers['content-disposition']).toBe(
      `attachment; filename="media-${descriptor.id}"`,
    );
    expect(descriptor.kind).toBe('document');
    const row = await f.harness.handle.db
      .selectFrom('media')
      .select(['visibility', 'state', 'unreferenced_since', 'published_at'])
      .where('id', '=', descriptor.id)
      .executeTakeFirstOrThrow();
    expect(row.visibility).toBe('private');
    expect(row.state).toBe('live');
    expect(row.unreferenced_since).not.toBeNull();
    // No other type is an attachment, and no other upload is private by its type.
    const image = await stored('image/png', await png());
    expect(image.read.headers['content-disposition']).toBeUndefined();
    const other = await f.harness.handle.db
      .selectFrom('media')
      .select('visibility')
      .where('id', '=', image.descriptor.id)
      .executeTakeFirstOrThrow();
    expect(other.visibility).toBe('standard');
  });

  it('answers 304 to a matching If-None-Match, and a full response to another tag', async () => {
    const { descriptor, read } = await stored('image/png', await png());
    const tag = String(read.headers.etag);
    for (const header of [tag, `W/${tag}`, `"other", ${tag}`, '*']) {
      const response = await f.read(descriptor.id, '', { 'if-none-match': header });
      expect(response.status, header).toBe(304);
      expect(response.raw).toHaveLength(0);
      expect(response.headers.etag).toBe(tag);
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['cache-control']).toBe('private, no-cache');
    }
    expect((await f.read(descriptor.id, '', { 'if-none-match': '"other"' })).status).toBe(200);
  });

  it('answers HEAD with the headers of the file, without a body, and refuses it unauthenticated', async () => {
    const { descriptor, read } = await stored('image/png', await png());
    const head = await f.harness.http('HEAD', `${API}/${descriptor.id}`, {
      headers: { cookie: f.owner.cookie },
    });
    expect(head.status).toBe(200);
    expect(head.raw).toHaveLength(0);
    expect(head.headers['content-length']).toBe(String(read.raw.length));
    expect(head.headers.etag).toBe(read.headers.etag);
    expect(head.headers['x-content-type-options']).toBe('nosniff');
    expect((await f.harness.http('HEAD', `${API}/${descriptor.id}`)).status).toBe(401);
  });

  it('keeps every upload its own copy: identical bytes get separate IDs and files', async () => {
    const bytes = pdf('same bytes');
    const [one, two] = await Promise.all([
      f.upload('application/pdf', bytes),
      f.upload('application/pdf', bytes),
    ]);
    const a = one.json<Descriptor>();
    const b = two.json<Descriptor>();
    expect(a.id).not.toBe(b.id);
    const rows = await f.harness.handle.db
      .selectFrom('media')
      .select(['id', 'content_hash'])
      .where('id', 'in', [a.id, b.id])
      .execute();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.content_hash).toBe(rows[1]?.content_hash);
    const files = (await listFiles(f.harness.mediaDir)).filter((name) =>
      name.includes(String(rows[0]?.content_hash)),
    );
    expect(files).toHaveLength(2);
    expect((await f.read(a.id)).status).toBe(200);
    expect((await f.read(b.id)).status).toBe(200);
  });

  it('writes metadata-only audit entries', async () => {
    const entries = await auditActions(f, 'media.uploaded');
    expect(entries.length).toBeGreaterThan(5);
    for (const entry of entries) {
      expect(entry.entity_type).toBe('media');
      expect(Object.keys(entry.metadata).sort()).toEqual(['byte_size', 'media_type']);
      expect(JSON.stringify(entry)).not.toMatch(/[0-9a-f]{64}/u);
    }
  });
});

// --------------------------------------------------------------------------------------------

describe('declared type versus actual bytes', () => {
  let f: Fixture;

  beforeAll(async () => {
    f = await fixture();
  });
  afterAll(async () => {
    await f.harness.close();
  });

  const refused = async (
    type: string | undefined,
    bytes: Uint8Array,
    status: number,
    code: string,
  ) => {
    const response = await f.upload(type, bytes);
    const problem = f.problem(response, status, code);
    await nothingLeft(f);
    return problem;
  };
  const invalidFormat = async (type: string, bytes: Uint8Array) => {
    const problem = await refused(type, bytes, 400, 'invalid_request');
    expect(problem.errors).toEqual([
      expect.objectContaining({ location: 'body', path: '', code: 'invalid_format' }),
    ]);
  };

  it('refuses bytes that are another allow-listed type than the declared one', async () => {
    await invalidFormat('image/jpeg', await png());
    await invalidFormat('image/png', await jpeg());
    await invalidFormat('image/webp', gif());
    await invalidFormat('image/gif', await webp());
    await invalidFormat('image/svg+xml', await png());
    await invalidFormat('video/mp4', pdf());
    await invalidFormat('application/pdf', mp4({ tracks: [H264] }));
    await invalidFormat('audio/mp4', Buffer.from(SVG_PLAIN));
  });

  it('refuses HTML and script declared as an image, an SVG or a document', async () => {
    const html = Buffer.from(
      `<!DOCTYPE html><html><body><script>alert("${MARKER}")</script></body></html>`,
    );
    for (const type of [
      'image/png',
      'image/jpeg',
      'image/svg+xml',
      'image/gif',
      'application/pdf',
      'video/mp4',
    ]) {
      await invalidFormat(type, html);
    }
    await invalidFormat(
      'image/svg+xml',
      Buffer.from('<html><svg xmlns="http://www.w3.org/2000/svg"/></html>'),
    );
    await invalidFormat('image/svg+xml', Buffer.from('<script>alert(1)</script>'));
  });

  it('refuses bytes that carry the signature but are corrupt or hostile', async () => {
    await invalidFormat('image/png', (await png()).subarray(0, 60));
    await invalidFormat('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));
    await invalidFormat('application/pdf', Buffer.from('%PDF-1.7 never ends'));
    await invalidFormat('video/mp4', mp4({ tracks: [{ ...H264, entry: 'hvc1' }] }));
    await invalidFormat(
      'image/svg+xml',
      Buffer.from(
        '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>',
      ),
    );
  });

  it('refuses a type that is not allow-listed, has a parameter or is missing with 415 and the list', async () => {
    for (const type of [
      'text/html',
      'application/octet-stream',
      'image/png; charset=binary',
      'application/json',
      'image/tiff',
      undefined,
    ]) {
      const problem = await refused(type, await png(), 415, 'unsupported_media_type');
      expect(problem.accepted_media_types).toEqual([
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif',
        'image/svg+xml',
        'video/mp4',
        'audio/mp4',
        'application/pdf',
      ]);
    }
  });

  it('accepts the declared type in any letter case and refuses an empty body with 400 required', async () => {
    const ok = await f.upload('IMAGE/PNG', await png());
    expect(ok.status, ok.text).toBe(201);
    const empty = await f.upload('image/png', new Uint8Array(0));
    const problem = f.problem(empty, 400, 'invalid_request');
    expect(problem.errors).toEqual([
      expect.objectContaining({ location: 'body', path: '', code: 'required' }),
    ]);
    // A chunked body that ends without a byte is just as empty.
    const chunked = f.harness.open(
      'POST',
      API,
      browserHeaders(f.owner, { 'content-type': 'image/png', 'transfer-encoding': 'chunked' }),
    );
    chunked.req.end();
    f.problem(await chunked.response, 400, 'invalid_request');
    expect(await mediaRows(f)).toHaveLength(1);
  });

  it('ignores any name, path or type a client supplies besides the declared type', async () => {
    const response = await f.upload('image/png', await png(), {
      'content-disposition': 'attachment; filename="../../../../etc/cron.d/evil"',
      'x-file-name': '../../evil.png',
      'x-forwarded-path': '/../../',
    });
    expect(response.status, response.text).toBe(201);
    const names = await listFiles(f.harness.mediaDir);
    expect(
      names.every((name) =>
        /^objects\/[0-9a-f]{2}\/[0-9a-f]{64}-[0-9a-f-]{36}(\.r\d+)?$/u.test(name),
      ),
    ).toBe(true);
    const query = await f.harness.http('POST', `${API}?path=../../x&name=evil`, {
      headers: browserHeaders(f.owner, { 'content-type': 'image/png' }),
      bytes: await png(),
    });
    expect(f.problem(query, 400, 'invalid_request').errors?.map((e) => e.code)).toEqual([
      'unknown_parameter',
      'unknown_parameter',
    ]);
  });

  it('records a refusal as a throttled, metadata-only audit entry', async () => {
    // A principal that has not been refused yet: the earlier tests used up the session's hour.
    const agent = await f.addAgent();
    const send = async (type: string) =>
      f.harness.http('POST', API, {
        headers: { ...bearer(agent.token), 'content-type': type },
        bytes: await png(),
      });
    const before = (await auditActions(f, 'media.upload.rejected')).length;
    for (let i = 0; i < 3; i += 1) f.problem(await send('image/jpeg'), 400, 'invalid_request');
    f.problem(await send('text/html'), 415, 'unsupported_media_type');
    f.problem(await send('text/html'), 415, 'unsupported_media_type');
    const entries = (await auditActions(f, 'media.upload.rejected')).slice(before);
    // At most one entry per principal and reason per hour; a later hour logs the reason again.
    expect(entries.map((e) => e.metadata)).toEqual([
      { reason: 'upload-content-mismatch', media_type: 'image/jpeg' },
      { reason: 'upload-type-not-allowed' },
    ]);
    f.harness.advance(3_600_001);
    f.problem(await send('text/html'), 415, 'unsupported_media_type');
    expect(
      (await auditActions(f, 'media.upload.rejected')).slice(before).map((e) => e.metadata),
    ).toHaveLength(3);
  });
});
