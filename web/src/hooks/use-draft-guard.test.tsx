import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DraftContext, useConfirmNavigation, useDraftGuard } from './use-draft-guard';

function withDrafts(drafts: Set<symbol>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <DraftContext.Provider value={drafts}>{children}</DraftContext.Provider>;
  };
}

/** True when the browser would ask before closing the tab. */
function blocksUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('useDraftGuard', () => {
  it('warns before closing only while there are unsaved changes', () => {
    const drafts = new Set<symbol>();
    const { rerender, unmount } = renderHook(({ dirty }) => useDraftGuard(dirty), {
      initialProps: { dirty: false }, wrapper: withDrafts(drafts),
    });
    expect(blocksUnload()).toBe(false);

    rerender({ dirty: true });
    expect(blocksUnload()).toBe(true);
    expect(drafts.size).toBe(1);

    unmount();
    expect(blocksUnload()).toBe(false);
    expect(drafts.size).toBe(0);
  });
});

describe('useConfirmNavigation', () => {
  const navigate = (drafts: Set<symbol>, href: string) =>
    renderHook(() => useConfirmNavigation(), { wrapper: withDrafts(drafts) }).result.current(href);

  it('stays on the page when the user declines to lose a draft', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);

    expect(navigate(new Set([Symbol()]), '/dashboard/patients')).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it.each([
    ['there is no draft', new Set<symbol>(), '/dashboard/patients'],
    ['the link is to the current page', new Set([Symbol()]), window.location.href],
  ])('does not ask when %s', (_name, drafts, href) => {
    const confirm = vi.spyOn(window, 'confirm');

    expect(navigate(drafts, href)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
