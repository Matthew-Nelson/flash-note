import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { useLinkToken } from './use-link-token';

function openHash(hash: string) {
  act(() => {
    window.history.replaceState(null, '', hash || window.location.pathname);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

describe('useLinkToken', () => {
  afterEach(() => window.history.replaceState(null, '', window.location.pathname));

  it('is null without a token, and picks up a link opened later', () => {
    const { result } = renderHook(() => useLinkToken());
    expect(result.current).toBeNull();
    openHash('#token=first');
    expect(result.current).toBe('first');
    openHash('#token=second');
    expect(result.current).toBe('second');
  });

  it('keeps the token when the skip link replaces it in the URL', () => {
    openHash('#token=first');
    const { result } = renderHook(() => useLinkToken());
    openHash('#main-content');
    expect(result.current).toBe('first');
  });
});
