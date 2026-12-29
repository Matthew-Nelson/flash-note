import { describe, it, expect } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  mockGenerateNoteAction,
  mockSaveNoteAction,
  mockReportActionFailure,
  mockPush,
  SOAP_TEMPLATE_ID,
  soapContent,
  buildSuccessResponse,
} from '@/test/note-generation-form-setup';
import { NoteGenerationForm } from './NoteGenerationForm';

describe('NoteGenerationForm', () => {
  async function generate(
    user: ReturnType<typeof userEvent.setup>,
    notes = '  pt reports pain 5/10, ROM improving  ',
  ): Promise<void> {
    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), notes);
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    await waitFor(() => {
      expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    });
  }

  it('replaces the form with the review view once a note is generated', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);

    expect(screen.queryByRole('textbox', { name: /Session Notes/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate Professional Note' })).not.toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: /Form steps/i });
    expect(nav.querySelector('[aria-current="step"]')).toHaveTextContent('2');
  });

  it('protects the draft on cancellation and clears the dialog on logout', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();
    render(<NoteGenerationForm />);
    await generate(user);
    const discard = screen.getByRole('button', { name: 'Discard and edit session notes' });
    await user.click(discard);
    expect(screen.getByRole('button', { name: 'Keep reviewing' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(discard).toHaveFocus();
    expect(screen.getByTestId('generated-note')).toBeVisible();
    await user.click(discard);
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('generated-note')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Session Notes/)).toHaveValue('');
  });

  it('warns on reload only while unsaved shorthand or context is present', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm />);
    const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(canLeave()).toBe(true);
    await user.type(screen.getByLabelText(/Additional Context/), 'Context');
    expect(canLeave()).toBe(false);
    await user.clear(screen.getByLabelText(/Additional Context/));
    expect(canLeave()).toBe(true);
    await user.type(screen.getByLabelText(/Session Notes/), 'Notes');
    expect(canLeave()).toBe(false);
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    expect(canLeave()).toBe(true);
  });

  it('discarding the generated note returns to the form with the session notes kept', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user, 'Some notes for the visit');
    await user.click(screen.getByRole('button', { name: 'Discard and edit session notes' }));
    await user.click(screen.getByRole('button', { name: 'Discard draft' }));

    expect(screen.queryByTestId('generated-note')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Session Notes/i })).toHaveValue('Some notes for the visit');
    const nav = screen.getByRole('navigation', { name: /Form steps/i });
    expect(nav.querySelector('[aria-current="step"]')).toHaveTextContent('1');
  });

  it('returns focus to the session notes after discarding', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Discard and edit session notes' }));
    await user.click(screen.getByRole('button', { name: 'Discard draft' }));

    expect(screen.getByRole('textbox', { name: /Session Notes/i })).toHaveFocus();
  });

  it('does not take focus when the form first renders', () => {
    render(<NoteGenerationForm />);
    expect(screen.getByRole('textbox', { name: /Session Notes/i })).not.toHaveFocus();
  });

  it('words a signed-out save failure for saving, not generating', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockResolvedValue({ success: false, error: 'unauthenticated' });
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    expect(await screen.findByText('Please sign in to continue.')).toBeInTheDocument();
    expect(screen.getByRole('alert').parentElement).toHaveFocus();
    expect(screen.queryByText(/generate notes/i)).not.toBeInTheDocument();
  });

  it('saves the reviewed note with its generation inputs, then opens it', async () => {
    const NOTE_ID = '55555555-5555-5555-5555-555555555555';
    const PATIENT_ID = '11111111-1111-1111-1111-111111111111';
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockResolvedValue({ success: true, data: { id: NOTE_ID } });
    const user = userEvent.setup();
    render(<NoteGenerationForm initialPatientId={PATIENT_ID} />);

    await user.clear(screen.getByLabelText('Visit date'));
    await user.type(screen.getByLabelText('Visit date'), '2024-02-29');
    await user.selectOptions(screen.getByRole('combobox', { name: /Note Type/i }), 'progress_note');
    await user.selectOptions(screen.getByRole('combobox', { name: /Modality/i }), 'telehealth');
    await user.type(screen.getByRole('spinbutton', { name: /Duration/i }), '45');
    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith(`/dashboard/notes/${NOTE_ID}`);
    });
    const fd = mockSaveNoteAction.mock.calls[0][0];
    expect(Object.fromEntries(fd)).toEqual({
      templateId: SOAP_TEMPLATE_ID,
      patientId: PATIENT_ID,
      visitDate: '2024-02-29',
      noteType: 'progress_note',
      content: JSON.stringify(soapContent()),
      draft: JSON.stringify({ generationId: 'g1', salt: 's1', content: soapContent(), patientContext: null }),
      quickNotes: 'pt reports pain 5/10, ROM improving',
      modality: 'telehealth',
      durationMinutes: '45',
      generationTimeMs: '1000',
      attempt: '1',
    });
  });

  it('shows and sends the shorthand without characters that cannot be stored', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockResolvedValue({ success: false, error: 'internal_error' });
    const user = userEvent.setup();
    render(<NoteGenerationForm />);
    fireEvent.change(screen.getByLabelText(/Session Notes/i), { target: { value: 'Fictional\u0000 knee \ud800pain' } });
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    await user.click(await screen.findByRole('button', { name: 'Save note' }));

    const clean = 'Fictional knee \ufffdpain';
    expect(mockGenerateNoteAction.mock.calls[0][0].get('quickNotes')).toBe(clean);
    expect(mockSaveNoteAction.mock.calls[0][0].get('quickNotes')).toBe(clean);
  });

  it('omits patientId and durationMinutes from the save when there are none', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockResolvedValue({ success: true, data: { id: 'n1' } });
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    await waitFor(() => {
      expect(mockSaveNoteAction).toHaveBeenCalled();
    });
    const fd = mockSaveNoteAction.mock.calls[0][0];
    expect(fd.has('patientId')).toBe(false);
    expect(fd.has('durationMinutes')).toBe(false);
  });

  it('shows a curated error and stays on the review when saving fails', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockResolvedValue({ success: false, error: 'template_unavailable' });
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    expect(
      await screen.findByText("The selected template isn't available. Please try again."),
    ).toBeInTheDocument();
    expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps the draft and does not claim the save failed when its request is lost', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockRejectedValue(new TypeError('Failed to fetch'));
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    // The server may have saved it before the response was lost
    expect(await screen.findByText(/couldn’t confirm that your note was saved.*If it keeps failing, copy your draft before you refresh the page\./)).toBeInTheDocument();
    expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled();
    expect(mockReportActionFailure).toHaveBeenCalledWith(expect.any(TypeError));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('announces the save to assistive technology while it is in flight', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    mockSaveNoteAction.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));

    expect(await screen.findByText('Saving note…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
  });

  it('does not open the note if the user signed out while the save was in flight (Rule 4)', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    let resolveSave!: (v: unknown) => void;
    mockSaveNoteAction.mockReturnValue(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await generate(user);
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    act(() => {
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
    });
    await act(async () => {
      resolveSave({ success: true, data: { id: 'n1' } });
      await Promise.resolve();
    });

    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByTestId('generated-note')).not.toBeInTheDocument();
  });
});
