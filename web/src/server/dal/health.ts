import 'server-only';

import { db } from '@/server/db';
import { config } from '@/server/db/config';
import { logger } from '@/server/lib/logger';

const HEALTH_CHECK_TIMEOUT_MS = 3000;

/**
 * Verify database connectivity with a timeout.
 * Pilot health also requires a server-side statement timeout.
 * Returns false on any error (connection failure, timeout, etc.).
 */
export async function checkDbHealth(): Promise<boolean> {
  try {
    const query = config.PILOT_MODE
      ? "SELECT setting::integer = 30000 AS timeout_ok FROM pg_settings WHERE name = 'statement_timeout'"
      : 'SELECT 1';
    const result = await Promise.race([
      db.query<{ timeout_ok?: boolean }>(query),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('DB health check timed out')), HEALTH_CHECK_TIMEOUT_MS),
      ),
    ]);
    if (config.PILOT_MODE && result.rows[0]?.timeout_ok !== true) {
      throw new Error('Pilot database statement timeout must be 30 seconds');
    }
    return true;
  } catch (error) {
    logger.error({ err: error instanceof Error ? error : new Error(String(error)), source: 'dal_health', errorType: 'health_check_failed' }, 'DB health check failed');
    return false;
  }
}
