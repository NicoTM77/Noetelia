import Fastify, { type FastifyInstance } from 'fastify';

export interface AppOptions {
  /** Enable Fastify's structured JSON logger (Pino). Disabled in tests. */
  logger?: boolean;
}

/**
 * Builds the Fastify instance (composition root, docs/ARCHITECTURE.md §4).
 * Only the process-liveness endpoint exists so far (docs/DEPLOYMENT.md, D-048);
 * readiness, which needs the database, is a later card.
 */
export function buildApp(options: AppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });

  // Liveness reports process health only and must not depend on any other service.
  app.get('/health/live', () => ({ status: 'ok' }));

  return app;
}
