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

  // Use Report-Only in dev to avoid breaking HMR, enforce in production
  const cspHeaderName = isDev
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

  // Redirect unauthenticated users away from /dashboard/*
  if (pathname.startsWith('/dashboard') && !hasSession) {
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

  // Redirect authenticated users away from /login and /signup. A known session-end
  // reason on /login (e.g., ?reason=session_expired) usually means the dashboard
  // rejected the session and redirected here, so the cookie is stale and /dashboard
  // would only send the user back. The reason alone doesn't show that the session has
  // ended, so that route looks it up before it clears the cookie.
  // A submitted form goes through: it may have been open since before the session
  // ended, and signing in or up replaces whatever session the browser has.
  if ((pathname === '/login' || pathname === '/signup') && hasSession && request.method !== 'POST') {
    const reason = request.nextUrl.searchParams.get('reason');
    const target =
      pathname === '/login' && isSessionEndReason(reason)
        ? `/api/session-end?reason=${reason}`
        : '/dashboard';
    const response = NextResponse.redirect(new URL(target, request.url));
    response.headers.set(cspHeaderName, cspHeader);
    return response;
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  response.headers.set(cspHeaderName, cspHeader);
  // A report-only policy doesn't override the X-Frame-Options in next.config.ts, so
  // without this the side panel could not show a development server.
  if (isDev && process.env.EXTENSION_ID) response.headers.set('Content-Security-Policy', frameAncestors());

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
