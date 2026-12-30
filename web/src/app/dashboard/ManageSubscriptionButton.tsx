'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { createPortalAction } from '@/actions/billing';
import { toRequestFailure } from '@/lib/request-failure';
import { SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/service-unavailable';
import { isAllowedRedirectUrl } from '@/lib/utils/redirect-validation';

interface ManageSubscriptionButtonProps {
  label?: string;
}

export function ManageSubscriptionButton({
  label = 'Manage subscription',
}: ManageSubscriptionButtonProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClick = async () => {
    setLoading(true);
    setError(null);
    const result = await createPortalAction().catch(toRequestFailure('request_failed'));
    if (!result.success) {
      // Rule 2: Map error codes to user messages
      if (result.error === 'service_unavailable') {
        setError(SERVICE_UNAVAILABLE_MESSAGE);
      } else {
        result.error satisfies 'billing_disabled' | 'unauthenticated' | 'email_not_verified'
          | 'rate_limit_exceeded' | 'billing_error' | 'request_failed';
        setError('Failed to open billing portal. Please try again or contact support.');
      }
      setLoading(false);
      return;
    }
    if (!isAllowedRedirectUrl(result.data.portalUrl)) {
      setError('Invalid billing portal URL. Please contact support.');
      setLoading(false);
      return;
    }
    window.location.href = result.data.portalUrl;
    // Note: loading state is not reset after redirect — page navigates away.
  };

  return (
    <div className="flex flex-col sm:items-start">
      <Button variant="secondary" size="sm" onClick={handleClick} loading={loading} disabled={loading}>
        {label}
      </Button>
      <div aria-live="assertive">
        {error && <p className="text-fn-error text-sm mt-1">{error}</p>}
      </div>
    </div>
  );
}
