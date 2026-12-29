import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  mockGenerateNoteAction,
  mockReportActionFailure,
  SOAP_TEMPLATE_ID,
  soapContent,
  buildSuccessResponse,
} from '@/test/note-generation-form-setup';
import { NoteGenerationForm, NOTE_ERROR_MESSAGES } from './NoteGenerationForm';

describe('NoteGenerationForm', () => {
  it('renders noteType select with all four options', () => {
    render(<NoteGenerationForm />);

    const select = screen.getByRole('combobox', { name: /Note Type/i });
    expect(select).toBeInTheDocument();

    expect(screen.getByRole('option', { name: 'Daily Note' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Initial Eval' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Progress Note' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Discharge' })).toBeInTheDocument();
  });

  it('renders Session Notes textarea with clinical placeholder text', () => {
    render(<NoteGenerationForm />);

    const textarea = screen.getByRole('textbox', { name: /Session Notes/i });
    expect(textarea).toBeInTheDocument();
    expect(textarea).toHaveAttribute('placeholder', expect.stringContaining('Pt reports'));
    expect(textarea).toHaveAttribute('aria-required', 'true');
  });

  it('renders Additional Context input (optional, no aria-required)', () => {
    render(<NoteGenerationForm />);

    const input = screen.getByRole('textbox', { name: /Additional Context/i });
    expect(input).toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-required');
    expect(input).not.toHaveAttribute('required');
  });

  it('submits correct formData to generateNoteAction on form submit', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Pt knee pain 5/10');
    await user.type(screen.getByRole('textbox', { name: /Additional Context/i }), '68yo female');

    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.get('noteType')).toBe('daily_note');
    expect(formData.get('quickNotes')).toBe('Pt knee pain 5/10');
    expect(formData.get('patientContext')).toBe('68yo female');
  });

  it('shows GeneratedNote when action returns success', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    });

    expect(screen.getByTestId('generated-note')).toHaveTextContent('Patient reports pain 5/10.');
  });

  it('shows Alert with error message when action returns a known error code', async () => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false,
      error: 'rate_limit_exceeded',
    });
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      NOTE_ERROR_MESSAGES['rate_limit_exceeded']
    );
  });

  it('replaces the form with the note skeleton while generating', async () => {
    let resolveAction!: (v: unknown) => void;
    mockGenerateNoteAction.mockReturnValue(
      new Promise((resolve) => {
        resolveAction = resolve;
      })
    );
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    expect(await screen.findByRole('heading', { name: 'Writing your note…' })).toHaveFocus();
    expect(screen.getByText('Some notes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate Professional Note' })).not.toBeInTheDocument();

    await act(async () => {
      resolveAction(buildSuccessResponse());
      await Promise.resolve();
    });

    expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Writing your note…' })).not.toBeInTheDocument();
  });

  it('brings the form back with every entry intact when generation fails', async () => {
    let resolveAction!: (v: unknown) => void;
    mockGenerateNoteAction.mockReturnValue(
      new Promise((resolve) => {
        resolveAction = resolve;
      })
    );
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.selectOptions(screen.getByLabelText('Note Type'), 'progress_note');
    await user.selectOptions(screen.getByLabelText('Modality'), 'telehealth');
    await user.type(screen.getByLabelText(/Duration/), '45');
    await user.type(screen.getByLabelText(/Session Notes/), 'Some notes');
    await user.type(screen.getByLabelText(/Additional Context/), 'Post-op');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    await screen.findByRole('heading', { name: 'Writing your note…' });

    await act(async () => {
      resolveAction({ success: false, error: 'ai_timeout' });
      await Promise.resolve();
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(NOTE_ERROR_MESSAGES['ai_timeout']);
    expect(alert.parentElement).toHaveFocus();
    expect(screen.getByLabelText('Note Type')).toHaveValue('progress_note');
    expect(screen.getByLabelText('Modality')).toHaveValue('telehealth');
    expect(screen.getByLabelText(/Duration/)).toHaveValue(45);
    expect(screen.getByLabelText(/Session Notes/)).toHaveValue('Some notes');
    expect(screen.getByLabelText(/Additional Context/)).toHaveValue('Post-op');
  });

  it('keeps every entry when the generation request itself fails', async () => {
    mockGenerateNoteAction
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(buildSuccessResponse());
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await user.type(screen.getByLabelText(/Session Notes/), 'Some notes');
    await user.type(screen.getByLabelText(/Additional Context/), 'Post-op');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(NOTE_ERROR_MESSAGES['request_failed']);
    expect(alert).not.toHaveTextContent('Failed to fetch');
    expect(alert.parentElement).toHaveFocus();
    expect(screen.getByLabelText(/Session Notes/)).toHaveValue('Some notes');
    expect(screen.getByLabelText(/Additional Context/)).toHaveValue('Post-op');
    expect(mockReportActionFailure).toHaveBeenCalledWith(expect.any(TypeError));

    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    expect(await screen.findByTestId('generated-note')).toBeInTheDocument();
  });

  it('shows nothing when the generation request fails after logout (Rule 4)', async () => {
    let rejectGeneration!: (error: Error) => void;
    mockGenerateNoteAction.mockReturnValueOnce(
      new Promise((_resolve, reject) => { rejectGeneration = reject; }),
    );
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await user.type(screen.getByLabelText(/Session Notes/), 'Some clinical notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    await act(async () => {
      rejectGeneration(new TypeError('Failed to fetch'));
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Session Notes/)).toHaveValue('');
  });

  it('a regenerated note replaces the discarded one (stale note prevention)', async () => {
    mockGenerateNoteAction.mockResolvedValueOnce(buildSuccessResponse('First note.'));
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'First notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    expect(await screen.findByTestId('generated-note')).toHaveTextContent('First note.');

    await user.click(screen.getByRole('button', { name: 'Discard and edit session notes' }));
    await user.click(screen.getByRole('button', { name: 'Discard draft' }));
    let resolveSecond!: (v: unknown) => void;
    mockGenerateNoteAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSecond = resolve;
      })
    );
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    // While the second generation is pending, the first note stays gone
    expect(screen.queryByTestId('generated-note')).not.toBeInTheDocument();

    await act(async () => {
      resolveSecond(buildSuccessResponse('Second note.'));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('generated-note')).toHaveTextContent('Second note.');
  });

  it('clears errorCode on new submission', async () => {
    mockGenerateNoteAction
      .mockResolvedValueOnce({ success: false, error: 'ai_error' })
      .mockResolvedValue(buildSuccessResponse());

    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    // Wait for button to exit loading state before clicking again
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Generate Professional Note' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('patientContext is omitted from formData when empty', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    // Leave Additional Context empty
    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.has('patientContext')).toBe(false);
  });

  it('displays field-level error message under Session Notes when action returns validation_error with fieldErrors', async () => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false,
      error: 'validation_error',
      fieldErrors: {
        quickNotes: ['Validation failed'],
      },
    });
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByText('Quick notes must be at least 10 characters.')).toBeInTheDocument();
    });
  });

  it('rejects input the server would refuse without leaving the form', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await user.type(screen.getByLabelText(/Duration/), '500');
    await user.type(screen.getByLabelText(/Session Notes/), 'short');
    const submit = screen.getByRole('button', { name: 'Generate Professional Note' });
    await user.click(submit);

    expect(mockGenerateNoteAction).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Session Notes/)).toHaveAccessibleDescription('Quick notes must be at least 10 characters.');
    expect(screen.getByLabelText(/Duration/)).toHaveAccessibleDescription('Enter a whole number from 1 to 480 minutes.');
    expect(screen.getByRole('alert').parentElement).toHaveFocus();

    // Submitting again unchanged brings focus back to the error
    await user.click(submit);
    expect(screen.getByRole('alert').parentElement).toHaveFocus();
  });

  it('explains invalid duration without exposing server messages or clearing unrelated errors', async () => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false, error: 'validation_error',
      fieldErrors: { duration: ['internal detail'], quickNotes: ['internal detail'] },
    });
    const user = userEvent.setup();
    render(<NoteGenerationForm />);
    await user.type(screen.getByLabelText(/Session Notes/), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    const duration = await screen.findByRole('spinbutton', { name: /Duration/ });
    expect(duration).toHaveAccessibleDescription('Enter a whole number from 1 to 480 minutes.');
    expect(screen.queryByText('internal detail')).not.toBeInTheDocument();
    await waitFor(() => expect(duration).toBeEnabled());
    await user.type(duration, '30');
    expect(duration).toHaveValue(30);
    expect(duration).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/Session Notes/)).toHaveAttribute('aria-invalid', 'true');
  });

  it.each(['Control', 'Meta'])('generates from the editor with %s+Enter and preserves plain Enter', async (key) => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();
    render(<NoteGenerationForm />);
    await user.type(screen.getByLabelText(/Session Notes/), 'first line{Enter}second line');
    expect(mockGenerateNoteAction).not.toHaveBeenCalled();
    await user.keyboard(`{${key}>}{Enter}{/${key}}`);
    expect(mockGenerateNoteAction).toHaveBeenCalledTimes(1);
    expect(mockGenerateNoteAction.mock.calls[0][0].get('quickNotes')).toBe('first line\nsecond line');
  });

  it('aria-describedby on Session Notes textarea is set when fieldErrors present, unset when absent', async () => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false,
      error: 'validation_error',
      fieldErrors: { quickNotes: ['Too short.'] },
    });
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    const textarea = screen.getByRole('textbox', { name: /Session Notes/i });

    // Initially no describedby
    expect(textarea).not.toHaveAttribute('aria-describedby');

    await user.type(textarea, 'x');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /Session Notes/i })).toHaveAttribute('aria-describedby', 'quickNotes-error');
    });
  });

  it('system error persists on Session Notes change; only field errors clear', async () => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false,
      error: 'ai_error',
      fieldErrors: { quickNotes: ['Too short.'] },
    });
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Quick notes must be at least 10 characters.')).toBeInTheDocument();
    });

    // Type in Session Notes field — system error persists, field error clears
    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), ' more text');

    await waitFor(() => {
      expect(screen.queryByText('Quick notes must be at least 10 characters.')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('shows Alert for email_not_verified error code', async () => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false,
      error: 'email_not_verified',
    });
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        NOTE_ERROR_MESSAGES['email_not_verified']
      );
    });
  });

  it('updates noteType state when select value changes', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    const select = screen.getByRole('combobox', { name: /Note Type/i });
    await user.selectOptions(select, 'initial_eval');

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Eval notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.get('noteType')).toBe('initial_eval');
  });

  it('clears all PHI state on flashnote:logout event (Rule 4)', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    // Fill in PHI and generate a note
    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some clinical notes');
    await user.type(screen.getByRole('textbox', { name: /Additional Context/i }), '68yo female');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    });

    // Dispatch logout event
    window.dispatchEvent(new CustomEvent('flashnote:logout'));

    await waitFor(() => {
      expect(screen.queryByTestId('generated-note')).not.toBeInTheDocument();
    });

    expect(screen.getByRole('textbox', { name: /Session Notes/i })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /Additional Context/i })).toHaveValue('');
  });

  it('discards a generation response that arrives after logout (Rule 4)', async () => {
    let resolveGeneration!: (value: ReturnType<typeof buildSuccessResponse>) => void;
    mockGenerateNoteAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGeneration = resolve;
      })
    );
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some clinical notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    expect(screen.getByText('Some clinical notes')).toBeInTheDocument();

    // Logout while the LLM call is still in flight
    act(() => {
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
    });
    expect(screen.queryByText('Some clinical notes')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Session Notes/i })).toHaveValue('');

    await act(async () => {
      resolveGeneration(buildSuccessResponse());
      await Promise.resolve();
    });

    expect(screen.queryByTestId('generated-note')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Session Notes/i })).toHaveValue('');
  });

  it('discards an error response that arrives after logout', async () => {
    let resolveGeneration!: (value: { success: false; error: string }) => void;
    mockGenerateNoteAction.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGeneration = resolve;
      })
    );
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some clinical notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    act(() => {
      window.dispatchEvent(new CustomEvent('flashnote:logout'));
    });
    await act(async () => {
      resolveGeneration({ success: false, error: 'llm_error' });
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('only renders the response from the most recent submission', async () => {
    let resolveFirst!: (value: ReturnType<typeof buildSuccessResponse>) => void;
    mockGenerateNoteAction
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
      )
      .mockResolvedValueOnce(buildSuccessResponse('Fresh note.'));
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some clinical notes');
    const submit = screen.getByRole('button', { name: 'Generate Professional Note' });
    // Submit twice before the skeleton replaces the form
    act(() => {
      submit.closest('form')!.requestSubmit();
      submit.closest('form')!.requestSubmit();
    });
    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByTestId('generated-note')).toHaveTextContent('Fresh note.');
    });

    // The stale first response must not overwrite the newer note
    await act(async () => {
      resolveFirst(buildSuccessResponse('Stale note.'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('generated-note')).toHaveTextContent('Fresh note.');
  });

  it('trims quickNotes whitespace in FormData before submission', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), '  knee pain 5/10  ');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.get('quickNotes')).toBe('knee pain 5/10');
  });

  it.each(['completely_unknown_error_code', 'constructor'])('shows fallback error message for %s', async (code) => {
    mockGenerateNoteAction.mockResolvedValue({
      success: false,
      error: code,
    });
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    });
  });

  it('renders modality select with "In Person" and "Telehealth" options', () => {
    render(<NoteGenerationForm />);

    const select = screen.getByRole('combobox', { name: /Modality/i });
    expect(select).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'In Person' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Telehealth' })).toBeInTheDocument();
  });

  it('renders duration input with placeholder "45 min"', () => {
    render(<NoteGenerationForm />);

    const input = screen.getByRole('spinbutton', { name: /Duration/i });
    expect(input).toBeInTheDocument();
    expect(input).toHaveAttribute('placeholder', '45 min');
  });

  it('allows a previous visit date and requires a date before generation', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    const dateInput = screen.getByLabelText('Visit date');
    expect(dateInput).toHaveAttribute('type', 'date');
    await user.clear(dateInput);
    expect(screen.getByRole('button', { name: 'Generate Professional Note' })).toBeDisabled();
    await user.type(dateInput, '2024-02-29');
    expect(dateInput).toHaveValue('2024-02-29');
    await user.clear(dateInput);
    await user.type(dateInput, '2205-03-01');
    expect(screen.getByText('Enter a visit date on or before today.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Generate Professional Note' })).toBeDisabled();
  });

  it('renders patient selector as readonly when no patient selected', () => {
    render(<NoteGenerationForm />);

    const patientInput = screen.getByRole('textbox', { name: /Patient/i });
    expect(patientInput).toHaveAttribute('readonly');
    expect(patientInput).toHaveAttribute(
      'placeholder',
      'No patient selected',
    );
    expect(patientInput).toHaveAccessibleDescription(
      'This note won’t be linked to a patient.',
    );
  });

  it('displays preselected patient name when selectedPatient prop provided', () => {
    render(
      <NoteGenerationForm
        selectedPatient={{
          id: '11111111-1111-1111-1111-111111111111',
          firstName: 'Jane',
          lastName: 'Doe',
          dateOfBirth: null,
          context: null,
        }}
      />,
    );

    const patientInput = screen.getByRole('textbox', { name: /Patient/i });
    expect(patientInput).toHaveValue('Jane Doe');
  });

  it('submits patientId when initialPatientId prop provided', async () => {
    const { generateNoteAction: mock } = await import('@/actions/notes');
    const mockFn = vi.mocked(mock);
    mockFn.mockResolvedValue({
      success: true,
      data: {
        templateId: SOAP_TEMPLATE_ID,
        content: soapContent(),
        draft: { generationId: 'g1', salt: 's1' },
        patientContext: null,
        hallucinationIssues: [],
        metadata: { generationTimeMs: 100 },
      },
    });
    const user = userEvent.setup();
    const PATIENT_ID = '11111111-1111-1111-1111-111111111111';

    render(<NoteGenerationForm initialPatientId={PATIENT_ID} />);
    const textarea = screen.getByLabelText(/Session Notes/i);
    await user.type(textarea, 'pt reports pain 5/10, ROM improving, strength gaining');
    const submit = screen.getByRole('button', { name: /Generate/i });
    await user.click(submit);

    const submitted = mockFn.mock.calls[0][0];
    expect(submitted.get('patientId')).toBe(PATIENT_ID);
  });

  it('leaves the patient context panel to the page', () => {
    render(<NoteGenerationForm />);

    expect(screen.queryByRole('complementary', { hidden: true })).not.toBeInTheDocument();
  });

  it('renders step indicator showing step 1 initially', () => {
    render(<NoteGenerationForm />);

    const nav = screen.getByRole('navigation', { name: /Form steps/i });
    expect(nav).toBeInTheDocument();

    // Step 1 has aria-current="step"
    const step1Circle = nav.querySelector('[aria-current="step"]');
    expect(step1Circle).toBeInTheDocument();
    expect(step1Circle).toHaveTextContent('1');
  });

  it('step indicator shows step 2 after successful generation', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(screen.getByTestId('generated-note')).toBeInTheDocument();
    });

    const nav = screen.getByRole('navigation', { name: /Form steps/i });
    const step2Circle = nav.querySelector('[aria-current="step"]');
    expect(step2Circle).toBeInTheDocument();
    expect(step2Circle).toHaveTextContent('2');
  });

  it('submits modality in formData', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    const modalitySelect = screen.getByRole('combobox', { name: /Modality/i });
    await user.selectOptions(modalitySelect, 'telehealth');

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.get('modality')).toBe('telehealth');
  });

  it('submits duration in formData when provided', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    const durationInput = screen.getByRole('spinbutton', { name: /Duration/i });
    await user.type(durationInput, '45');

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.get('duration')).toBe('45');
  });

  it('omits duration from formData when empty', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    // Leave duration empty
    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    expect(formData.has('duration')).toBe(false);
  });

  it('shows word count instead of character count', () => {
    render(<NoteGenerationForm />);

    // Word count should be shown — "0 words" initially
    expect(screen.getByText('0 words')).toBeInTheDocument();
  });

  it('updates word count as user types', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'hello world');

    expect(screen.getByText('2 words')).toBeInTheDocument();
  });

  it('clears modality and duration on flashnote:logout event', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    // Set modality to telehealth and enter a duration
    const modalitySelect = screen.getByRole('combobox', { name: /Modality/i });
    await user.selectOptions(modalitySelect, 'telehealth');

    const durationInput = screen.getByRole('spinbutton', { name: /Duration/i });
    await user.type(durationInput, '60');

    expect(modalitySelect).toHaveValue('telehealth');
    expect(durationInput).toHaveValue(60);

    // Dispatch logout event
    window.dispatchEvent(new CustomEvent('flashnote:logout'));

    await waitFor(() => {
      expect(modalitySelect).toHaveValue('in_person');
    });

    expect(durationInput).toHaveValue(null);
  });

  it('renders "Additional Context" input that is functional', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    const input = screen.getByRole('textbox', { name: /Additional Context/i });
    await user.type(input, 'test context');
    expect(input).toHaveValue('test context');
  });

  it('submits patientContext in formData from "Additional Context" input', async () => {
    mockGenerateNoteAction.mockResolvedValue(buildSuccessResponse());
    const user = userEvent.setup();

    render(<NoteGenerationForm />);

    await user.type(screen.getByRole('textbox', { name: /Additional Context/i }), '68yo female');
    await user.type(screen.getByRole('textbox', { name: /Session Notes/i }), 'Some notes');
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));

    await waitFor(() => {
      expect(mockGenerateNoteAction).toHaveBeenCalledOnce();
    });

    const formData = mockGenerateNoteAction.mock.calls[0][0];
    // The field name in FormData is still "patientContext" — only the label changed
    expect(formData.get('patientContext')).toBe('68yo female');
  });
});
