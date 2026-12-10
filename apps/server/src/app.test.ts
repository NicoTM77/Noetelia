import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import type { ReadinessProbe, ReadinessReport } from './health.ts';

const READY: ReadinessReport = {
  status: 'ready',
  checks: { database: 'ok', migrations: 'current' },
};

const readyProbe: ReadinessProbe = () => Promise.resolve(READY);

describe('liveness endpoint', () => {
  it('answers GET /health/live with status ok (in-process)', async () => {
    const app = buildApp({ readiness: readyProbe });
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('answers over a real listening socket', async () => {
    const app = buildApp({ readiness: readyProbe });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${String(port)}/health/live`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
    await app.close();
  });

  it('does not depend on the readiness probe (D-048)', async () => {
    const app = buildApp({ readiness: () => Promise.reject(new Error('database down')) });
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('returns 404 for unknown routes', async () => {
    const app = buildApp({ readiness: readyProbe });
    const response = await app.inject({ method: 'GET', url: '/nope' });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});

describe('readiness endpoint', () => {
  it('answers 200 with the report when ready', async () => {
    const app = buildApp({ readiness: readyProbe });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(READY);
    await app.close();
  });

  it('answers 503 with the report when not ready', async () => {
    const notReady: ReadinessReport = {
      status: 'unavailable',
      checks: { database: 'ok', migrations: 'pending' },
    };
    const app = buildApp({ readiness: () => Promise.resolve(notReady) });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual(notReady);
    await app.close();
  });
});

describe('request IDs', () => {
  it('returns a fresh server-generated x-request-id on every response', async () => {
    const app = buildApp({ readiness: readyProbe });
    const first = await app.inject({ method: 'GET', url: '/health/live' });
    const second = await app.inject({ method: 'GET', url: '/health/live' });
    const ids = [first.headers['x-request-id'], second.headers['x-request-id']];
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    }
    expect(ids[0]).not.toBe(ids[1]);
    await app.close();
  });

  it('ignores a client-supplied request ID', async () => {
    const app = buildApp({ readiness: readyProbe });
    const response = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'attacker-chosen\nforged-log-line' },
    });
    expect(response.headers['x-request-id']).not.toContain('attacker');
    await app.close();
  });
});
