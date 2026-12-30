/**
 * A Server Action call rejects when no usable response arrives: the connection
 * dropped, or a deploy replaced the action. Each caller has to keep what the
 * user typed on screen and offer another try.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getRedirectError } from 'next/dist/client/components/redirect';

import { NoteStylePreferencesSection } from '@/app/dashboard/settings/NoteStylePreferencesSection';
import { ManageSubscriptionButton } from '@/app/dashboard/ManageSubscriptionButton';
import { CheckoutButtons } from '@/app/pricing/CheckoutButtons';
import { PasswordResetSection } from '@/components/auth/PasswordResetSection';
import { ClientNoteDetail } from '@/components/notes/ClientNoteDetail';
import { EditableNoteSection } from '@/components/notes/EditableNoteSection';
import { ClientPatientDetail } from '@/components/patients/ClientPatientDetail';
import { PatientContextField } from '@/components/patients/PatientContextField';
import { PatientCreateForm } from '@/components/patients/PatientCreateForm';
import { PatientInfoCard } from '@/components/patients/PatientInfoCard';
import { PatientRow } from '@/components/patients/PatientRow';
import { toPatientListItem } from '@/lib/utils/list-items';
import { createMockPatient } from '@/test/factories/patient-factory';

const action = vi.hoisted(() => vi.fn<() => Promise<never>>());
const report = vi.hoisted(() => vi.fn<(error: unknown) => void>());
vi.mock('@/lib/telemetry', () => ({ reportActionFailure: report }));
vi.mock('@/actions/notes', () => ({ updateNoteSectionsAction: action, archiveNoteAction: action }));
vi.mock('@/actions/patients', () => ({
  createPatientAction: action,
  updatePatientAction: action,
  updatePatientContextAction: action,
  archivePatientAction: action,
}));
vi.mock('@/actions/templates', () => ({ updateSectionStyleAction: action }));
vi.mock('@/actions/auth', () => ({ requestPasswordResetAction: action }));
vi.mock('@/actions/billing', () => ({ createPortalAction: action, createCheckoutAction: action }));

const lost = new TypeError('Failed to fetch');

const UNCONFIRMED = /couldn’t confirm that the change was saved.*refresh and check/i;

beforeEach(() => {
  action.mockRejectedValue(lost);
});

const note = {
  id: 'n1',
  userId: 'u1',
  organizationId: null,
  patientId: null,
  templateId: 't1',
  noteType: 'daily_note' as const,
  content: [],
  quickNotes: '',
  patientContext: null,
  modality: null,
  durationMinutes: null,
  generationTimeMs: null,
  generationId: null,
  visitDate: null,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  patientFirstName: null,
  patientLastName: null,
};

describe('a rejected Server Action call', () => {
  it('keeps an edited note section and lets it be saved again', async () => {
    const user = userEvent.setup();
    render(
      <EditableNoteSection
        noteId="n1"
        section={{ sectionId: 's1', title: 'Subjective', content: 'Before.' }}
        expectedUpdatedAt="2026-01-01T00:00:00.000Z"
        versions={[]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Edit Subjective section' }));
    await user.type(screen.getByRole('textbox'), ' Typed text.');
    await user.click(screen.getByRole('button', { name: 'Save section' }));

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('Before. Typed text.');
    expect(report).toHaveBeenCalledWith(lost);
    await user.click(screen.getByRole('button', { name: 'Save section' }));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('keeps the edited patient details', async () => {
    const user = userEvent.setup();
    render(<PatientInfoCard patient={createMockPatient({ firstName: 'Jane' })} />);
    await user.click(screen.getByRole('button', { name: 'Edit patient info' }));
    await user.type(screen.getByLabelText('First name *'), 't');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(screen.getByLabelText('First name *')).toHaveValue('Janet');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('keeps the edited patient context', async () => {
    const user = userEvent.setup();
    render(<PatientContextField patient={createMockPatient({ context: null })} />);
    await user.click(screen.getByRole('button', { name: 'Edit patient context' }));
    await user.type(screen.getByRole('textbox'), 'Typed context.');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('Typed context.');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(action).toHaveBeenCalledTimes(2);
  });

  // The patient may exist: saving again blind could make a duplicate.
  it('keeps a new patient form and says to check before saving again', async () => {
    const user = userEvent.setup();
    render(<PatientCreateForm />);
    await user.type(screen.getByLabelText('First name *'), 'Jane');
    await user.type(screen.getByLabelText('Last name *'), 'Sample');
    await user.click(screen.getByRole('button', { name: 'Save patient' }));

    expect(await screen.findByText(/couldn’t confirm that the patient was saved/i)).toBeInTheDocument();
    expect(screen.getByLabelText('First name *')).toHaveValue('Jane');
    await user.click(screen.getByRole('button', { name: 'Save patient' }));
    expect(action).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the patient list row', 'Archive patient Jane Sample', () => (
      <table>
        <tbody>
          <PatientRow
            patient={toPatientListItem(createMockPatient({ firstName: 'Jane', lastName: 'Sample' }))}
          />
        </tbody>
      </table>
    )],
    ['the patient page', 'Archive patient', () => (
      <ClientPatientDetail patient={createMockPatient()}>x</ClientPatientDetail>
    )],
    ['the note page', 'Archive note', () => <ClientNoteDetail note={note} versions={[]} />],
  ])('keeps the archive dialog on %s', async (_where, trigger, view) => {
    const user = userEvent.setup();
    render(view());
    await user.click(screen.getByRole('button', { name: trigger }));
    const confirm = screen.getByRole('dialog').querySelectorAll('button');
    await user.click(confirm[confirm.length - 1]);

    // ConfirmDialog shows the message and also announces it from a hidden region.
    expect(await within(screen.getByRole('dialog')).findAllByText(UNCONFIRMED)).not.toHaveLength(0);
  });

  it('leaves a redirect from a successful archive to the router', async () => {
    const user = userEvent.setup();
    const redirect = getRedirectError('/dashboard/patients', 'replace');
    action.mockRejectedValue(redirect);
    // React reports the rethrown redirect, which no router is here to catch.
    const reported = vi.fn();
    window.addEventListener('error', reported);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<ClientPatientDetail patient={createMockPatient()}>x</ClientPatientDetail>);
    await user.click(screen.getByRole('button', { name: 'Archive patient' }));
    const confirm = screen.getByRole('dialog').querySelectorAll('button');
    await user.click(confirm[confirm.length - 1]);

    await waitFor(() => expect(action).toHaveBeenCalled());
    expect(report).not.toHaveBeenCalled();
    expect(screen.queryByText(UNCONFIRMED)).not.toBeInTheDocument();
    window.removeEventListener('error', reported);
  });

  it('reverts a note style preference and says so', async () => {
    const user = userEvent.setup();
    render(
      <NoteStylePreferencesSection
        sections={[
          {
            id: 's1',
            templateId: 't1',
            title: 'Subjective',
            sortOrder: 1,
            verbosity: 'concise',
            styling: 'paragraph',
            promptInstructions: '',
            includeInCopyAll: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]}
      />,
    );
    await user.click(screen.getByLabelText('detailed'));

    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
    expect(screen.getByLabelText('concise')).toBeChecked();
    expect(screen.getByLabelText('detailed')).toBeEnabled();
  });

  it.each([
    ['password reset', 'Send Password Reset Email', /failed to send password reset email/i, () => (
      <PasswordResetSection email="pt@example.com" />
    )],
    ['billing portal', 'Manage subscription', /failed to open billing portal/i, () => (
      <ManageSubscriptionButton />
    )],
    ['checkout', 'Subscribe Now', /failed to start checkout/i, () => (
      <CheckoutButtons isAuthenticated priceMonthly="price_m" priceAnnual="price_a" />
    )],
  ])('lets %s be tried again', async (_what, name, message, view) => {
    const user = userEvent.setup();
    render(view());
    const button = screen.getAllByRole('button', { name })[0];
    await user.click(button);

    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
  });
});
