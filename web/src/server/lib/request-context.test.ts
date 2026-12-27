import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock next/headers — must be declared before imports that trigger the mock factory
const mockGet = vi.fn<(name: string) => string | null>();

vi.mock('next/headers', () => ({
  headers: vi.fn(() =>
    Promise.resolve({
      get: (name: string): string | null => mockGet(name),
    })
  ),
}));

// Start with the load-balanced configuration (TRUSTED_PROXY_COUNT=1).
const mockConfig = { TRUSTED_PROXY_COUNT: 1, EDGE_SECRETS: [] as string[] };

vi.mock('@/server/db/config', () => ({
  config: mockConfig,
}));

const { getRequestContext } = await import('./request-context');

describe('getRequestContext', () => {
  beforeEach(() => {
    mockConfig.TRUSTED_PROXY_COUNT = 1;
    mockConfig.EDGE_SECRETS = [];
  });

  describe('edge proxy', () => {
    const secret = 'edge-secret-0123456789abcdef-0123456789';

    function arriveThroughEdge(presented: string) {
      mockConfig.TRUSTED_PROXY_COUNT = 0;
      mockConfig.EDGE_SECRETS = [secret];
      const sent: Record<string, string> = {
        'x-forwarded-for': '203.0.113.9, 198.51.100.7',
        'x-edge-client-ip': '203.0.113.9',
        'x-edge-secret': presented,
      };
      mockGet.mockImplementation((name) => sent[name] ?? null);
    }

    it('records the visitor, not the proxy, when the secret matches', async () => {
      arriveThroughEdge(secret);
      expect((await getRequestContext()).ipAddress).toBe('203.0.113.9');
    });

    it('records the connecting address when the secret is wrong', async () => {
      arriveThroughEdge('guessed-secret-0123456789abcdef-01234567');
      expect((await getRequestContext()).ipAddress).toBe('198.51.100.7');
    });
  });

  it('uses the Cloud Run peer address for the direct pilot service', async () => {
    const workflow = readFileSync(resolve(process.cwd(), '../.github/workflows/deploy-pilot.yml'), 'utf8');
    const count = workflow.match(/\bTRUSTED_PROXY_COUNT=(\d+),/)?.[1];
    expect(count).toBeDefined();
    mockConfig.TRUSTED_PROXY_COUNT = Number(count);
    mockGet.mockImplementation((name) => name === 'x-forwarded-for' ? '192.0.2.12, 203.0.113.9' : null);

    expect((await getRequestContext()).ipAddress).toBe('203.0.113.9');
  });

  describe('x-forwarded-for extraction with TRUSTED_PROXY_COUNT=1 (external load balancer)', () => {
    it('returns the second-to-last IP when header has two IPs (real + lb)', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('ignores client-supplied fake IPs — uses real IP (second-to-last)', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '10.0.0.1, 1.2.3.4, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('ignores multiple client-supplied fakes — still returns second-to-last', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '10.0.0.1, 10.0.0.2, 1.2.3.4, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('falls back to rightmost when only one IP in header (index would go negative)', async () => {
      // parts.length=1, targetIndex=max(0, 1-1-1)=max(0,-1)=0 → parts[0]
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('trims whitespace from each IP part', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '  1.2.3.4  ,  35.191.0.1  ';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('returns undefined ipAddress when x-forwarded-for is absent and x-real-ip is absent', async () => {
      mockGet.mockReturnValue(null);

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBeUndefined();
    });

    it('falls back to x-real-ip when x-forwarded-for is absent', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-real-ip') return '1.2.3.4';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('returns undefined ipAddress when extracted IP is invalid after extraction', async () => {
      // "not-an-ip, 35.191.0.1" with TRUSTED_PROXY_COUNT=1 → parts[0]="not-an-ip"
      // sanitizeIpAddress("not-an-ip") → null → undefined
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return 'not-an-ip, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBeUndefined();
    });

    it('includes user-agent from request headers', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4, 35.191.0.1';
        if (name === 'user-agent') return 'Mozilla/5.0 TestBrowser';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.userAgent).toBe('Mozilla/5.0 TestBrowser');
    });

    it('sets userAgent to undefined when user-agent header is absent', async () => {
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.userAgent).toBeUndefined();
    });
  });

  describe('TRUSTED_PROXY_COUNT=2 (multi-hop proxy)', () => {
    beforeEach(() => {
      mockConfig.TRUSTED_PROXY_COUNT = 2;
    });

    it('skips two trusted hops and returns the third-to-last IP', async () => {
      // "1.2.3.4, 10.0.0.1, 35.191.0.1" → targetIndex=max(0, 3-1-2)=0 → "1.2.3.4"
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4, 10.0.0.1, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('falls back to leftmost when fewer IPs than expected hops', async () => {
      // "1.2.3.4, 35.191.0.1" → targetIndex=max(0, 2-1-2)=max(0,-1)=0 → "1.2.3.4"
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('ignores spoofed IPs with two trusted proxy hops', async () => {
      // "fake, 1.2.3.4, 10.0.0.1, 35.191.0.1" → targetIndex=max(0, 4-1-2)=1 → "1.2.3.4"
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '10.0.0.99, 1.2.3.4, 10.0.0.1, 35.191.0.1';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });
  });

  describe('TRUSTED_PROXY_COUNT=0 (local dev, no proxy chain)', () => {
    beforeEach(() => {
      mockConfig.TRUSTED_PROXY_COUNT = 0;
    });

    it('returns the rightmost (only) IP when TRUSTED_PROXY_COUNT=0 and single IP', async () => {
      // "1.2.3.4" → targetIndex=max(0, 1-1-0)=0 → "1.2.3.4"
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '1.2.3.4';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });

    it('returns the rightmost IP when TRUSTED_PROXY_COUNT=0 and multiple IPs', async () => {
      // "10.0.0.1, 10.0.0.2, 1.2.3.4" → targetIndex=max(0, 3-1-0)=2 → "1.2.3.4"
      mockGet.mockImplementation((name) => {
        if (name === 'x-forwarded-for') return '10.0.0.1, 10.0.0.2, 1.2.3.4';
        return null;
      });

      const ctx = await getRequestContext();
      expect(ctx.ipAddress).toBe('1.2.3.4');
    });
  });
});
