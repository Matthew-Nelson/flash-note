import Link from 'next/link';
import { Suspense } from 'react';

import { getDashboardSession } from '@/server/lib/dashboard-session';
import { config } from '@/server/db/config';
import { getUsageForUser } from '@/server/dal/usage';
import type { SessionData } from '@/server/types';
import { SubscriptionBadge } from '@/components/ui';
import { TopBar } from '@/components/TopBar';
import { ManageSubscriptionButton } from './ManageSubscriptionButton';
import { RecentWork } from './RecentWork';
import { CheckoutSuccessAlert } from './CheckoutSuccessAlert';

/**
 * Format "YYYY-MM" into a human-readable month string.
 * Uses numeric Date constructor to avoid timezone parsing issues.
 */
function formatMonth(yearMonth: string): string {
  const [yearStr, monthStr] = yearMonth.split('-');
  const date = new Date(Number(yearStr), Number(monthStr) - 1);
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/**
 * Calculate days remaining in a trial. Returns 0 if the trial has already ended.
 */
function getTrialDaysRemaining(trialEndsAt: Date): number {
  const now = new Date();
  const diffMs = trialEndsAt.getTime() - now.getTime();
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
}

/**
 * Banner shown above the workspace for non-active subscription statuses.
 * Not rendered for 'active' status.
 */
function TrialBanner({ session }: { session: SessionData }) {
  const status = session.subscriptionStatus;

  if (status === 'active') return null;

  if (status === 'trialing') {
    const days = getTrialDaysRemaining(session.trialEndsAt);
    const message =
      days > 0
        ? `${days} day${days === 1 ? '' : 's'} remaining in your free trial. Upgrade to keep generating notes.`
        : 'Your trial has ended. Subscribe to continue.';
    return (
      <div
        className="rounded-fn-base bg-fn-primary-light border border-fn-primary/20 px-3 py-2
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
        role="alert"
      >
        <p className="text-fn-sm text-fn-text-primary font-medium">{message}</p>
        <Link
          href="/pricing"
          className="btn-primary px-3 whitespace-nowrap"
        >
          View Plans
        </Link>
      </div>
    );
  }

  if (status === 'past_due') {
    return (
      <div
        className="rounded-fn-base bg-fn-warning-light border border-fn-warning/20 px-3 py-2
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
        role="alert"
      >
        <p className="text-fn-sm text-fn-text-primary font-medium">
          Your payment is past due. Please update your payment method.
        </p>
        <ManageSubscriptionButton label="Update payment" />
      </div>
    );
  }

  if (status === 'canceled') {
    return (
      <div
        className="rounded-fn-base bg-fn-error-light border border-fn-error/20 px-3 py-2
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
        role="alert"
      >
        <p className="text-fn-sm text-fn-text-primary font-medium">
          Your subscription has been canceled.
        </p>
        <Link
          href="/pricing"
          className="btn-primary px-3 whitespace-nowrap"
        >
          Subscribe Now
        </Link>
      </div>
    );
  }

  if (status === 'unpaid') {
    return (
      <div
        className="rounded-fn-base bg-fn-error-light border border-fn-error/20 px-3 py-2
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
        role="alert"
      >
        <p className="text-fn-sm text-fn-text-primary font-medium">
          Your payment failed. Please update your payment method.
        </p>
        <ManageSubscriptionButton label="Update payment" />
      </div>
    );
  }

  // Default: expired / unknown status
  return (
    <div
      className="rounded-fn-base bg-fn-error-light border border-fn-error/20 px-3 py-2
                 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
      role="alert"
    >
      <p className="text-fn-sm text-fn-text-primary font-medium">
        Your trial has ended. Subscribe to continue.
      </p>
      <Link
        href="/pricing"
        className="btn-primary px-3 whitespace-nowrap"
      >
        Subscribe Now
      </Link>
    </div>
  );
}

/** The sentence and button beside the badge in the status strip. */
function SubscriptionStatus({ status }: { status: string }) {
  if (status === 'trialing') return <dd>Trial active</dd>;
  if (status === 'canceled') return <dd>Subscription canceled</dd>;
  if (status === 'active') {
    return (
      <>
        <dd>Your subscription is active.</dd>
        <dd><ManageSubscriptionButton /></dd>
      </>
    );
  }
  if (status === 'past_due' || status === 'unpaid') {
    return (
      <>
        <dd>{status === 'past_due' ? 'Payment past due' : 'Payment failed'}</dd>
        <dd><ManageSubscriptionButton label="Update payment" /></dd>
      </>
    );
  }

  // Default: expired / unknown
  return <dd>Trial ended</dd>;
}

export default async function DashboardPage() {
  const session = await getDashboardSession();

  const usage = await getUsageForUser(session.userId, session.organizationId);

  return (
    <>
      <TopBar title="Dashboard" />
      <main id="main-content" tabIndex={-1} className="flex-1 w-full max-w-6xl p-4 sm:px-6 space-y-4">
        {/* Checkout success alert — requires Suspense because it uses useSearchParams */}
        {!config.PILOT_MODE && <Suspense fallback={null}>
          <CheckoutSuccessAlert />
        </Suspense>}

        {/* Trial / subscription status banner (hidden for active subscribers) */}
        {!config.PILOT_MODE && <TrialBanner session={session} />}

        <section aria-labelledby="start-title" className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 basis-full sm:basis-0 sm:flex-1 min-w-0">
            <h2 id="start-title" className="text-fn-lg font-semibold">Quick Shorthand</h2>
            <p className="text-fn-text-secondary">
              Start with your session notes, then review and edit your SOAP draft.
            </p>
          </div>
          <div className="flex flex-wrap w-full sm:w-auto gap-2">
            <Link href="/dashboard/patients/new" className="btn-secondary order-last sm:order-none px-3 whitespace-nowrap">
              Add a Patient
            </Link>
            <Link href="/dashboard/notes/new" className="btn-primary flex-1 px-3 whitespace-nowrap">
              Generate Professional Note
            </Link>
          </div>
        </section>

        <dl className="flex flex-wrap items-baseline gap-x-8 gap-y-2 border-y border-fn-border py-2 text-fn-text-secondary">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <dt className="label-caps">Notes This Month</dt>
            <dd className="text-fn-lg font-semibold tabular-nums text-fn-text-primary">{usage.notesGenerated}</dd>
            <dd>{formatMonth(usage.currentMonth)}</dd>
            {usage.organization && <dd>Organization: {usage.organization.name}</dd>}
          </div>
          {!config.PILOT_MODE && (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-2">
              <dt className="label-caps">Subscription</dt>
              <dd><SubscriptionBadge status={session.subscriptionStatus} /></dd>
              <SubscriptionStatus status={session.subscriptionStatus} />
            </div>
          )}
        </dl>

        <RecentWork />
      </main>
    </>
  );
}
