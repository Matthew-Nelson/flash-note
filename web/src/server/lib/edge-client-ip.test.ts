import { beforeEach, describe, expect, it, vi } from 'vitest';

const CURRENT = 'current-edge-secret-0123456789abcdef';
const NEXT = 'next-edge-secret-0123456789abcdefghi';

const mockConfig = vi.hoisted(() => ({ EDGE_SECRETS: [] as string[] }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

import { getEdgeClientIp } from './edge-client-ip';

function edgeHeaders(secret?: string, ip?: string) {
  const headers = new Headers();
  if (secret !== undefined) headers.set('x-edge-secret', secret);
  if (ip !== undefined) headers.set('x-edge-client-ip', ip);
  return headers;
}

describe('getEdgeClientIp', () => {
  beforeEach(() => {
    mockConfig.EDGE_SECRETS = [CURRENT];
  });

  it.each(['203.0.113.9', '2001:db8::9'])('trusts %s when the secret matches', (ip) => {
    expect(getEdgeClientIp(edgeHeaders(CURRENT, ip))).toBe(ip);
  });

  it('accepts either secret during a rotation', () => {
    mockConfig.EDGE_SECRETS = [CURRENT, NEXT];
    expect(getEdgeClientIp(edgeHeaders(CURRENT, '203.0.113.9'))).toBe('203.0.113.9');
    expect(getEdgeClientIp(edgeHeaders(NEXT, '203.0.113.9'))).toBe('203.0.113.9');
  });

  it.each([
    ['no secret', undefined],
    ['an empty secret', ''],
    ['a wrong secret of the same length', `x${CURRENT.slice(1)}`],
    ['a prefix of the secret', CURRENT.slice(0, -1)],
    ['a non-ASCII secret', 'é'.repeat(CURRENT.length)],
  ])('ignores the reported IP with %s', (_label, secret) => {
    expect(getEdgeClientIp(edgeHeaders(secret, '203.0.113.9'))).toBeNull();
  });

  it('ignores the reported IP when no secret is configured', () => {
    mockConfig.EDGE_SECRETS = [];
    expect(getEdgeClientIp(edgeHeaders(CURRENT, '203.0.113.9'))).toBeNull();
    expect(getEdgeClientIp(edgeHeaders('', '203.0.113.9'))).toBeNull();
  });

  it.each([undefined, '', 'not-an-ip', '203.0.113.9, 198.51.100.1'])(
    'returns null for an unusable reported IP (%s)',
    (ip) => {
      expect(getEdgeClientIp(edgeHeaders(CURRENT, ip))).toBeNull();
    },
  );
});
