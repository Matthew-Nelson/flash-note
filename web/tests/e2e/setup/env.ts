/**
 * Shared e2e environment values, read by the Playwright config, the database
 * reset script, and the test-side database helpers so they always agree.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Postgres.app accepts the local OS user without a password; CI overrides this.
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgres://localhost:5432/flashnote_e2e';

// Not 3000, so the suite never reuses a developer's `pnpm dev` server
// (which points at the dev database).
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);

// Run against the app `pnpm build` left in .next, instead of `next dev` (e2e) or
// a new build (smoke). It does not check that the build is up to date.
export const E2E_BUILT = process.env.E2E_BUILT === '1';

export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;

const { key } = JSON.parse(
  readFileSync(path.join(__dirname, '../../../../extension/src/manifest.json'), 'utf8'),
) as { key: string };
/** How Chrome derives an extension's ID from its key: the hash's first 32 hex digits, written a to p. */
export const EXTENSION_ID = createHash('sha256')
  .update(Buffer.from(key, 'base64'))
  .digest('hex')
  .slice(0, 32)
  .replace(/./g, (digit) => 'abcdefghijklmnop'.charAt(parseInt(digit, 16)));
