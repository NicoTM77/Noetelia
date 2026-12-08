export interface ServerConfig {
  host: string;
  port: number;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3000;

/** Reads the listener settings from the environment; invalid values fail fast. */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const rawPort = env['PORT'];
  const port = rawPort === undefined || rawPort === '' ? DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${rawPort ?? ''}`);
  }
  const host = env['HOST'];
  return { host: host === undefined || host === '' ? DEFAULT_HOST : host, port };
}
