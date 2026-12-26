import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';

import { getSession } from '@/server/lib/get-session';
import { config } from '@/server/db/config';
import { getUsageForUser } from '@/server/dal/usage';
import type { SessionData } from '@/server/types';
import { SubscriptionBadge } from '@/components/ui';
import { Movement } from '@/components/Movement';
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
        className="rounded-fn-lg bg-fn-primary-light border border-fn-primary/20 px-5 py-3
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        role="alert"
      >
        <p className="text-fn-sm text-fn-text-primary font-medium">{message}</p>
        <Link
          href="/pricing"
          className="btn-primary inline-flex items-center justify-center px-4 py-2 text-fn-sm whitespace-nowrap"
        >
          View Plans
        </Link>
      </div>
    );
  }

  if (status === 'past_due') {
    return (
      <div
        className="rounded-fn-lg bg-fn-warning-light border border-fn-warning/20 px-5 py-3
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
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
        className="rounded-fn-lg bg-fn-error-light border border-fn-error/20 px-5 py-3
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        role="alert"
      >
        <p className="text-fn-sm text-fn-text-primary font-medium">
          Your subscription has been canceled.
        </p>
        <Link
          href="/pricing"
          className="btn-primary inline-flex items-center justify-center px-4 py-2 text-fn-sm whitespace-nowrap"
        >
          Subscribe Now
        </Link>
      </div>
    );
  }

  if (status === 'unpaid') {
    return (
      <div
        className="rounded-fn-lg bg-fn-error-light border border-fn-error/20 px-5 py-3
                   flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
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
      className="rounded-fn-lg bg-fn-error-light border border-fn-error/20 px-5 py-3
                 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
      role="alert"
    >
      <p className="text-fn-sm text-fn-text-primary font-medium">
        Your trial has ended. Subscribe to continue.
      </p>
      <Link
        href="/pricing"
        className="btn-primary inline-flex items-center justify-center px-4 py-2 text-fn-sm whitespace-nowrap"
      >
        Subscribe Now
      </Link>
    </div>
  );
}

/**
 * Compact content for the Subscription KPI card.
 */
function SubscriptionKPIContent({ session }: { session: SessionData }) {
  const status = session.subscriptionStatus;

  if (status === 'trialing') {
    return <p className="text-fn-sm text-fn-text-secondary mt-1">Trial active</p>;
  }

  if (status === 'active') {
    return (
      <>
        <p className="text-fn-sm text-fn-text-secondary mt-1">Your subscription is active.</p>
        <div className="mt-3">
          <ManageSubscriptionButton />
        </div>
      </>
    );
  }

  if (status === 'past_due') {
    return (
      <>
        <p className="text-fn-sm text-fn-text-secondary mt-1">Payment past due</p>
        <div className="mt-3">
          <ManageSubscriptionButton label="Update payment" />
        </div>
      </>
    );
  }

  if (status === 'canceled') {
    return <p className="text-fn-sm text-fn-text-secondary mt-1">Subscription canceled</p>;
  }

  if (status === 'unpaid') {
    return (
      <>
        <p className="text-fn-sm text-fn-text-secondary mt-1">Payment failed</p>
        <div className="mt-3">
          <ManageSubscriptionButton label="Update payment" />
        </div>
      </>
    );
  }

  // Default: expired / unknown
  return <p className="text-fn-sm text-fn-text-secondary mt-1">Trial ended</p>;
}

export default async function DashboardPage() {
  const session = await getSession();
  if (!session) redirect('/login?reason=session_expired');

  const usage = await getUsageForUser(session.userId, session.organizationId);

  return (
    <>
      <TopBar title="Dashboard" />
      <main id="main-content" tabIndex={-1} className="flex-1 w-full max-w-6xl mx-auto p-4 sm:p-8 space-y-6">
        {/* Checkout success alert — requires Suspense because it uses useSearchParams */}
        {!config.PILOT_MODE && <Suspense fallback={null}>
          <CheckoutSuccessAlert />
        </Suspense>}

        {/* Trial / subscription status banner (hidden for active subscribers) */}
        {!config.PILOT_MODE && <TrialBanner session={session} />}

        <section className="relative overflow-hidden bg-fn-primary-light rounded-fn-lg p-6 sm:p-10">
          <div className="absolute hidden md:block w-[26rem] -right-12 -top-16 text-fn-primary">
            <Movement />
          </div>
          <div className="relative md:w-1/2">
            <h2 className="display-type text-4xl sm:text-5xl">Quick Shorthand</h2>
            <p className="mt-4 mb-6 text-fn-text-secondary max-w-sm leading-relaxed">
              Start with your session notes, then review and edit your SOAP draft.
            </p>
            <Link href="/dashboard/notes/new" className="btn-primary inline-block px-5 py-3 text-sm">
              Generate Professional Note <span aria-hidden="true">↗</span>
            </Link>
          </div>
        </section>

        <RecentWork />

        <section aria-label="Workspace shortcuts" className="divide-y divide-fn-border">
          {[
            ['Saved Notes', 'Review and edit previous notes', '/dashboard/notes'],
            ['Patients', 'Find a record or start a linked note', '/dashboard/patients'],
            ['Add a Patient', 'Create a patient record', '/dashboard/patients/new'],
          ].map(([title, hint, href]) => (
            <Link key={href} href={href} className="group flex items-center justify-between py-5 gap-3 hover:text-fn-primary">
              <div className="sm:grid sm:grid-cols-[12rem_1fr] items-baseline">
                <h2 className="font-semibold group-hover:underline">{title}</h2>
                <p className="text-fn-sm text-fn-text-secondary">{hint}</p>
              </div>
              <span aria-hidden="true" className="text-xl">→</span>
            </Link>
          ))}
        </section>

        <div className="grid sm:grid-cols-2 gap-6 border-t border-fn-border pt-6">
          <div>
            <p className="eyebrow text-fn-text-secondary mb-2">Notes This Month</p>
            <p className="text-2xl font-semibold tabular-nums">{usage.notesGenerated}</p>
            <p className="text-fn-sm text-fn-text-secondary mt-1">
              {formatMonth(usage.currentMonth)}
            </p>
            {usage.organization && (
              <p className="text-fn-sm text-fn-text-secondary mt-1">
                Organization: {usage.organization.name}
              </p>
            )}
          </div>
          {!config.PILOT_MODE && <div>
            <p className="eyebrow text-fn-text-secondary mb-2">Subscription</p>
            <SubscriptionBadge status={session.subscriptionStatus} />
            <SubscriptionKPIContent session={session} />
          </div>}
        </div>
      </main>
    </>
  );
}
