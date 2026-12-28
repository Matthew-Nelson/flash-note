import 'server-only';

import pg from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';

import { config } from './config';
import { stripDatabaseValues } from '@/server/lib/error-redaction';
import { logger } from '@/server/lib/logger';

const { Pool } = pg;

const globalForDb = globalThis as unknown as { _flashnoteDb?: pg.Pool };

/**
 * Singleton PostgreSQL connection pool.
 *
 * Cloud Run runs the app as a long-lived container — pg.Pool works normally.
 * No serverless driver or connection pooler needed.
 *
 * In dev mode, Next.js HMR re-evaluates modules on code changes. The globalThis
 * cache prevents creating a new pool on each reload, avoiding connection exhaustion.
 */
const isNewPool = !globalForDb._flashnoteDb;

/**
 * Build pg.Pool options with TLS enforcement in production.
 *
 * PHI-10 code-side prerequisite (per Phase 4 CONTEXT D-10): in production the
 * connection to Postgres MUST be encrypted. Two acceptable paths:
 *   (a) Cloud SQL Auth Proxy sidecar — provides a local-socket tunnel that is
 *       already encrypted by Google's managed proxy. No app-level SSL needed;
 *       DATABASE_URL points at 127.0.0.1 / unix socket.
 *   (b) Direct TCP connection to Cloud SQL (or any external Postgres) — MUST
 *       include `?sslmode=require` (or verify-full) OR the pg.Pool config must
 *       set `ssl: { rejectUnauthorized: true }`.
 *
 * This helper enforces TLS in production unless the connection string already
 * signals a local/socket-tunnel path (Cloud SQL proxy or localhost). Dev and
 * test connections keep TLS optional — local Postgres typically doesn't run
 * with TLS.
 */
export function buildPoolConfig(): pg.PoolConfig {
  const url = config.DATABASE_URL;
  const base: pg.PoolConfig = {
    connectionString: url,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
    statement_timeout: 30000,
  };

  if (process.env.NODE_ENV !== 'production') {
    return base;
  }

  // Production TLS enforcement. Skip when connecting via the Cloud SQL Auth
  // Proxy sidecar (localhost / unix socket) — that path is already encrypted
  // by the managed proxy. Otherwise require TLS at the driver level.
  //
  // Decide from the host and sslmode pg will actually use (same parser pg
  // uses, honoring a `?host=` override and last-wins repeated params).
  // Substring checks on the raw URL fail open, e.g. `@localhost.evil.example`
  // or `?application_name=x?sslmode=require`.
  const parsed = parseConnectionString(url);
  const host = parsed.host ?? '';
  // Neon's transaction pool ignores the startup timeout. The pilot checks
  // the server-side role setting through its database health check.
  if (config.PILOT_MODE && /^[^.]+-pooler\..+\.neon\.tech$/.test(host)) {
    delete base.statement_timeout;
    // Neon suspends an idle database. A live login after a quiet spell hit the
    // 2s limit while the compute took 1.6s to start.
    base.connectionTimeoutMillis = 10000;
  }
  const isProxyTunnel =
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host.startsWith('/cloudsql/');
  // sslmode is untyped in pg-connection-string's ConnectionOptions (index
  // signature `unknown`), so narrow before comparing.
  const sslMode = typeof parsed.sslmode === 'string' ? parsed.sslmode : '';
  const hasSslMode = ['require', 'verify-ca', 'verify-full'].includes(sslMode);

  if (!isProxyTunnel && !hasSslMode) {
    base.ssl = { rejectUnauthorized: true };
  }

  return base;
}

/**
 * Make a client's query errors carry no row or parameter values, whoever ends up
 * logging them. pool.query() passes a callback; our own calls await a promise.
 */
function stripQueryErrors(client: pg.PoolClient): void {
  const query = client.query.bind(client) as (...args: unknown[]) => unknown;

  client.query = ((...args: unknown[]) => {
    const callback = args.at(-1);
    if (typeof callback === 'function') {
      args[args.length - 1] = (err: unknown, result: unknown) => {
        stripDatabaseValues(err);
        (callback as (err: unknown, result: unknown) => void)(err, result);
      };
    }
    const pending = query(...args);
    if (!(pending instanceof Promise)) return pending;
    return pending.catch((err: unknown) => {
      stripDatabaseValues(err);
      throw err;
    });
  }) as pg.PoolClient['query'];
}

/**
 * pg-pool listens for errors only while a connection is idle, and an 'error'
 * event with no listener is an uncaught exception. This one stays for the life
 * of the connection. pg can report one dropped connection twice, so only the
 * first is logged.
 */
function logConnectionError(client: pg.PoolClient): void {
  let logged = false;
  client.on('error', (err) => {
    if (logged) return;
    logged = true;
    logger.error({ err, source: 'database', errorType: 'pool_error' }, 'PostgreSQL connection error');
  });
}

export const db =
  globalForDb._flashnoteDb ?? new Pool(buildPoolConfig());

// Only attach on first creation to avoid duplicate listeners on HMR reloads.
if (isNewPool) {
  logger.info({ source: 'database', poolSize: 20 }, 'PostgreSQL connection pool created');

  // Emitted once per new connection, before the pool hands it out.
  db.on('connect', stripQueryErrors);
  db.on('connect', logConnectionError);

  // The pool repeats an idle connection's error, already logged above, and
  // would throw it if nothing listened.
  db.on('error', () => {});
}

if (process.env.NODE_ENV !== 'production') {
  globalForDb._flashnoteDb = db;
}

/**
 * Graceful shutdown: drain the pool when Cloud Run sends SIGTERM.
 *
 * Requires NEXT_MANUAL_SIG_HANDLE=true to prevent Next.js from handling
 * the signal before this code runs. Only registered on first pool creation
 * to avoid duplicate listeners on HMR reloads.
 *
 * Timeout ensures shutdown completes within Cloud Run's 10-second grace
 * period even if checked-out clients never return.
 */
const SHUTDOWN_TIMEOUT_MS = 5000;

if (isNewPool) {
  let isShuttingDown = false;

  const shutdownHandler = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;

    logger.warn({ source: 'database', signal }, 'Received signal: draining database pool');

    const forceExit = setTimeout(() => {
      logger.error({ source: 'database', errorType: 'drain_timeout' }, 'Pool drain timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);

    // Prevent the timeout from keeping the event loop alive if pool.end()
    // resolves before it fires.
    forceExit.unref();

    db.end()
      .then(() => {
        logger.warn({ source: 'database' }, 'Database pool drained successfully');
        process.exit(0);
      })
      .catch((err) => {
        logger.error({ err, source: 'database', errorType: 'drain_error' }, 'Error draining database pool');
        process.exit(1);
      });
  };

  process.on('SIGTERM', () => shutdownHandler('SIGTERM'));
  process.on('SIGINT', () => shutdownHandler('SIGINT'));
}

/**
 * Get a dedicated PoolClient for multi-step transactions.
 * Caller is responsible for BEGIN/COMMIT/ROLLBACK and client.release().
 */
export async function getPoolClient(): Promise<pg.PoolClient> {
  return db.connect();
}
