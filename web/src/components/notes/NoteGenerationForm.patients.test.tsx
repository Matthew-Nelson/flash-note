import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  mockGenerateNoteAction,
  buildSuccessResponse,
} from '@/test/note-generation-form-setup';
import { createPatientAction, loadNotePatient, searchNotePatients } from '@/actions/patients';
import { NoteGenerationForm } from './NoteGenerationForm';

describe('linking a patient while writing', () => {
  const patient = {
    id: '11111111-1111-1111-1111-111111111111',
    firstName: 'Rory',
    lastName: 'Sample',
    dateOfBirth: '1984-06-12',
    context: 'Saved context from an earlier visit.',
  };
  const details = { success: true, data: patient } as const;

  async function openSearch(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Link patient' }));
    const search = screen.getByRole('combobox', { name: 'Search patients by name' });
    expect(search).toHaveFocus();
    return search;
  }

  async function choosePatient(user: ReturnType<typeof userEvent.setup>) {
    vi.mocked(searchNotePatients).mockResolvedValueOnce({ success: true, data: [patient] });
    await user.type(await openSearch(user), 'Rory');
    await user.click(await screen.findByRole('option', { name: /Rory Sample/ }));
  }

  it('preserves typed context when linking and applies the saved context only after the conflict is cleared', async () => {
    const user = userEvent.setup();
    vi.mocked(loadNotePatient).mockResolvedValueOnce(details);
    mockGenerateNoteAction.mockResolvedValueOnce(buildSuccessResponse());
    render(<NoteGenerationForm />);
    const shorthand = screen.getByLabelText(/Session Notes/);
    const additional = screen.getByLabelText(/Additional Context/);
    await user.type(shorthand, 'Reviewed exercises.');
    await user.type(additional, 'Session detail');
    await choosePatient(user);

    expect(screen.getByRole('textbox', { name: 'Patient' })).toHaveValue('Rory Sample');
    expect(screen.getByRole('button', { name: 'Unlink patient' })).toHaveFocus();
    expect(additional).toHaveValue('Session detail');
    expect(screen.getByText(/Move this text into Session Notes/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Generate Professional Note' })).toBeDisabled();
    await user.clear(additional);
    expect(additional).toHaveAttribute('readonly');
    expect(screen.getByText(/Saved patient context is applied automatically/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    expect(await screen.findByTestId('generated-note')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Daily Note Draft for Rory Sample' })).toBeVisible();
    expect(screen.getByTestId('generated-note')).toHaveTextContent(patient.context);
    const payload = mockGenerateNoteAction.mock.lastCall?.[0];
    expect(payload?.get('patientId')).toBe(patient.id);
    expect(payload?.get('quickNotes')).toBe('Reviewed exercises.');
    expect(payload?.has('patientContext')).toBe(false);
  });

  it('cancels inline creation, then links a newly saved patient without losing the draft', async () => {
    const user = userEvent.setup();
    vi.mocked(createPatientAction).mockResolvedValueOnce({ success: true, data: { id: patient.id } });
    vi.mocked(loadNotePatient).mockResolvedValueOnce(details);
    render(<NoteGenerationForm />);
    await user.type(screen.getByLabelText(/Session Notes/), 'Unfinished shorthand.');
    await openSearch(user);
    await user.click(screen.getByRole('button', { name: 'Add patient' }));
    expect(screen.getByLabelText(/First name/)).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('combobox', { name: 'Search patients by name' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Add patient' }));
    await user.type(screen.getByLabelText(/First name/), patient.firstName);
    await user.type(screen.getByLabelText(/Last name/), patient.lastName);
    await user.click(screen.getByRole('button', { name: 'Save patient' }));
    expect(await screen.findByRole('button', { name: 'Unlink patient' })).toHaveFocus();
    expect(screen.getByLabelText(/Session Notes/)).toHaveValue('Unfinished shorthand.');
    await user.click(screen.getByRole('button', { name: 'Unlink patient' }));
    expect(screen.getByRole('textbox', { name: 'Patient' })).toHaveValue('');
  });

  it('allows another lookup after the chosen patient is unavailable', async () => {
    const user = userEvent.setup();
    vi.mocked(loadNotePatient).mockResolvedValueOnce({ success: false, error: 'patient_not_found' });
    render(<NoteGenerationForm />);
    await choosePatient(user);
    expect(await screen.findByText(/Could not link this patient/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Search patients by name' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Link patient' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Patient' })).toHaveValue('');
  });

  it('restores search when loading the chosen patient loses its connection', async () => {
    const user = userEvent.setup();
    vi.mocked(loadNotePatient).mockRejectedValueOnce(new Error('Connection interrupted'));
    render(<NoteGenerationForm />);
    await choosePatient(user);
    expect(await screen.findByText(/Could not link this patient/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Search patients by name' })).toHaveFocus();
  });

  it('reports a failed search without displaying server details', async () => {
    const user = userEvent.setup();
    vi.mocked(searchNotePatients).mockResolvedValueOnce({ success: false, error: 'rate_limit_exceeded' });
    render(<NoteGenerationForm />);
    await user.type(await openSearch(user), 'Rory');
    await waitFor(() => {
      expect(screen.getAllByText('Patient search unavailable. Please try again.').length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('option', { name: /Rory Sample/ })).not.toBeInTheDocument();
  });

  it('ignores search results that arrive after the picker is closed', async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof searchNotePatients>>>();
    vi.mocked(searchNotePatients).mockReturnValueOnce(pending.promise);
    render(<NoteGenerationForm />);
    await user.type(await openSearch(user), 'Rory');
    await waitFor(() => expect(searchNotePatients).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      pending.resolve({ success: true, data: [patient] });
      await pending.promise;
    });
    expect(screen.queryByRole('option', { name: /Rory Sample/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Patient' })).toHaveValue('');
  });

  it.each(['response', 'rejection'] as const)('ignores a patient detail %s after logout', async outcome => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof loadNotePatient>>>();
    vi.mocked(loadNotePatient).mockReturnValueOnce(pending.promise);
    render(<NoteGenerationForm />);
    await choosePatient(user);
    expect(screen.getByText('Loading patient…')).toBeVisible();
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    await act(async () => {
      if (outcome === 'response') pending.resolve(details);
      else pending.reject(new Error('Connection interrupted'));
      await pending.promise.catch(() => {});
    });
    expect(screen.getByRole('textbox', { name: 'Patient' })).toHaveValue('');
    expect(screen.queryByText(patient.context)).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not link this patient/)).not.toBeInTheDocument();
  });
});
