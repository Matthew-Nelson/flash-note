import { NextRequest, NextResponse } from 'next/server';
import { isSessionEndReason } from '@/lib/session-end';

const LIST_PATHS: ReadonlySet<string> = new Set(['/dashboard/patients', '/dashboard/notes']);

/**
 * Who may show the app in a frame: our browser extension's side panel, or nobody.
 * The value goes into a security header, so anything but one extension ID is refused.
 * A bad one only turns the panel off; deploy-pilot.yml rejects it before a deploy.
 */
function frameAncestors(): string {
  const id = process.env.EXTENSION_ID ?? '';
  return /^[a-p]{32}$/.test(id) ? `frame-ancestors chrome-extension://${id}` : `frame-ancestors 'none'`;
}

export function proxy(request: NextRequest) {
  const nonce = crypto.randomUUID();
  const isDev = process.env.NODE_ENV === 'development';

  const cspDirectives = [
    `default-src 'self'`,
    // 'strict-dynamic' propagates trust from the nonced script to dynamically loaded scripts.
    // 'unsafe-eval' is required in dev for Next.js HMR/Fast Refresh.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? ` 'unsafe-eval'` : ''}`,
    // Accepted risk: Tailwind CSS and Next.js generate inline style attributes
    // (font loading, image placeholders) that cannot use nonces without significant
    // build pipeline changes. Style injection is a very limited attack vector.
    `style-src 'self' 'unsafe-inline'`,
    `connect-src 'self'`,
    `img-src 'self' data: blob:`,
    `font-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    frameAncestors(),
  ];

  const cspHeader = cspDirectives.join('; ');

  // Report-only in dev, except to try the side panel: only an enforced policy overrides
  // the X-Frame-Options in next.config.ts. It must be the whole policy, because Next.js
  // takes its script nonce from the enforced header when there is one.
  const cspHeaderName = isDev && !process.env.EXTENSION_ID
    ? 'Content-Security-Policy-Report-Only'
    : 'Content-Security-Policy';

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);

  // Auth redirects — UX optimization only. The proxy runs on Node.js runtime but
  // intentionally avoids DB queries to stay fast. Real auth enforcement happens
  // in Server Components via getSession() (CLAUDE.md Rule 8).
  const sessionCookie = request.cookies.get('session_id');
  const hasSession = !!sessionCookie?.value;
  const pathname = request.nextUrl.pathname;

  // Redirect unauthenticated users away from /dashboard/* and /confirm-fictional-only,
  // which would send them to /login as expired. The confirmation form goes through:
  // its action refuses, and the form says that the session has ended.
  const isConfirmPage = pathname === '/confirm-fictional-only' && request.method !== 'POST';
  if ((pathname.startsWith('/dashboard') || isConfirmPage) && !hasSession) {
    const response = NextResponse.redirect(new URL('/login', request.url));
    response.headers.set(cspHeaderName, cspHeader);
    return response;
  }

  // Search terms (often patient names) used to be in `?q=`. Drop one from an old
  // link: Server Actions POST to the page's current URL, so it would otherwise be
  // sent again with every action on the page.
  if (LIST_PATHS.has(pathname) && request.nextUrl.searchParams.has('q')) {
    const url = request.nextUrl.clone();
    url.searchParams.delete('q');
    const response = NextResponse.redirect(url);
    response.headers.set(cspHeaderName, cspHeader);
    return response;
  }

  // Redirect authenticated users away from /login and /signup. The cookie can outlive
  // its session, and /dashboard would send a stale one to /login as expired, so both go
  // to a route that looks the session up and clears the cookie only if it has ended.
  // A submitted form goes through: it may have been open since before the session
  // ended, and signing in or up replaces whatever session the browser has.
  if ((pathname === '/login' || pathname === '/signup') && hasSession && request.method !== 'POST') {
    const reason = request.nextUrl.searchParams.get('reason');
    const target =
      pathname === '/login' && isSessionEndReason(reason)
        ? `/api/session-end?reason=${reason}`
        : '/api/session-end';
    const response = NextResponse.redirect(new URL(target, request.url));
    response.headers.set(cspHeaderName, cspHeader);
    return response;
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  response.headers.set(cspHeaderName, cspHeader);

  return response;
}

export const config = {
  matcher: [
    // Match all routes except static files, images, and API routes
    {
      source: '/((?!_next/static|_next/image|favicon.ico|icon|apple-icon|api/).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
