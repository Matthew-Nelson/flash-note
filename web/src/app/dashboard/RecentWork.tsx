'use client';

import { formatCalendarDate } from '@/lib/utils/calendar-date';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { loadRecentWork } from '@/actions/notes';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';

type Work = Extract<Awaited<ReturnType<typeof loadRecentWork>>, { success: true }>['data'];

const labels = {
  daily_note: 'Daily note',
  initial_eval: 'Initial evaluation',
  progress_note: 'Progress note',
  discharge: 'Discharge',
};

export function RecentWork() {
  const [data, setData] = useState<Work | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle');
  const request = useRef(0);
  const hide = useRef(() => {
    request.current++;
    setData(null);
    setStatus('idle');
  });
  usePhiCleanup(hide);

  useEffect(() => {
    const clear = hide.current;
    function onVisibilityChange() {
      if (document.hidden) clear();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clear();
    };
  }, []);

  async function toggle() {
    if (data || status === 'loading') {
      hide.current();
      return;
    }
    const current = ++request.current;
    setStatus('loading');
    try {
      const result = await loadRecentWork();
      if (current !== request.current) return;
      if (result.success) {
        setData(result.data);
        setStatus('idle');
      } else {
        setStatus('failed');
      }
    } catch {
      if (current === request.current) setStatus('failed');
    }
  }

  return (
    <section aria-labelledby="recent-title" className="print:hidden">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="recent-title" className="text-fn-lg font-semibold">Recent work</h2>
        <p className="order-last w-full sm:order-none sm:w-auto text-fn-text-secondary" aria-live="polite">
          {status === 'loading' ? 'Loading recent work…' : data
            ? 'Patient names are visible. Switching tabs hides them.'
            : 'Patient names and note links are hidden.'}
        </p>
        <button type="button" onClick={toggle} aria-expanded={!!data} className="btn-secondary ml-auto px-3">
          {data ? 'Hide records' : status === 'loading' ? 'Cancel' : 'Show records'}
        </button>
      </div>
      <div aria-live="assertive" className="text-fn-error">
        {status === 'failed' && 'Unable to load recent records. Please try again.'}
      </div>
      {data && (
        <div className="mt-2 grid xl:grid-cols-[1.6fr_1fr] gap-x-6 gap-y-4">
          <div>
            <h3 className="label-caps border-b border-fn-border py-1.5">Recently updated notes</h3>
            {!data.notes.length && <p className="py-2">No saved notes yet.</p>}
            <ul className="divide-y divide-fn-border">
              {data.notes.map(note => (
                <li key={note.id}>
                  <Link
                    prefetch={false}
                    href={`/dashboard/notes/${note.id}`}
                    className="group grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_21rem_7rem] items-center gap-x-3
                               py-1.5 sm:py-[var(--fn-row-pad)] text-fn-text-secondary hover:bg-fn-bg-card"
                  >
                    <span className="break-words font-semibold text-fn-primary group-hover:underline">{note.patientName ?? 'No active patient'}</span>
                    <span className="order-last col-span-2 sm:order-none sm:col-span-1 text-fn-xs sm:text-fn-sm tabular-nums">
                      {labels[note.noteType]} · Updated {note.updatedAt.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                    {note.visitDate && (
                      <span className="text-right tabular-nums">Visit {formatCalendarDate(note.visitDate)}</span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="label-caps border-b border-fn-border py-1.5">Recent patients</h3>
            {!data.patients.length && <p className="py-2">No patient records yet.</p>}
            <ul className="divide-y divide-fn-border">
              {data.patients.map(patient => (
                <li key={patient.id} className="flex items-center gap-3">
                  <Link
                    prefetch={false}
                    href={`/dashboard/patients/${patient.id}`}
                    className="group flex flex-1 flex-col sm:flex-row sm:items-baseline sm:justify-between gap-x-3 min-w-0 py-1.5 sm:py-[var(--fn-row-pad)]"
                  >
                    <span className="min-w-0 break-words font-semibold text-fn-primary group-hover:underline">{patient.name}</span>
                    <span className="text-fn-text-secondary tabular-nums">
                      Updated {patient.lastActivity.toLocaleDateString('en-US', { dateStyle: 'medium' })}
                    </span>
                  </Link>
                  <Link prefetch={false} href={`/dashboard/notes/new?patientId=${patient.id}`}
                    aria-label={`New note for ${patient.name}`}
                    className="btn-secondary shrink-0 px-2 [@media(any-pointer:coarse)]:my-1 [--fn-control-h:var(--fn-control-h-sm)]">
                    New note
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
