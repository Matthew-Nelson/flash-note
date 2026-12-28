import { describe, it, expect } from 'vitest';
import { mockDbQuery, mockClientQuery } from '@/test/dal-helpers';
import {
  createMockVersionRow,
  createMockVersionWithSectionRow,
} from '@/test/factories/note-version-factory';
import { createMockNoteSection } from '@/test/factories/clinical-note-factory';
import type { QueryScope } from '@/lib/types';
import {
  createInitialVersions,
  createVersionForSection,
  findVersionsByNoteId,
} from './note-versions';

const USER_A = '00000000-0000-0000-0000-0000000000a1';
const NOTE_1 = '00000000-0000-0000-0000-0000000cdcde';
const SECTION_1 = '00000000-0000-0000-0000-000000000011';

const userScope: QueryScope = { type: 'user', userId: USER_A };

function mockClient() {
  return { query: mockClientQuery } as never;
}

describe('note-versions DAL', () => {
  // ---------------------------------------------------------------------------
  // createInitialVersions
  // ---------------------------------------------------------------------------

  describe('createInitialVersions', () => {
    it('returns empty array when content is empty (no SQL executed)', async () => {
      const result = await createInitialVersions(
        mockClient(),
        NOTE_1,
        [],
        'generated',
        USER_A
      );
      expect(result).toEqual([]);
      expect(mockClientQuery).not.toHaveBeenCalled();
    });

    it('maps returned rows to NoteVersion domain shape', async () => {
      mockClientQuery.mockResolvedValueOnce({
        rows: [
          createMockVersionRow({
            section_id: SECTION_1,
            content: 'Subjective text',
          }),
        ],
      });
      const result = await createInitialVersions(
        mockClient(),
        NOTE_1,
        [createMockNoteSection()],
        'generated',
        USER_A
      );
      expect(result[0].sectionId).toBe(SECTION_1);
      expect(result[0].content).toBe('Subjective text');
      expect(result[0].source).toBe('generated');
    });
  });

  // ---------------------------------------------------------------------------
  // createVersionForSection
  // ---------------------------------------------------------------------------

  describe('createVersionForSection', () => {
    it('Rule 10: throws when INSERT RETURNING returns no rows', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });
      await expect(
        createVersionForSection(
          mockClient(),
          NOTE_1,
          SECTION_1,
          'x',
          'manual',
          USER_A
        )
      ).rejects.toThrow(/INSERT RETURNING returned no rows/);
    });

    it('returns mapped NoteVersion on success', async () => {
      mockClientQuery.mockResolvedValueOnce({
        rows: [
          createMockVersionRow({
            version: 3,
            source: 'manual',
            content: 'new content',
          }),
        ],
      });
      const result = await createVersionForSection(
        mockClient(),
        NOTE_1,
        SECTION_1,
        'new content',
        'manual',
        USER_A
      );
      expect(result.version).toBe(3);
      expect(result.source).toBe('manual');
    });

    it('accepts source = magic_edit (reserved for Phase 6)', async () => {
      mockClientQuery.mockResolvedValueOnce({
        rows: [createMockVersionRow({ source: 'magic_edit' })],
      });
      const result = await createVersionForSection(
        mockClient(),
        NOTE_1,
        SECTION_1,
        'ai-edited',
        'magic_edit',
        USER_A
      );
      expect(result.source).toBe('magic_edit');
    });
  });

  // ---------------------------------------------------------------------------
  // findVersionsByNoteId
  // ---------------------------------------------------------------------------

  describe('findVersionsByNoteId', () => {
    it('maps rows with section_title to NoteVersionWithSection', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [
          createMockVersionWithSectionRow({ section_title: 'Subjective' }),
        ],
      });
      const result = await findVersionsByNoteId(userScope, NOTE_1);
      expect(result[0].sectionTitle).toBe('Subjective');
    });

    it('returns empty array when no rows match', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      const result = await findVersionsByNoteId(userScope, NOTE_1);
      expect(result).toEqual([]);
    });
  });
});
