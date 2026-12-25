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
    <section aria-labelledby="recent-title" className="border-y border-fn-border py-5 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="recent-title" className="text-xl font-semibold">Recent work</h2>
          <p className="text-sm text-fn-text-secondary mt-1" aria-live="polite">
            {status === 'loading' ? 'Loading recent work…' : data
              ? 'Patient names are visible. Switching tabs hides them.'
              : 'Patient names and note links are hidden.'}
          </p>
        </div>
        <button type="button" onClick={toggle} aria-expanded={!!data} className="btn-secondary px-4 min-h-[44px] text-sm">
          {data ? 'Hide records' : status === 'loading' ? 'Cancel' : 'Show records'}
        </button>
      </div>
      <div aria-live="assertive" className="text-fn-error text-sm">
        {status === 'failed' && 'Unable to load recent records. Please try again.'}
      </div>
      {data && (
        <div className="mt-6 grid md:grid-cols-2 gap-6">
          <div>
            <h3 className="eyebrow text-fn-text-secondary">Recently updated notes</h3>
            {!data.notes.length && <p className="mt-3 text-sm">No saved notes yet.</p>}
            <ul className="mt-2 divide-y divide-fn-border">
              {data.notes.map(note => (
                <li key={note.id}>
                  <Link prefetch={false} href={`/dashboard/notes/${note.id}`} className="block py-3 break-words text-fn-primary hover:underline">
                    <span className="text-fn-base font-semibold">{note.patientName ?? 'No active patient'}</span>
                    <span className="block text-sm text-fn-text-secondary">
                      {labels[note.noteType]} · Updated {note.updatedAt.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                    {note.visitDate && (
                      <span className="block text-sm text-fn-text-secondary">Visit {formatCalendarDate(note.visitDate)}</span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="eyebrow text-fn-text-secondary">Recent patients</h3>
            {!data.patients.length && <p className="mt-3 text-sm">No patient records yet.</p>}
            <ul className="mt-2 divide-y divide-fn-border">
              {data.patients.map(patient => (
                <li key={patient.id} className="flex items-center justify-between gap-3 py-3">
                  <Link prefetch={false} href={`/dashboard/patients/${patient.id}`} className="min-w-0 break-words text-fn-primary hover:underline">
                    <span className="text-fn-base font-semibold">{patient.name}</span>
                    <span className="block text-sm text-fn-text-secondary">
                      Updated {patient.lastActivity.toLocaleDateString('en-US', { dateStyle: 'medium' })}
                    </span>
                  </Link>
                  <Link prefetch={false} href={`/dashboard/notes/new?patientId=${patient.id}`}
                    aria-label={`New note for ${patient.name}`}
                    className="shrink-0 min-h-[44px] inline-flex items-center px-3 btn-secondary text-sm">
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
