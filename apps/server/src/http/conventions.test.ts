import { describe, expect, it } from 'vitest';

import { buildApp, type App } from '../app.ts';
import { UNAUTHENTICATED_BODY_LIMIT_BYTES } from './conventions.ts';
import { ApiError } from './problem.ts';
import { parseBody } from './validate.ts';

const readiness = () =>
  Promise.resolve({
    status: 'ready' as const,
    checks: { database: 'ok' as const, migrations: 'current' as const },
  });

function appWithRoutes(): App {
  const app = buildApp({ readiness });
  app.post('/t/echo', { bodyLimit: UNAUTHENTICATED_BODY_LIMIT_BYTES }, (request, reply) => {
    const body = parseBody(request.body, { name: { type: 'string', required: true } });
    return reply.send({ name: body.name });
  });
  app.get('/t/boom', () => {
    throw new Error('database password is hunter2');
  });
  app.get('/t/forbidden', () => {
    throw new ApiError('csrf_failed');
  });
  return app;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

describe('REST wire conventions (API_SPECIFICATION §2, §8)', () => {
  it('answers unknown routes as problem+json route_not_found with the request id', async () => {
    const app = appWithRoutes();
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.json<{ code: string; request_id: string; category: string }>();
    expect(body).toMatchObject({ code: 'route_not_found', category: 'not_found' });
    expect(body.request_id).toBe(response.headers['x-request-id']);
    await app.close();
  });

  it('answers a wrong method with 405 and an Allow header', async () => {
    const app = appWithRoutes();
    const response = await app.inject({ method: 'DELETE', url: '/t/echo' });
    expect(response.statusCode).toBe(405);
    expect(response.headers.allow).toBe('POST');
    expect(response.json()).toMatchObject({ code: 'method_not_allowed' });
    await app.close();
  });

  it('sets X-Content-Type-Options: nosniff on every response', async () => {
    const app = appWithRoutes();
    for (const url of ['/health/live', '/nope', '/t/forbidden']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.headers['x-content-type-options'], url).toBe('nosniff');
    }
    await app.close();
  });

  it('maps thrown ApiErrors to their problem document', async () => {
    const app = appWithRoutes();
    const response = await app.inject({ method: 'GET', url: '/t/forbidden' });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'csrf_failed', category: 'forbidden' });
    await app.close();
  });

  it('hides internal error detail', async () => {
    const app = appWithRoutes();
    const response = await app.inject({ method: 'GET', url: '/t/boom' });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'internal_error', retryable: false });
    expect(response.body).not.toContain('hunter2');
    await app.close();
  });

  it('accepts application/json with charset utf-8 and rejects other media types with 415', async () => {
    const app = appWithRoutes();
    const ok = await app.inject({
      method: 'POST',
      url: '/t/echo',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      payload: '{"name":"ä"}',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ name: 'ä' });

    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/xml']) {
      const response = await app.inject({
        method: 'POST',
        url: '/t/echo',
        headers: { 'content-type': type },
        payload: 'name=x',
      });
      expect(response.statusCode, type).toBe(415);
      expect(response.json()).toMatchObject({ code: 'unsupported_media_type' });
    }
    const latin = await app.inject({
      method: 'POST',
      url: '/t/echo',
      headers: { 'content-type': 'application/json; charset=iso-8859-1' },
      payload: '{"name":"x"}',
    });
    expect(latin.statusCode).toBe(415);
    await app.close();
  });

  it('reports malformed JSON, non-UTF-8 bodies, BOMs and deep nesting as validation errors', async () => {
    const app = appWithRoutes();
    const post = (payload: string | Buffer) =>
      app.inject({ method: 'POST', url: '/t/echo', headers: JSON_HEADERS, payload });

    const malformed = await post('{"name":');
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({
      code: 'invalid_request',
      errors: [{ location: 'body', path: '', code: 'malformed_json' }],
    });

    const invalidUtf8 = await post(Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]));
    expect(invalidUtf8.json()).toMatchObject({ errors: [{ code: 'malformed_json' }] });

    const bom = await post(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"name":"x"}')]),
    );
    expect(bom.statusCode).toBe(400);

    const deep = await post(`${'['.repeat(40)}${']'.repeat(40)}`);
    expect(deep.json()).toMatchObject({ errors: [{ code: 'nesting_too_deep' }] });
    await app.close();
  });

  it('answers strict-validation failures at once with 400', async () => {
    const app = appWithRoutes();
    const response = await app.inject({
      method: 'POST',
      url: '/t/echo',
      headers: JSON_HEADERS,
      payload: '{"extra":1}',
    });
    expect(response.statusCode).toBe(400);
    expect(
      response
        .json<{ errors: { path: string; code: string }[] }>()
        .errors.map((e) => `${e.path}:${e.code}`),
    ).toEqual(['/extra:unknown_field', '/name:required']);
    await app.close();
  });

  it('refuses bodies above the unauthenticated limit with 413 before parsing', async () => {
    const app = appWithRoutes();
    const response = await app.inject({
      method: 'POST',
      url: '/t/echo',
      headers: JSON_HEADERS,
      payload: JSON.stringify({ name: 'x'.repeat(UNAUTHENTICATED_BODY_LIMIT_BYTES) }),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ code: 'payload_too_large' });
    await app.close();
  });
});
