import 'server-only';

import { isIP, isIPv6 } from 'node:net';

/**
 * Validates an IP address string for safe insertion into PostgreSQL INET columns.
 * Returns the IP if valid (IPv4 or IPv6), or null if malformed.
 * Prevents DB errors from invalid INET values inside transactions.
 */
export function sanitizeIpAddress(ip: string | undefined | null): string | null {
  if (!ip) return null;
  return isIP(ip) ? ip : null;
}

/**
 * The /64 network of an IPv6 address; anything else is returned unchanged.
 *
 * For rate limits only. One IPv6 customer usually holds at least a /64, so a
 * limit on the full address can be avoided by moving to another one in it.
 */
export function ipNetwork(ip: string): string {
  if (!isIPv6(ip)) return ip;

  // URL gives one canonical spelling, but rejects the zone ID (fe80::1%en0) that isIPv6 accepts
  const canonical = new URL(`http://[${ip.split('%')[0]}]`).hostname.slice(1, -1);

  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
  if (mapped) {
    return mapped.slice(1).flatMap((group) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255]).join('.');
  }

  const [head, tail] = canonical.split('::').map((part) => part.split(':').filter(Boolean));
  const zeros = tail ? Array<string>(8 - head.length - tail.length).fill('0') : [];
  return `${[...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(':')}::/64`;
}
