'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { PagerFocusProvider } from './ListPager';

const SetMessageContext = createContext<(message: string) => void>(() => {});

/**
 * Owns the region that announces a list loading. Wrap it around anything keyed
 * or suspending: a region inserted together with its text announces nothing
 * (Rule 13).
 */
export function ListLoadingStatus({ children }: { children: ReactNode }): React.ReactElement {
  const [message, setMessage] = useState('');

  return (
    <SetMessageContext.Provider value={setMessage}>
      <p className="sr-only" role="status" aria-live="polite">
        {message}
      </p>
      <PagerFocusProvider>{children}</PagerFocusProvider>
    </SetMessageContext.Provider>
  );
}

/** Put in a Suspense fallback: announces `message` for as long as it is mounted. */
export function AnnounceLoading({ message }: { message: string }): null {
  const setMessage = useContext(SetMessageContext);

  useEffect(() => {
    setMessage(message);
    return (): void => setMessage('');
  }, [message, setMessage]);

  return null;
}
