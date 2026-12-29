import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mockGenerateNoteAction } from '@/test/note-generation-form-setup';
import type { RecorderEvents } from '@/lib/audio/recorder';
import { NoteGenerationForm } from './NoteGenerationForm';

// The form, the control and the dictation are real. Only the microphone and the server are not.
let events: RecorderEvents;
const recorder = { stop: vi.fn(() => Promise.resolve()), discard: vi.fn() };
vi.mock('@/lib/audio/recorder', () => ({
  canRecord: () => true,
  startRecorder: (given: RecorderEvents) => { events = given; return Promise.resolve(recorder); },
}));
const mockFetch = vi.fn<typeof fetch>();

const notes = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /Session Notes/i });
const say = (text: string) => {
  mockFetch.mockResolvedValueOnce(Response.json({ text }));
  events.onFile({ audio: new Blob(['x'], { type: 'audio/webm' }), repeatsPrevious: false });
};
async function start(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Dictate' }));
  await screen.findByRole('button', { name: 'Stop dictation' });
}

describe('NoteGenerationForm dictation', () => {
  beforeEach(() => { vi.stubGlobal('fetch', mockFetch); });

  it('is not offered without a user to record for', () => {
    render(<NoteGenerationForm />);
    expect(screen.queryByRole('button', { name: 'Dictate' })).not.toBeInTheDocument();
  });

  it('adds text at the cursor and leaves the cursor after it', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm dictationUserId="user-1" />);
    await user.type(notes(), 'Pt reports.Plan: HEP');
    notes().setSelectionRange(11, 11);
    for (const text of ['pain 4/10.', 'No swelling.']) {
      await start(user);
      say(text);
      await user.click(screen.getByRole('button', { name: 'Stop dictation' }));
      await waitFor(() => expect(notes().value).toContain(text));
    }
    expect(notes()).toHaveValue('Pt reports. pain 4/10. No swelling. Plan: HEP');
  });

  it('will not generate from half a dictation', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm dictationUserId="user-1" />);
    await user.type(notes(), 'Pt reports pain 5/10');
    await start(user);
    expect(screen.getByRole('button', { name: 'Generate Professional Note' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Link patient' })).toBeDisabled();
    fireEvent.keyDown(notes(), { key: 'Enter', metaKey: true });
    fireEvent.submit(notes().form!);
    expect(mockGenerateNoteAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Cancel dictation' }));
    expect(screen.getByRole('button', { name: 'Generate Professional Note' })).toBeEnabled();
    expect(notes()).toHaveValue('Pt reports pain 5/10');
  });

  it('clears the recording on sign-out, and text still on its way never appears', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm dictationUserId="user-1" />);
    await start(user);
    let reply: (response: Response) => void = () => {};
    mockFetch.mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
    events.onFile({ audio: new Blob(['x']), repeatsPrevious: false });
    await user.click(screen.getByRole('button', { name: 'Stop dictation' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledOnce());

    act(() => { window.dispatchEvent(new CustomEvent('flashnote:logout')); });
    await act(async () => { reply(Response.json({ text: 'private words' })); await Promise.resolve(); });
    expect(notes()).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Dictate' })).not.toBeInTheDocument();
  });

  it('warns before leaving with a recording in progress', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm dictationUserId="user-1" />);
    await start(user);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  it('keeps dictated text that goes over the limit, and says how much to cut', async () => {
    const user = userEvent.setup();
    render(<NoteGenerationForm dictationUserId="user-1" />);
    await start(user);
    say('a'.repeat(5_012));
    await user.click(screen.getByRole('button', { name: 'Stop dictation' }));
    expect(await screen.findByText(/Shorten them by 12 to generate/)).toBeInTheDocument();
    expect(notes().value).toHaveLength(5_012);
    expect(notes()).toBeInvalid();
    await user.click(screen.getByRole('button', { name: 'Generate Professional Note' }));
    expect(mockGenerateNoteAction).not.toHaveBeenCalled();
  });
});
