import { config } from '@/server/db/config';
import { getDashboardSession } from '@/server/lib/dashboard-session';
import { findTemplateWithUserStyle } from '@/server/dal';
import { Card, CardContent } from '@/components/ui';
import { PasswordResetSection } from '@/components/auth';
import { TopBar } from '@/components/TopBar';
import { DeleteAccountSection } from './DeleteAccountSection';
import { NoteStylePreferencesSection } from './NoteStylePreferencesSection';

/**
 * SOAP template UUID (seeded in migration 002). Exported for tests.
 */
export const SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';

export default async function SettingsPage() {
  const session = await getDashboardSession();

  // Load the SOAP template with user style overlay applied
  // so the Note style preferences section renders the clinician's effective
  // verbosity/styling per section.
  const soapTemplate = await findTemplateWithUserStyle(
    SOAP_TEMPLATE_ID,
    session.userId,
  );

  return (
    <>
      <TopBar title="Account Settings" backHref="/dashboard" />
      <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:px-6">
        <div className="max-w-4xl space-y-3">
          {/* Account Information */}
          <Card>
            <CardContent className="md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
              <h2 className="text-fn-lg font-semibold text-fn-text-primary mb-2 md:mb-0">
                Account Information
              </h2>
              <dl className="grid grid-cols-[6rem_minmax(0,1fr)] sm:grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt className="text-fn-text-secondary">Email</dt>
                <dd className="break-words">{session.email}</dd>
                <dt className="text-fn-text-secondary">Email Status</dt>
                <dd className="flex items-center gap-1 text-fn-success">
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  </svg>
                  Verified
                </dd>
                {!config.PILOT_MODE && (
                  <>
                    <dt className="text-fn-text-secondary">Subscription</dt>
                    <dd className="capitalize">{session.subscriptionStatus}</dd>
                  </>
                )}
              </dl>
            </CardContent>
          </Card>

          {/* Note style preferences */}
          {soapTemplate && (
            <NoteStylePreferencesSection sections={soapTemplate.sections} />
          )}

          {/* Change Password */}
          <Card>
            <CardContent className="md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
              <h2 className="text-fn-lg font-semibold text-fn-text-primary mb-2 md:mb-0">
                Change Password
              </h2>
              <div>
                <p className="text-fn-text-secondary mb-2">
                  To change your password, we&apos;ll send a password reset link to your email address.
                </p>
                <PasswordResetSection email={session.email} />
              </div>
            </CardContent>
          </Card>

          {/* Danger Zone */}
          <Card>
            <CardContent className="md:grid md:grid-cols-[12rem_minmax(0,1fr)] md:gap-4">
              <h2 className="text-fn-lg font-semibold text-fn-error mb-2 md:mb-0">
                Danger Zone
              </h2>
              <DeleteAccountSection />
            </CardContent>
          </Card>
        </div>
      </main>
    </>
  );
}
