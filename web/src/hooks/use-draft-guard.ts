'use client';

import { createContext, useContext, useEffect } from 'react';

// Multiple SOAP sections can be edited independently. Never put their text here.
export const DraftContext = createContext<Set<symbol> | null>(null);

export function useDraftGuard(dirty: boolean) {
  const drafts = useContext(DraftContext);
  useEffect(() => {
    if (!dirty) return;
    const key = Symbol();
    drafts?.add(key);
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => {
      drafts?.delete(key);
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, drafts]);
}

export function useConfirmNavigation() {
  const drafts = useContext(DraftContext);
  return (href: string): boolean => {
    const current = window.location.href;
    return !drafts?.size ||
      new URL(href, current).href === current ||
      window.confirm('Leave this page? Unsaved changes will be lost.');
  };
}
