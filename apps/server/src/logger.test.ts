import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { buildApp } from './app.ts';
import { createLogger, REDACTED } from './logger.ts';

/** Collects the JSON log lines written by a logger. */
function capture(): {
  lines: () => Record<string, unknown>[];
  raw: () => string;
  stream: Writable;
} {
  let output = '';
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  return {
    stream,
    raw: () => output,
    lines: () =>
      output
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('structured logging', () => {
  it('writes one JSON object per line', () => {
    const sink = capture();
    const logger = createLogger('info', sink.stream);
    logger.info({ answer: 42 }, 'hello');
    const [line] = sink.lines();
    expect(line).toMatchObject({ msg: 'hello', answer: 42, level: 30 });
  });

  it('redacts credentials, tokens, cookies, connection strings and content excerpts', () => {
    const sink = capture();
    const logger = createLogger('info', sink.stream);
    const secrets = [
      'hunter2-password',
      'tok-123-secret',
      'Bearer abc.def.ghi',
      'session=cookie-value',
      'postgres://u:dbsecret@h/d',
      'A private paragraph of article content',
      'refresh-secret',
      'set-cookie-secret',
    ];
    logger.info(
      {
        password: secrets[0],
        nested: { token: secrets[1], deeper: { secret: secrets[1] } },
        req: { headers: { authorization: secrets[2], cookie: secrets[3] } },
        res: { headers: { 'set-cookie': secrets[7] } },
        connectionString: secrets[4],
        content: secrets[5],
        user: { refresh_token: secrets[6], name: 'visible-name' },
      },
      'sensitive',
    );
    const raw = sink.raw();
    for (const secret of secrets) expect(raw).not.toContain(secret);
    const [line] = sink.lines();
    expect(line).toMatchObject({
      password: REDACTED,
      connectionString: REDACTED,
      content: REDACTED,
    });
    expect(raw).toContain('visible-name');
  });

  it('logs requests with a request ID, without query string, headers or body', async () => {
    const sink = capture();
    const app = buildApp({
      logger: createLogger('debug', sink.stream),
      readiness: () =>
        Promise.resolve({ status: 'ready', checks: { database: 'ok', migrations: 'current' } }),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/unknown?token=query-secret',
      headers: { authorization: 'Bearer header-secret', cookie: 'sid=cookie-secret' },
      payload: { password: 'body-secret' },
    });
    await app.inject({ method: 'GET', url: '/health/live' });
    await app.close();

    const raw = sink.raw();
    for (const secret of ['query-secret', 'header-secret', 'cookie-secret', 'body-secret']) {
      expect(raw).not.toContain(secret);
    }
    const requestId = response.headers['x-request-id'];
    const completed = sink.lines().filter((line) => line['msg'] === 'request completed');
    expect(completed).toHaveLength(2);
    expect(completed[0]).toMatchObject({
      reqId: requestId,
      req: { method: 'POST', url: '/unknown' },
      res: { statusCode: 404 },
    });
    // Health probes are logged at debug (20), other requests at info (30).
    expect(completed.map((line) => line['level'])).toEqual([30, 20]);
  });
});
