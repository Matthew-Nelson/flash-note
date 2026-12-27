import { beforeEach, describe, expect, it, vi } from 'vitest';

const CURRENT = 'current-edge-secret-0123456789abcdef';
const NEXT = 'next-edge-secret-0123456789abcdefghi';

const mockConfig = vi.hoisted(() => ({ EDGE_SECRETS: [] as string[] }));
vi.mock('@/server/db/config', () => ({ config: mockConfig }));

const mockLogger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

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

  describe('logging', () => {
    it('reports an unusable IP from the trusted proxy as an error, without the value', () => {
      getEdgeClientIp(edgeHeaders(CURRENT, 'not-an-ip'));

      expect(mockLogger.error).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(mockLogger.error.mock.calls);
      expect(logged).toContain('edge_client_ip_invalid');
      expect(logged).not.toContain('not-an-ip');
      expect(logged).not.toContain(CURRENT);
    });

    it('warns about a secret that does not match, without the value', () => {
      const wrong = `x${CURRENT.slice(1)}`;
      getEdgeClientIp(edgeHeaders(wrong, '203.0.113.9'));

      expect(mockLogger.error).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(mockLogger.warn.mock.calls);
      expect(logged).toContain('edge_secret_mismatch');
      expect(logged).not.toContain(wrong);
      expect(logged).not.toContain('203.0.113.9');
    });

    it('stays quiet for a trusted IP, a direct request, and when no secret is configured', () => {
      getEdgeClientIp(edgeHeaders(CURRENT, '203.0.113.9'));
      getEdgeClientIp(edgeHeaders(undefined, '203.0.113.9'));
      mockConfig.EDGE_SECRETS = [];
      getEdgeClientIp(edgeHeaders(CURRENT, '203.0.113.9'));

      expect(mockLogger.warn).not.toHaveBeenCalled();
      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });
});
