export interface Env {
  ORIGIN_URL: string;
  EDGE_SECRET: string;
}

/**
 * Forwards every request to the pilot's Cloud Run service, which answers only
 * to its own run.app hostname. The app side is web/src/server/lib/edge-client-ip.ts.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Assign the parts instead of resolving a string against ORIGIN_URL: a path
    // like //example.com would resolve to another host and send it the secret.
    const upstream = new URL(env.ORIGIN_URL);
    upstream.pathname = url.pathname;
    upstream.search = url.search;

    // Drop whatever the visitor sent under the names the app trusts.
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (name.startsWith('x-edge-') || name.startsWith('x-forwarded-')) headers.delete(name);
    }
    // Next.js compares this with Origin before it accepts a form submission.
    headers.set('x-forwarded-host', url.host);
    headers.set('x-edge-secret', env.EDGE_SECRET);
    headers.set('x-edge-client-ip', request.headers.get('cf-connecting-ip') ?? '');

    return fetch(new Request(upstream, request), {
      headers,
      // Pass redirects to the browser. Following one could send the secret elsewhere.
      redirect: 'manual',
      cache: 'no-store',
    });
  },
};
