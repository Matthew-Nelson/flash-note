import { useState, useSyncExternalStore } from 'react';

/**
 * The token of an emailed link, from the part of the URL after `#`. Browsers
 * don't send that part to the server.
 *
 * Undefined until the browser has rendered the page, and null if there is none.
 * Opening another link in the same tab changes the token without a page load, so
 * key the component that uses it by the token. The skip link also replaces the part
 * after `#`, so a token stays until there is another one.
 */
export function useLinkToken(): string | null | undefined {
  const current = useSyncExternalStore(subscribe, readToken, () => undefined);
  const [last, setLast] = useState(current);
  if (current && current !== last) setLast(current);
  return current ?? last ?? current;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

function readToken(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get('token');
}
