import { checkDbHealth } from '@/server/dal/health';

/** Anyone can call this, so calls within this time of the last check share its answer. */
const REUSE_MS = 10_000;
let lastCheck: { startedAt: number; healthy: Promise<boolean> } | null = null;

/**
 * Health check endpoint used by Cloud Run liveness and startup probes.
 *
 * Always returns 200 so liveness probes don't restart containers during
 * transient DB outages. DB connectivity status is reported in the response
 * body for observability.
 */
export async function GET() {
  if (!lastCheck || Date.now() - lastCheck.startedAt >= REUSE_MS) {
    lastCheck = { startedAt: Date.now(), healthy: checkDbHealth() };
  }
  const dbHealthy = await lastCheck.healthy;

  return Response.json({
    status: dbHealthy ? 'ok' : 'degraded',
    db: dbHealthy ? 'connected' : 'unreachable',
  });
}
