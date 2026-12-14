import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  defaultAuthConfig,
  describeConnection,
  loadAuthConfig,
  loadCliConfig,
  loadConfig,
  loadMediaConfig,
  loadWebConfig,
  parsePublicOrigin,
  parseTrustedProxies,
  readSecret,
} from './config.ts';
import { defaultMediaPolicy } from './media/policy.ts';

const ORIGIN = 'https://noetelia.example';
const DB_ENV = { DATABASE_HOST: 'db', DATABASE_PASSWORD: 'pw-from-env', PUBLIC_ORIGIN: ORIGIN };

describe('loadConfig', () => {
  it('uses loopback and info defaults and discrete database defaults', () => {
    expect(loadConfig(DB_ENV)).toEqual({
      host: '127.0.0.1',
      port: 3000,
      logLevel: 'info',
      database: {
        connection: {
          host: 'db',
          port: 5432,
          database: 'noetelia',
          user: 'noetelia',
          password: 'pw-from-env',
        },
        poolMax: 10,
        startupTimeoutMs: 60_000,
      },
      auth: defaultAuthConfig(ORIGIN),
      media: { dir: '/data/media', policy: defaultMediaPolicy() },
      web: { dir: fileURLToPath(new URL('../web/', import.meta.url)), required: false },
    });
  });

  it('reads the media volume and the per-type upload limits', () => {
    const config = loadMediaConfig({
      MEDIA_DIR: '/srv/media',
      MEDIA_UPLOAD_LIMITS: 'image/png=1000, application/pdf=2147483648',
    });
    expect(config.dir).toBe('/srv/media');
    const limits = Object.fromEntries(config.policy.types.map((t) => [t.type, t.maxUploadBytes]));
    expect(limits['image/png']).toBe(1000);
    expect(limits['application/pdf']).toBe(2_147_483_648);
    expect(limits['image/jpeg']).toBe(26_214_400);
  });

  it('reads the minimum age of collection, default seven days', () => {
    expect(loadMediaConfig({}).policy.collection).toEqual({
      graceSeconds: 604_800,
      graceMinSeconds: 86_400,
    });
    expect(loadMediaConfig({ MEDIA_GC_GRACE_SECONDS: '172800' }).policy.collection).toEqual({
      graceSeconds: 172_800,
      graceMinSeconds: 86_400,
    });
    expect(
      loadMediaConfig({ MEDIA_GC_GRACE_SECONDS: '86400' }).policy.collection.graceSeconds,
    ).toBe(86_400);
    expect(loadMediaConfig({ MEDIA_GC_GRACE_SECONDS: '' }).policy.collection.graceSeconds).toBe(
      604_800,
    );
  });

  it.each([
    [{ MEDIA_GC_GRACE_SECONDS: '86399' }],
    [{ MEDIA_GC_GRACE_SECONDS: '0' }],
    [{ MEDIA_GC_GRACE_SECONDS: '-86400' }],
    [{ MEDIA_GC_GRACE_SECONDS: '7 days' }],
    [{ MEDIA_GC_GRACE_SECONDS: '1.5e5' }],
    [{ MEDIA_GC_GRACE_SECONDS: '315360001' }],
    [{ MEDIA_DIR: 'relative/path' }],
    [{ MEDIA_UPLOAD_LIMITS: 'image/png=0' }],
    [{ MEDIA_UPLOAD_LIMITS: 'image/png=2147483649' }],
    [{ MEDIA_UPLOAD_LIMITS: 'image/tiff=100' }],
    [{ MEDIA_UPLOAD_LIMITS: 'image/png=10=20' }],
    [{ MEDIA_UPLOAD_LIMITS: 'image/png=abc' }],
  ])('refuses an invalid media setting %j', (env) => {
    expect(() => loadMediaConfig(env)).toThrow(/Invalid MEDIA_/u);
  });

  it('reads HOST, PORT, LOG_LEVEL and the database settings', () => {
    const config = loadConfig({
      ...DB_ENV,
      HOST: '0.0.0.0',
      PORT: '8080',
      LOG_LEVEL: 'debug',
      DATABASE_PORT: '5433',
      DATABASE_NAME: 'n',
      DATABASE_USER: 'u',
      DATABASE_POOL_MAX: '4',
      DATABASE_STARTUP_TIMEOUT_MS: '5000',
    });
    expect(config).toMatchObject({ host: '0.0.0.0', port: 8080, logLevel: 'debug' });
    expect(config.database).toEqual({
      connection: { host: 'db', port: 5433, database: 'n', user: 'u', password: 'pw-from-env' },
      poolMax: 4,
      startupTimeoutMs: 5000,
    });
  });

  it('rejects invalid listener and tuning values', () => {
    expect(() => loadConfig({ ...DB_ENV, PORT: 'abc' })).toThrow('Invalid PORT');
    expect(() => loadConfig({ ...DB_ENV, PORT: '70000' })).toThrow('Invalid PORT');
    expect(() => loadConfig({ ...DB_ENV, LOG_LEVEL: 'loud' })).toThrow('Invalid LOG_LEVEL');
    expect(() => loadConfig({ ...DB_ENV, DATABASE_POOL_MAX: '1' })).toThrow(
      'Invalid DATABASE_POOL_MAX',
    );
    expect(() => loadConfig({ ...DB_ENV, DATABASE_PORT: '0' })).toThrow('Invalid DATABASE_PORT');
  });

  it('fails fast when the database is not configured', () => {
    expect(() => loadConfig({})).toThrow('Database not configured');
    expect(() => loadConfig({ DATABASE_HOST: 'db' })).toThrow('Database not configured');
    expect(() => loadConfig({ DATABASE_PASSWORD: 'x' })).toThrow('Database not configured');
  });

  it('accepts DATABASE_URL and rejects mixing it with discrete settings', () => {
    const config = loadConfig({ PUBLIC_ORIGIN: ORIGIN, DATABASE_URL: 'postgres://u:p@h:5432/d' });
    expect(config.database.connection).toEqual({ connectionString: 'postgres://u:p@h:5432/d' });
    expect(() => loadConfig({ DATABASE_URL: 'postgres://u:p@h/d', DATABASE_HOST: 'h' })).toThrow(
      'not both',
    );
  });

  it('reads the database password and URL from secret files', () => {
    const files: Record<string, string> = {
      '/run/secrets/pw': 'file-secret\n',
      '/run/secrets/url': 'postgres://u:fromfile@h/d\r\n',
    };
    const readFile = (path: string): string => {
      const content = files[path];
      if (content === undefined) throw new Error('ENOENT');
      return content;
    };
    const fromPassword = loadConfig(
      { DATABASE_HOST: 'db', DATABASE_PASSWORD_FILE: '/run/secrets/pw', PUBLIC_ORIGIN: ORIGIN },
      readFile,
    );
    expect(fromPassword.database.connection).toMatchObject({ password: 'file-secret' });
    const fromUrl = loadConfig(
      { DATABASE_URL_FILE: '/run/secrets/url', PUBLIC_ORIGIN: ORIGIN },
      readFile,
    );
    expect(fromUrl.database.connection).toEqual({ connectionString: 'postgres://u:fromfile@h/d' });
  });
});

describe('PUBLIC_ORIGIN', () => {
  it('is required: the origin is never guessed from request headers', () => {
    expect(() => loadConfig({ DATABASE_HOST: 'db', DATABASE_PASSWORD: 'x' })).toThrow(
      'PUBLIC_ORIGIN is required',
    );
  });

  it('accepts https origins and normalizes them', () => {
    expect(parsePublicOrigin('https://noetelia.example')).toBe('https://noetelia.example');
    expect(parsePublicOrigin('https://Noetelia.example:8443/')).toBe(
      'https://noetelia.example:8443',
    );
  });

  it('accepts http only for loopback hosts', () => {
    expect(parsePublicOrigin('http://localhost:3000')).toBe('http://localhost:3000');
    expect(parsePublicOrigin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(() => parsePublicOrigin('http://noetelia.example')).toThrow('https is required');
  });

  it.each([
    'noetelia.example',
    'https://noetelia.example/app',
    'https://noetelia.example/?x=1',
    'https://noetelia.example/#f',
    'https://user@noetelia.example',
    'ftp://noetelia.example',
  ])('rejects %s', (value) => {
    expect(() => parsePublicOrigin(value)).toThrow('PUBLIC_ORIGIN');
  });
});

describe('TRUSTED_PROXIES', () => {
  it('defaults to none, so forwarded headers are ignored', () => {
    expect(parseTrustedProxies(undefined)).toEqual([]);
    expect(parseTrustedProxies('')).toEqual([]);
  });

  it('accepts IP addresses and CIDR ranges of both families', () => {
    expect(parseTrustedProxies('10.0.0.1, 172.16.0.0/12 ,::1,fd00::/8')).toEqual([
      '10.0.0.1',
      '172.16.0.0/12',
      '::1',
      'fd00::/8',
    ]);
  });

  it.each(['proxy.internal', '10.0.0.1/33', '10.0.0.1/x', '10.0.0.1/8/8', '10.0.0.1,'])(
    'rejects %s',
    (value) => {
      expect(() => parseTrustedProxies(value)).toThrow('Invalid TRUSTED_PROXIES entry');
    },
  );
});

describe('authentication settings (SEC-P1)', () => {
  it('defaults to the approved values', () => {
    expect(loadAuthConfig({ PUBLIC_ORIGIN: ORIGIN })).toEqual({
      publicOrigin: ORIGIN,
      trustedProxies: [],
      sessionIdleTimeoutSeconds: 24 * 3600,
      sessionAbsoluteTimeoutSeconds: 30 * 24 * 3600,
      throttle: {
        accountFreeFailures: 3,
        sourceFreeFailures: 10,
        maxDelaySeconds: 900,
        windowSeconds: 3600,
      },
    });
  });

  it('allows overriding the values within bounds', () => {
    const config = loadAuthConfig({
      PUBLIC_ORIGIN: ORIGIN,
      TRUSTED_PROXIES: '10.0.0.0/8',
      SESSION_IDLE_TIMEOUT_SECONDS: '600',
      SESSION_ABSOLUTE_TIMEOUT_SECONDS: '7200',
      LOGIN_ACCOUNT_FREE_FAILURES: '5',
      LOGIN_SOURCE_FREE_FAILURES: '20',
      LOGIN_MAX_DELAY_SECONDS: '300',
      LOGIN_FAILURE_WINDOW_SECONDS: '600',
    });
    expect(config.trustedProxies).toEqual(['10.0.0.0/8']);
    expect(config.sessionIdleTimeoutSeconds).toBe(600);
    expect(config.sessionAbsoluteTimeoutSeconds).toBe(7200);
    expect(config.throttle).toEqual({
      accountFreeFailures: 5,
      sourceFreeFailures: 20,
      maxDelaySeconds: 300,
      windowSeconds: 600,
    });
  });

  it('rejects inconsistent or out-of-range values', () => {
    const env = { PUBLIC_ORIGIN: ORIGIN };
    expect(() =>
      loadAuthConfig({
        ...env,
        SESSION_IDLE_TIMEOUT_SECONDS: '7200',
        SESSION_ABSOLUTE_TIMEOUT_SECONDS: '3600',
      }),
    ).toThrow('must not exceed');
    expect(() => loadAuthConfig({ ...env, SESSION_IDLE_TIMEOUT_SECONDS: '5' })).toThrow(
      'Invalid SESSION_IDLE_TIMEOUT_SECONDS',
    );
    expect(() => loadAuthConfig({ ...env, LOGIN_ACCOUNT_FREE_FAILURES: '0' })).toThrow(
      'Invalid LOGIN_ACCOUNT_FREE_FAILURES',
    );
    expect(() =>
      loadAuthConfig({
        ...env,
        LOGIN_MAX_DELAY_SECONDS: '900',
        LOGIN_FAILURE_WINDOW_SECONDS: '600',
      }),
    ).toThrow('must not be shorter');
  });
});

describe('loadCliConfig', () => {
  it('needs only the database and the public origin', () => {
    expect(loadCliConfig(DB_ENV).publicOrigin).toBe(ORIGIN);
    expect(() => loadCliConfig({ DATABASE_HOST: 'db', DATABASE_PASSWORD: 'x' })).toThrow(
      'PUBLIC_ORIGIN',
    );
  });
});

describe('readSecret', () => {
  it('rejects NAME together with NAME_FILE', () => {
    expect(() => readSecret({ X: 'a', X_FILE: '/f' }, 'X', () => 'b')).toThrow(
      'Set only one of X and X_FILE',
    );
  });

  it('does not leak the secret value in error messages', () => {
    const secret = 'super-secret-value';
    expect(() =>
      readSecret({ X_FILE: '/missing' }, 'X', () => {
        throw new Error(`failed near ${secret}`);
      }),
    ).toThrow('Cannot read X_FILE (/missing)');
    try {
      readSecret({ X_FILE: '/missing' }, 'X', () => {
        throw new Error(`failed near ${secret}`);
      });
    } catch (error) {
      expect((error as Error).message).not.toContain(secret);
    }
  });

  it('rejects an empty secret file', () => {
    expect(() => readSecret({ X_FILE: '/empty' }, 'X', () => '\n')).toThrow('is empty');
  });

  it('returns undefined when unset', () => {
    expect(readSecret({}, 'X', () => 'unused')).toBeUndefined();
  });
});

describe('describeConnection', () => {
  it('never includes the password', () => {
    expect(
      describeConnection({
        host: 'db',
        port: 5432,
        database: 'noetelia',
        user: 'noetelia',
        password: 'topsecret',
      }),
    ).toBe('db:5432/noetelia');
    const described = describeConnection({ connectionString: 'postgres://u:topsecret@h:6543/d' });
    expect(described).toBe('h:6543/d');
    expect(described).not.toContain('topsecret');
  });
});

describe('loadWebConfig', () => {
  it('defaults to the optional web/ directory next to the compiled output', () => {
    expect(loadWebConfig({})).toEqual({
      dir: fileURLToPath(new URL('../web/', import.meta.url)),
      required: false,
    });
  });

  it('requires an explicit WEB_DIR to exist and to be absolute', () => {
    expect(loadWebConfig({ WEB_DIR: '/srv/web' })).toEqual({ dir: '/srv/web', required: true });
    expect(() => loadWebConfig({ WEB_DIR: 'relative/web' })).toThrow('Invalid WEB_DIR');
  });
});
