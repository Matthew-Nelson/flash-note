import { describe, expect, it } from 'vitest';
import type { ClinicalNoteWithPatient } from '@/lib/types';
import { createMockNote, createMockNoteSection } from '@/test/factories/clinical-note-factory';
import { createMockPatient } from '@/test/factories/patient-factory';
import { toNoteListItem, toPatientListItem } from './list-items';

function note(overrides: Partial<ClinicalNoteWithPatient> = {}): ClinicalNoteWithPatient {
  return { ...createMockNote(), patientFirstName: 'Jane', patientLastName: 'Doe', ...overrides };
}

describe('toPatientListItem', () => {
  it('keeps contact details and context off the list', () => {
    const item = toPatientListItem(createMockPatient({
      phone: '555-0100', email: 'jane@example.com', context: 'Post-op TKA',
    }));
    expect(Object.keys(item).sort()).toEqual(['addedOn', 'dateOfBirth', 'firstName', 'id', 'lastName', 'pronoun']);
  });
});

describe('creation dates', () => {
  // A Date formatted in the row uses the browser's zone and mismatches the
  // server's HTML when the two are on different days.
  it('are already text, so server and browser render the same day', () => {
    const createdAt = new Date(2026, 3, 18, 12);
    expect(toPatientListItem(createMockPatient({ createdAt })).addedOn).toBe('Apr 18, 2026');
    expect(toNoteListItem(note({ createdAt })).createdOn).toBe('Apr 18, 2026');
  });
});

describe('toNoteListItem', () => {
  it('keeps the full note, shorthand and context off the list', () => {
    const item = toNoteListItem(note({
      quickNotes: 'private shorthand',
      patientContext: 'private context',
      content: [
        createMockNoteSection({ content: `${'A'.repeat(100)}private tail` }),
        createMockNoteSection({ title: 'Plan', content: 'private plan' }),
      ],
    }));
    expect(JSON.stringify(item)).not.toContain('private');
    expect(item.preview).toBe(`${'A'.repeat(97)}…`);
  });

  it('keeps a short preview whole and tolerates a note without sections', () => {
    expect(toNoteListItem(note({ content: [createMockNoteSection({ content: 'A'.repeat(100) })] })).preview).toBe('A'.repeat(100));
    expect(toNoteListItem(note({ content: [] })).preview).toBe('');
  });

  it.each([
    ['Jane', 'Doe', 'Jane Doe'],
    ['Jane', null, 'Jane'],
    [null, null, null],
  ])('names the patient from %s and %s', (patientFirstName, patientLastName, expected) => {
    expect(toNoteListItem(note({ patientFirstName, patientLastName })).patientName).toBe(expected);
  });
});
