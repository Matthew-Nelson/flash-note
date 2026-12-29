'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { confirmFictionalOnlyAction } from '@/actions/auth';
import { FictionalOnlyCheckbox } from '@/components/auth';
import { Alert, Button } from '@/components/ui';
import type { ConfirmationError } from '@/lib/types/actions';
import { SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/service-unavailable';

export function ConfirmFictionalOnlyForm() {
  const router = useRouter();
  const [confirmed, setConfirmed] = useState(false);
  const [errorCode, setErrorCode] = useState<ConfirmationError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorCode(null);
    if (!confirmed) {
      setErrorCode('validation_error');
      return;
    }

    setIsSubmitting(true);
    try {
      const formData = new FormData();
      formData.set('fictionalOnly', 'true');
      const result = await confirmFictionalOnlyAction(formData);
      if (result.success) {
        router.replace('/dashboard');
        return;
      }
      setErrorCode(result.error);
    } catch {
      setErrorCode('internal_error');
    }
    setIsSubmitting(false);
  };

  let message: string | null = null;
  switch (errorCode) {
    case null: break;
    case 'validation_error': message = 'Please tick the box to continue.'; break;
    case 'unauthenticated': message = 'Your session has ended. Refresh the page to sign in again.'; break;
    case 'rate_limit_exceeded': message = 'Too many attempts. Please try again later.'; break;
    case 'service_unavailable': message = SERVICE_UNAVAILABLE_MESSAGE; break;
    default:
      errorCode satisfies 'internal_error';
      message = 'Something went wrong. Please try again.';
  }

  return (
    <form method="post" className="space-y-6" onSubmit={handleSubmit} noValidate>
      <p className="text-sm text-fn-text-secondary">
        If you’ve already entered a real patient’s details, please check with the person who
        invited you before continuing.
      </p>
      <FictionalOnlyCheckbox
        checked={confirmed}
        onChange={setConfirmed}
        invalid={errorCode === 'validation_error'}
      />
      <div>
        <div aria-live="assertive">
          {message && <Alert variant="error" className="mb-6">{message}</Alert>}
        </div>
        <Button type="submit" loading={isSubmitting} className="w-full">
          Continue
        </Button>
      </div>
    </form>
  );
}
