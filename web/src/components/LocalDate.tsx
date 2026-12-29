'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * A day in the reader's time zone. The server doesn't know that zone, so its HTML
 * leaves the text out until the browser takes over, instead of showing another day.
 */
export function LocalDate({ date }: { date: Date }) {
  const inBrowser = useSyncExternalStore(subscribe, () => true, () => false);
  return (
    <time dateTime={date.toISOString()}>
      {inBrowser && date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
    </time>
  );
}
