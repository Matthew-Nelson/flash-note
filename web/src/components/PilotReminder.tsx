'use client';

import { createContext, useContext } from 'react';
import { PILOT_REMINDER } from '@/lib/pilot';

const PilotModeContext = createContext(false);

/** Set by the dashboard layout, because client components can't read server config. */
export const PilotModeProvider = PilotModeContext.Provider;

export function usePilotMode() {
  return useContext(PilotModeContext);
}

export function PilotReminder({ id, className = '' }: { id: string; className?: string }) {
  if (!usePilotMode()) return null;

  return (
    <p
      id={id}
      className={`rounded-fn-base bg-fn-primary-50 px-3 py-2 text-fn-sm text-fn-text-primary ${className}`}
    >
      {PILOT_REMINDER}
    </p>
  );
}
