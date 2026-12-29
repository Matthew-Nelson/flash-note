import { vi } from 'vitest';

// Import this setup before the form so its dependencies are mocked.
vi.mock('@/actions/patients', () => ({
  searchNotePatients: vi.fn(),
  loadNotePatient: vi.fn(),
  createPatientAction: vi.fn(),
}));

// Mock generateNoteAction — use vi.hoisted for correct hoisting
const mockGenerateNoteAction = vi.hoisted(() =>
  vi.fn<(formData: FormData) => Promise<unknown>>(),
);
const mockSaveNoteAction = vi.hoisted(() =>
  vi.fn<(formData: FormData) => Promise<unknown>>(),
);
vi.mock('@/actions/notes', () => ({
  generateNoteAction: mockGenerateNoteAction,
  saveNoteAction: mockSaveNoteAction,
}));

const mockReportActionFailure = vi.hoisted(() => vi.fn<(error: unknown) => void>());
vi.mock('@/lib/telemetry', () => ({ reportActionFailure: mockReportActionFailure }));

const mockPush = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => '/dashboard/notes/new',
}));

// Mock GeneratedNote child component — it has its own test file
vi.mock('@/components/notes/GeneratedNote', () => ({
  GeneratedNote: ({
    title,
    patient,
    note,
    onSave,
    isSaving,
  }: {
    title: string;
    patient?: { context: string | null } | null;
    note: { content: Array<{ sectionId: string; title: string; content: string }> };
    onSave: (content: Array<{ sectionId: string; title: string; content: string }>) => void;
    isSaving: boolean;
  }) => (
    <div data-testid="generated-note">
      <h2>{title}</h2>
      <p>{patient?.context}</p>
      {note.content[0]?.content}
      <button type="button" disabled={isSaving} onClick={() => onSave(note.content)}>
        Save note
      </button>
    </div>
  ),
}));

// The minimum display time is covered in NoteGenerationForm.timing.test.tsx
vi.mock('@/components/notes/GeneratingNote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/notes/GeneratingNote')>()),
  MIN_SKELETON_MS: 0,
}));

export { mockGenerateNoteAction, mockSaveNoteAction, mockReportActionFailure, mockPush };

export const SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';

export function soapContent(subjective = 'Patient reports pain 5/10.') {
  return [
    { sectionId: '00000000-0000-0000-0000-000000000011', title: 'Subjective', content: subjective },
    { sectionId: '00000000-0000-0000-0000-000000000012', title: 'Objective', content: 'ROM flexion 95 degrees.' },
    { sectionId: '00000000-0000-0000-0000-000000000013', title: 'Assessment', content: 'Progressing toward goals.' },
    { sectionId: '00000000-0000-0000-0000-000000000014', title: 'Plan', content: 'Continue 2x/week.' },
  ];
}

export function buildSuccessResponse(subjective?: string) {
  return {
    success: true as const,
    data: {
      templateId: SOAP_TEMPLATE_ID,
      content: soapContent(subjective),
      draft: { generationId: 'g1', salt: 's1' },
      patientContext: null,
      hallucinationIssues: [],
      metadata: { generationTimeMs: 1000 },
    },
  };
}
