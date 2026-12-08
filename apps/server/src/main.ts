import { loadConfig, type ServerConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { startServer } from './server.ts';

let config: ServerConfig;
try {
  config = loadConfig();
} catch (error) {
  // Configuration errors never include secret values (see config.ts).
  createLogger('info').fatal({ err: error }, 'invalid configuration');
  process.exit(1);
}

const logger = createLogger(config.logLevel);

try {
  const server = await startServer(config, logger);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      logger.info({ signal }, 'shutting down');
      server.close().then(
        () => process.exit(0),
        (error: unknown) => {
          logger.error({ err: error }, 'shutdown failed');
          process.exit(1);
        },
      );
    });
  }
} catch (error) {
  // Includes failed migrations: the application never serves with an unmigrated schema.
  logger.fatal({ err: error }, 'startup failed');
  process.exit(1);
}
