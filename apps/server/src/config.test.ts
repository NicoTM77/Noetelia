import { describe, expect, it } from 'vitest';

import { describeConnection, loadConfig, readSecret } from './config.ts';

const DB_ENV = { DATABASE_HOST: 'db', DATABASE_PASSWORD: 'pw-from-env' };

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
    });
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
    const config = loadConfig({ DATABASE_URL: 'postgres://u:p@h:5432/d' });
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
      { DATABASE_HOST: 'db', DATABASE_PASSWORD_FILE: '/run/secrets/pw' },
      readFile,
    );
    expect(fromPassword.database.connection).toMatchObject({ password: 'file-secret' });
    const fromUrl = loadConfig({ DATABASE_URL_FILE: '/run/secrets/url' }, readFile);
    expect(fromUrl.database.connection).toEqual({ connectionString: 'postgres://u:fromfile@h/d' });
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
