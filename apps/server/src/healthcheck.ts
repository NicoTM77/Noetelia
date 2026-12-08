/**
 * Container health check (docs/DEPLOYMENT.md §6): exits 0 only if the process is live and the
 * application is ready. Run as `node dist/healthcheck.js`; honours `PORT`.
 */
const port = process.env['PORT'] ?? '3000';
const base = `http://127.0.0.1:${port}`;

async function ok(path: string): Promise<boolean> {
  try {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(4_000) });
    return response.ok;
  } catch {
    return false;
  }
}

const healthy = (await ok('/health/live')) && (await ok('/health/ready'));
process.exit(healthy ? 0 : 1);
