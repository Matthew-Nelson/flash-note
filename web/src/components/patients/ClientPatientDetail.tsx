'use client';

import {
  useCallback,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { Button, ConfirmDialog } from '@/components/ui';
import { usePhiCleanup } from '@/hooks/use-phi-cleanup';
import { archivePatientAction } from '@/actions/patients';
import { trackSave } from '@/lib/pending-saves';
import { toRequestFailure } from '@/lib/request-failure';
import type { Patient } from '@/lib/types';
import { mapPatientError } from './error-messages';

interface ClientPatientDetailProps {
  patient: Patient;
  children: ReactNode;
}

/**
 * Client-side shell for /dashboard/patients/[id].
 *
 * Responsibilities:
 *  - Wire `usePhiCleanup` — Rule 4 clears PHI state on route change + logout.
 *    The cleanup ref is updated per-render so child Client Components can
 *    register additional cleanup by calling `registerCleanup` from context in
 *    the future (base cleanup lives here).
 *  - Host the archive ConfirmDialog (bottom-of-page archive button). Reuses
 *    the shared `ConfirmDialog` + new `destructive` Button variant.
 */
export function ClientPatientDetail({
  patient,
  children,
}: ClientPatientDetailProps): React.ReactElement {
  const router = useRouter();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Rule 4: PHI cleanup on route change or flashnote:logout.
  // Also aborts any in-flight requests (none at this level — nested components
  // own their own abort controllers).
  const cleanupRef = useRef<() => void>(() => {
    setErrorCode(null);
    setDialogOpen(false);
  });
  usePhiCleanup(cleanupRef);

  const handleConfirm = useCallback(() => {
    setErrorCode(null);
    startTransition(async () => {
      // On success the Server Action calls `redirect('/dashboard/patients')`
      // which Next.js handles — the client-side navigation happens before this
      // promise resolves with a meaningful value. We only reach the code below
      // when the action returned an error discriminant.
      const res = await trackSave(archivePatientAction(patient.id)).catch(toRequestFailure('request_failed'));
      // Extra-defensive: if navigation somehow didn't occur but success was
      // reported, explicitly push to the list so we never leave the user on a
      // stale detail page. Normal flow: redirect() has already navigated.
      if (res?.success) {
        setDialogOpen(false);
        router.push('/dashboard/patients');
        router.refresh();
        return;
      }
      setErrorCode(res.error);
    });
  }, [patient.id, router]);

  const handleCancel = useCallback(() => {
    if (isPending) return;
    setDialogOpen(false);
    setErrorCode(null);
  }, [isPending]);

  return (
    <>
      {children}

      <section className="mt-6">
        <div className="border-t border-fn-border pt-3 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-fn-sm font-semibold text-fn-text-primary">
              Archive this patient
            </h2>
            <p className="text-fn-base text-fn-text-secondary">
              Hides the patient from your active list. Existing notes remain accessible.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="shrink-0"
            onClick={() => setDialogOpen(true)}
          >
            Archive patient
          </Button>
        </div>
      </section>

      <ConfirmDialog
        open={dialogOpen}
        title={`Archive ${patient.firstName} ${patient.lastName}?`}
        body={
          <p>
            This patient will be hidden from your active patient list. Their existing notes remain accessible. You can restore this patient later by contacting support.
          </p>
        }
        confirmLabel="Archive patient"
        cancelLabel="Keep patient"
        confirmVariant="destructive"
        loading={isPending}
        errorMessage={errorCode ? mapPatientError(errorCode) : null}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    </>
  );
}
