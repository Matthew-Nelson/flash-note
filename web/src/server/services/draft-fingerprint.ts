import 'server-only';

import { createHash } from 'node:crypto';

import type { NoteSection, NoteType } from '@/lib/types';

/** Everything a saved note presents as the AI's text or as what it was given. */
export interface GeneratedDraft {
  noteType: NoteType;
  templateId: string;
  patientId: string | null;
  quickNotes: string;
  patientContext: string | null;
  sections: NoteSection[];
}

/** An array, so that no two drafts can serialise to the same string. */
export function fingerprintDraft(salt: string, draft: GeneratedDraft): Buffer {
  const serialised = JSON.stringify([
    salt,
    draft.noteType,
    draft.templateId,
    draft.patientId,
    draft.quickNotes,
    draft.patientContext,
    draft.sections.map((section) => [section.sectionId, section.title, section.content]),
  ]);
  return createHash('sha256').update(serialised).digest();
}
