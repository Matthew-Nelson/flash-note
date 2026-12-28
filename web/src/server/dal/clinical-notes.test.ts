import { describe, it, expect } from 'vitest';
import { mockDbQuery, mockClientQuery } from '@/test/dal-helpers';
import {
  createMockNoteRow,
  createMockNoteSection,
} from '@/test/factories/clinical-note-factory';
import type { QueryScope } from '@/lib/types';
import {
  createClinicalNote,
  findClinicalNoteById,
  findClinicalNotesByScope,
  updateClinicalNoteContent,
  updateNoteFromDraft,
  archiveClinicalNote,
  NoteContentSchema,
} from './clinical-notes';

const USER_A = '00000000-0000-0000-0000-0000000000a1';
const NOTE_1 = '00000000-0000-0000-0000-0000000cdcde';
const TEMPLATE = '00000000-0000-0000-0000-000000000001';

const PATIENT_1 = '00000000-0000-0000-0000-0000000abcde';
const userScope: QueryScope = { type: 'user', userId: USER_A };

function mockClient() {
  return { query: mockClientQuery } as never;
}

describe('clinical-notes DAL', () => {
  // ---------------------------------------------------------------------------
  // createClinicalNote
  // ---------------------------------------------------------------------------

  describe('createClinicalNote', () => {
    it('Rule 10: throws when INSERT RETURNING returns no rows', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });

      await expect(
        createClinicalNote(
          mockClient(),
          { userId: USER_A, organizationId: null },
          {
            templateId: TEMPLATE,
            visitDate: '2024-02-29',
            noteType: 'daily_note',
            content: [createMockNoteSection()],
            quickNotes: 'pt c/o knee pain',
          }
        )
      ).rejects.toThrow(/INSERT RETURNING returned no rows/);
    });
  });

  // ---------------------------------------------------------------------------
  // findClinicalNoteById
  // ---------------------------------------------------------------------------

  describe('findClinicalNoteById', () => {
    it('reads on the given client so the read joins its transaction', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });
      await findClinicalNoteById(userScope, NOTE_1, mockClient());
      expect(mockClientQuery).toHaveBeenCalledOnce();
      expect(mockDbQuery).not.toHaveBeenCalled();
    });

    it('returns null when no rows match', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      const result = await findClinicalNoteById(userScope, NOTE_1);
      expect(result).toBeNull();
    });

    it('Rule 3: parses JSONB content via Zod', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          {
            ...createMockNoteRow({
              content: [createMockNoteSection({ content: 'Subjective text.' })],
            }),
            patient_first_name: null,
            patient_last_name: null,
          },
        ],
      });

      const result = await findClinicalNoteById(userScope, NOTE_1);
      expect(result?.content[0].content).toBe('Subjective text.');
    });

    it('parses non-null modality via Zod schema', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          {
            ...createMockNoteRow({ modality: 'telehealth' }),
            patient_first_name: null,
            patient_last_name: null,
          },
        ],
      });

      const result = await findClinicalNoteById(userScope, NOTE_1);
      expect(result?.modality).toBe('telehealth');
    });

    it('leaves null modality unchanged (no Zod parse)', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          {
            ...createMockNoteRow({ modality: null }),
            patient_first_name: null,
            patient_last_name: null,
          },
        ],
      });
      const result = await findClinicalNoteById(userScope, NOTE_1);
      expect(result?.modality).toBeNull();
    });

    it('Rule 3: throws when JSONB content is malformed', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          {
            ...createMockNoteRow({
              content: [{ badField: 'x' }], // missing sectionId, title, content
            }),
            patient_first_name: null,
            patient_last_name: null,
          },
        ],
      });

      await expect(findClinicalNoteById(userScope, NOTE_1)).rejects.toThrow();
    });
  });

  // ---------------------------------------------------------------------------
  // findClinicalNotesByScope
  // ---------------------------------------------------------------------------

  describe('findClinicalNotesByScope', () => {
    it('returns mapped notes + total', async () => {
      mockDbQuery
        .mockResolvedValueOnce({ rows: [{ total: 2 }] })
        .mockResolvedValueOnce({
          rows: [
            {
              ...createMockNoteRow({ id: 'n1' }),
              patient_first_name: 'Jane',
              patient_last_name: 'Doe',
            },
            {
              ...createMockNoteRow({ id: 'n2' }),
              patient_first_name: null,
              patient_last_name: null,
            },
          ],
        });

      const result = await findClinicalNotesByScope(userScope);
      expect(result.total).toBe(2);
      expect(result.notes).toHaveLength(2);
      expect(result.notes[0].patientFirstName).toBe('Jane');
    });

    it('binds the patient and note type filters', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [{ total: 0 }] }).mockResolvedValueOnce({ rows: [] });

      await findClinicalNotesByScope(userScope, { patientId: PATIENT_1, noteType: 'initial_eval' });

      const [, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(params.slice(0, 3)).toEqual([USER_A, PATIENT_1, 'initial_eval']);
    });

    it('handles empty count result defensively', async () => {
      mockDbQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await findClinicalNotesByScope(userScope);
      expect(result.total).toBe(0);
    });
  });

  describe('updateNoteFromDraft', () => {
    it('returns the updated ClinicalNote', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [createMockNoteRow({ id: NOTE_1 })] });

      expect((await updateNoteFromDraft(mockClient(), USER_A, NOTE_1, [], 3)).id).toBe(NOTE_1);
    });

    it('throws when the locked note was not updated', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });
      await expect(updateNoteFromDraft(mockClient(), USER_A, NOTE_1, [], 3)).rejects.toThrow('returned no rows');
    });
  });

  // ---------------------------------------------------------------------------
  // updateClinicalNoteContent
  // ---------------------------------------------------------------------------

  describe('updateClinicalNoteContent', () => {
    it('returns null when UPDATE affects 0 rows (stale updated_at or not found)', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });

      const result = await updateClinicalNoteContent(
        mockClient(),
        userScope,
        NOTE_1,
        [createMockNoteSection()],
        new Date().toISOString()
      );
      expect(result).toBeNull();
    });

    it('returns updated ClinicalNote when successful', async () => {
      mockClientQuery.mockResolvedValueOnce({
        rows: [createMockNoteRow({ id: NOTE_1 })],
      });

      const result = await updateClinicalNoteContent(
        mockClient(),
        userScope,
        NOTE_1,
        [createMockNoteSection()],
        new Date().toISOString()
      );
      expect(result?.id).toBe(NOTE_1);
    });
  });

  // ---------------------------------------------------------------------------
  // archiveClinicalNote
  // ---------------------------------------------------------------------------

  describe('archiveClinicalNote', () => {
    it('returns true on successful archive', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [{ id: NOTE_1 }] });
      expect(await archiveClinicalNote(mockClient(), userScope, NOTE_1)).toBe(true);
    });

    it('returns false when no row affected', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });
      expect(await archiveClinicalNote(mockClient(), userScope, NOTE_1)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // NoteContentSchema export (runtime Zod validator)
  // ---------------------------------------------------------------------------

  describe('NoteContentSchema', () => {
    it('accepts a well-formed content array', () => {
      expect(
        NoteContentSchema.safeParse([createMockNoteSection()]).success
      ).toBe(true);
    });

    it('accepts an empty array (schema has no min length)', () => {
      // NoteContentSchema is z.array(NoteSectionSchema) — no min. Empty OK.
      expect(NoteContentSchema.safeParse([]).success).toBe(true);
    });

    it('rejects a section missing sectionId', () => {
      expect(
        NoteContentSchema.safeParse([{ title: 'x', content: 'y' }]).success
      ).toBe(false);
    });
  });
});
