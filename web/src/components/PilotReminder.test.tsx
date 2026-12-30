import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMockPatient } from '@/test/factories/patient-factory';
import { PILOT_REMINDER } from '@/lib/pilot';
import { NoteGenerationForm } from './notes/NoteGenerationForm';
import { PatientContextField } from './patients/PatientContextField';
import { PatientCreateForm } from './patients/PatientCreateForm';
import { PatientInfoCard } from './patients/PatientInfoCard';
import { PilotModeProvider } from './PilotReminder';

vi.mock('@/actions/notes', () => ({ generateNoteAction: vi.fn(), saveNoteAction: vi.fn() }));
vi.mock('@/actions/patients', () => ({
  createPatientAction: vi.fn(), loadNotePatient: vi.fn(), searchNotePatients: vi.fn(),
  updatePatientAction: vi.fn(), updatePatientContextAction: vi.fn(),
}));

const patient = createMockPatient();
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));

describe.each([true, false])('fictional patients reminder (pilot=%s)', (pilotMode) => {
  const show = (ui: React.ReactElement) => render(<PilotModeProvider value={pilotMode}>{ui}</PilotModeProvider>);
  const expectReminder = () =>
    expect(screen.queryAllByText(PILOT_REMINDER)).toHaveLength(pilotMode ? 1 : 0);
  const expectDescribed = (field: HTMLElement) => {
    if (pilotMode) expect(field).toHaveAccessibleDescription(expect.stringContaining(PILOT_REMINDER));
    else expect(field).not.toHaveAccessibleDescription(expect.stringContaining('fictional'));
  };

  it('is beside the shorthand box, and appears once while a patient is being added there', async () => {
    show(<NoteGenerationForm />);
    expectReminder();
    expectDescribed(screen.getByLabelText(/Session Notes/));

    await click('Link patient');
    await click('Add patient');
    expect(screen.getByRole('heading', { name: 'New patient' })).toBeInTheDocument();
    expectReminder();
  });

  it('is on the new patient form', () => {
    show(<PatientCreateForm />);
    expectReminder();
  });

  it('is on the patient info form while editing', async () => {
    show(<PatientInfoCard patient={patient} />);
    await click('Edit patient info');
    expectReminder();
  });

  it('is beside the patient context field while editing', async () => {
    show(<PatientContextField patient={patient} />);
    await click('Edit patient context');
    expectReminder();
    expectDescribed(screen.getByRole('textbox', { name: 'Patient context' }));
  });
});
