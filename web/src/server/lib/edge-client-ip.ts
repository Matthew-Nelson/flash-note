import 'server-only';

import { createHash, timingSafeEqual } from 'node:crypto';

import { config } from '@/server/db/config';
import { sanitizeIpAddress } from './request-utils';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * The visitor's IP as reported by our own edge proxy, or null when the request
 * did not come through it.
 *
 * Behind the edge proxy, x-forwarded-for ends with the proxy's address, not the
 * visitor's, so the proxy reports the visitor in x-edge-client-ip. The app is
 * also reachable directly, where a caller can send any header, so that value
 * counts only alongside a secret the proxy and the app share.
 */
export function getEdgeClientIp(headers: Pick<Headers, 'get'>): string | null {
  const presented = headers.get('x-edge-secret');
  if (!presented) return null;

  // Hashing gives equal-length inputs, which timingSafeEqual requires.
  const presentedDigest = digest(presented);
  const trusted = config.EDGE_SECRETS.some((secret) => timingSafeEqual(digest(secret), presentedDigest));

  return trusted ? sanitizeIpAddress(headers.get('x-edge-client-ip')) : null;
}
