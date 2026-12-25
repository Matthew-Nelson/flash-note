export function parseTestDatabaseUrl(value: string, suffix: 'test' | 'e2e'): URL {
  const url = URL.parse(value);
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !new RegExp(`^/[a-z0-9_]+_${suffix}$`).test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new Error(`Use a local PostgreSQL database ending in _${suffix} with a URL that has no query or fragment.`);
  }
  return url;
}
