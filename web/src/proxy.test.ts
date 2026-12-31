import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy, config } from './proxy';

describe('Proxy', () => {
  function createRequest(
    url = 'https://flashnote.co/dashboard',
    options?: { cookies?: Record<string, string>; method?: string }
  ): NextRequest {
    const headers = new Headers();
    if (options?.cookies) {
      const cookieString = Object.entries(options.cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; ');
      headers.set('Cookie', cookieString);
    }
    return new NextRequest(url, { headers, method: options?.method });
  }

  describe('CSP headers', () => {
    it('should set CSP header on response', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/'));
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it('should use Content-Security-Policy in production', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/'));
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
      expect(response.headers.has('Content-Security-Policy-Report-Only')).toBe(false);
    });

    it('should use Content-Security-Policy-Report-Only in development', () => {
      vi.stubEnv('NODE_ENV', 'development');
      const response = proxy(createRequest('https://flashnote.co/'));
      expect(response.headers.has('Content-Security-Policy-Report-Only')).toBe(true);
      expect(response.headers.has('Content-Security-Policy')).toBe(false);
    });

    it('should include unsafe-eval in dev for HMR', () => {
      vi.stubEnv('NODE_ENV', 'development');
      const response = proxy(createRequest('https://flashnote.co/'));
      const csp = response.headers.get('Content-Security-Policy-Report-Only')!;
      expect(csp).toContain("'unsafe-eval'");
    });

    it('should NOT include unsafe-eval in production', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/'));
      const csp = response.headers.get('Content-Security-Policy')!;
      expect(csp).not.toContain("'unsafe-eval'");
    });

    it('should generate unique nonces per request', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response1 = proxy(createRequest('https://flashnote.co/'));
      const response2 = proxy(createRequest('https://flashnote.co/'));

      const csp1 = response1.headers.get('Content-Security-Policy')!;
      const csp2 = response2.headers.get('Content-Security-Policy')!;

      const nonce1 = csp1.match(/nonce-([a-f0-9-]+)/)?.[1];
      const nonce2 = csp2.match(/nonce-([a-f0-9-]+)/)?.[1];

      expect(nonce1).toBeDefined();
      expect(nonce2).toBeDefined();
      expect(nonce1).not.toBe(nonce2);
    });

    it('should include required CSP directives', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/'));
      const csp = response.headers.get('Content-Security-Policy')!;

      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("'strict-dynamic'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("form-action 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("font-src 'self'");
      expect(csp).toContain("img-src 'self' data: blob:");
    });

    describe('framing by the browser extension', () => {
      const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
      const framing = (response: Response) =>
        response.headers.get('Content-Security-Policy')?.match(/frame-ancestors [^;]*/)?.[0];

      it('allows only the configured extension', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('EXTENSION_ID', EXTENSION_ID);
        expect(framing(proxy(createRequest('https://flashnote.co/login'))))
          .toBe(`frame-ancestors chrome-extension://${EXTENSION_ID}`);
      });

      it.each([
        ['empty', ''],
        ['a wildcard', '*'],
        ['too short', 'abc'],
        ['outside the ID alphabet', 'z'.repeat(32)],
        ['an ID with another source after it', `${EXTENSION_ID} https://evil.example`],
        ['an ID with another directive after it', `${EXTENSION_ID}; script-src *`],
        ['an ID with a newline after it', `${EXTENSION_ID}\n`],
      ])('blocks all framing when the ID is %s', (_what, id) => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('EXTENSION_ID', id);
        expect(framing(proxy(createRequest('https://flashnote.co/login')))).toBe("frame-ancestors 'none'");
      });

      it('enforces the whole policy in development, where Next.js must still find the nonce', () => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('EXTENSION_ID', EXTENSION_ID);
        const response = proxy(createRequest('https://flashnote.co/login'));
        expect(framing(response)).toBe(`frame-ancestors chrome-extension://${EXTENSION_ID}`);
        expect(response.headers.get('Content-Security-Policy')).toMatch(/script-src [^;]*'nonce-[a-f0-9-]+'/);
        expect(response.headers.has('Content-Security-Policy-Report-Only')).toBe(false);
      });
    });

    it('uses a UUID-formatted nonce in the CSP header', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/'));
      const csp = response.headers.get('Content-Security-Policy')!;
      const nonce = csp.match(/nonce-([a-f0-9-]+)/)?.[1];
      expect(nonce).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
    });
  });

  describe('auth redirect', () => {
    it('redirects /dashboard to /login when no session_id cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/dashboard'));
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/login');
    });

    it('redirects /dashboard/settings to /login when no cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/dashboard/settings'));
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/login');
    });

    it('redirects /confirm-fictional-only to a plain /login when no cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/confirm-fictional-only'));
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/login');
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it('lets the confirmation form through without a cookie, so it can say the session ended', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/confirm-fictional-only', { method: 'POST' }));
      expect(response.status).toBe(200);
      expect(response.headers.has('Location')).toBe(false);
    });

    it('does NOT redirect /confirm-fictional-only when session_id cookie present', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/confirm-fictional-only', { cookies: { session_id: 'abc123' } })
      );
      expect(response.status).toBe(200);
    });

    // The proxy checks cookie presence only (no DB), so the forged 'abc123' token
    // passes here. Validity is enforced by getSession() in the Server Component.
    it('does NOT redirect /dashboard when session_id cookie present', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/dashboard', { cookies: { session_id: 'abc123' } })
      );
      expect(response.status).toBe(200);
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it('does NOT redirect public routes without cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const publicRoutes = ['/', '/pricing', '/terms', '/privacy', '/baa', '/forgot-password'];
      for (const route of publicRoutes) {
        const response = proxy(createRequest(`https://flashnote.co${route}`));
        expect(response.status).toBe(200);
      }
    });

    it('has the session checked when /login is opened with a session_id cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/login', { cookies: { session_id: 'abc123' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/api/session-end');
      // Only the session check may clear the cookie
      expect(response.headers.has('set-cookie')).toBe(false);
    });

    it('has the session checked when /signup is opened with a session_id cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/signup', { cookies: { session_id: 'abc123' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/api/session-end');
      expect(response.headers.has('set-cookie')).toBe(false);
    });

    it.each(['/login', '/signup', '/login?reason=session_expired'])('lets a form submitted to %s through with a session_id cookie', (path) => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest(`https://flashnote.co${path}`, { cookies: { session_id: 'abc123' }, method: 'POST' })
      );
      expect(response.status).toBe(200);
      expect(response.headers.has('Location')).toBe(false);
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it('does NOT redirect /login when no session_id cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/login'));
      expect(response.status).toBe(200);
    });

    it('does NOT redirect /signup when no session_id cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/signup'));
      expect(response.status).toBe(200);
    });

    it('sets CSP headers on authenticated redirect from /login', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/login', { cookies: { session_id: 'abc123' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it.each([
      'session_expired',
      'session_invalidated',
      'session_limit',
      'session_revoked',
    ] as const)('has the session checked before the login page when ?reason=%s with cookie', (reason) => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest(`https://flashnote.co/login?reason=${reason}`, { cookies: { session_id: 'stale-token' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe(`https://flashnote.co/api/session-end?reason=${reason}`);
      // Only the session check may clear the cookie
      expect(response.headers.has('set-cookie')).toBe(false);
    });

    it('allows /login?reason= through once the cookie is gone', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/login?reason=session_expired'));
      expect(response.status).toBe(200);
    });

    it('drops a reason given to /signup', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/signup?reason=session_expired', { cookies: { session_id: 'abc123' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/api/session-end');
      expect(response.headers.has('set-cookie')).toBe(false);
    });

    it('sets CSP headers when /login has a reason and a cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/login?reason=session_expired', { cookies: { session_id: 'stale-token' } })
      );
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it.each(['anything', ''])('drops the unknown reason "%s" and does NOT clear the cookie', (reason) => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest(`https://flashnote.co/login?reason=${reason}`, { cookies: { session_id: 'valid-token' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/api/session-end');
      expect(response.headers.has('set-cookie')).toBe(false);
    });

    it('does NOT redirect /login with empty session_id cookie', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/login', { cookies: { session_id: '' } })
      );
      expect(response.status).toBe(200);
    });

    it('sets CSP headers on redirected responses', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest('https://flashnote.co/dashboard'));
      expect(response.status).toBe(307);
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it('sets CSP headers on dashboard responses when cookie present', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/dashboard', { cookies: { session_id: 'abc123' } })
      );
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it('redirects when session_id cookie exists but is empty', () => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(
        createRequest('https://flashnote.co/dashboard', { cookies: { session_id: '' } })
      );
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe('https://flashnote.co/login');
    });
  });

  describe('old search links', () => {
    const cookies = { session_id: 'abc123' };

    it.each([
      ['/dashboard/patients?q=Jane%20Doe', '/dashboard/patients'],
      ['/dashboard/patients?q=Jane&q=Doe&page=2', '/dashboard/patients?page=2'],
      ['/dashboard/notes?noteType=initial_eval&q=knee', '/dashboard/notes?noteType=initial_eval'],
    ])('redirects %s to %s', (from, to) => {
      vi.stubEnv('NODE_ENV', 'production');
      const response = proxy(createRequest(`https://flashnote.co${from}`, { cookies }));
      expect(response.status).toBe(307);
      expect(response.headers.get('Location')).toBe(`https://flashnote.co${to}`);
      expect(response.headers.has('Content-Security-Policy')).toBe(true);
    });

    it.each(['/dashboard/patients?page=2', '/dashboard/notes', '/dashboard/settings?q=x'])('leaves %s alone', (path) => {
      expect(proxy(createRequest(`https://flashnote.co${path}`, { cookies })).status).toBe(200);
    });

    it('drops the term when signed out too', () => {
      const response = proxy(createRequest('https://flashnote.co/dashboard/patients?q=Jane'));
      expect(response.headers.get('Location')).toBe('https://flashnote.co/login');
    });
  });

  describe('matcher config', () => {
    it('should have exclusion pattern for static files and API routes', () => {
      const source = config.matcher[0].source;
      expect(source).toContain('_next/static');
      expect(source).toContain('_next/image');
      expect(source).toContain('favicon.ico');
      expect(source).toContain('api/');
    });

    it('should exclude prefetch requests', () => {
      const missing = config.matcher[0].missing;
      expect(missing).toContainEqual({ type: 'header', key: 'next-router-prefetch' });
      expect(missing).toContainEqual({ type: 'header', key: 'purpose', value: 'prefetch' });
    });
  });
});
