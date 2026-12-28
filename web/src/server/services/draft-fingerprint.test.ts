import { describe, expect, it } from 'vitest';

import { fingerprintDraft, type GeneratedDraft } from './draft-fingerprint';

const draft: GeneratedDraft = {
  noteType: 'daily_note',
  templateId: 'template',
  patientId: null,
  quickNotes: 'Fictional knee pain',
  sections: [{ sectionId: 'a', title: 'Subjective', content: 'One' }, { sectionId: 'b', title: 'Plan', content: 'Two' }],
};
const [subjective, plan] = draft.sections;

describe('fingerprintDraft', () => {
  it('gives the same 32 bytes for the same draft', () => {
    expect(fingerprintDraft('salt', draft)).toHaveLength(32);
    expect(fingerprintDraft('salt', draft)).toEqual(fingerprintDraft('salt', structuredClone(draft)));
  });

  it.each<[string, string, Partial<GeneratedDraft>]>([
    ['salt', 'other', {}],
    ['note type', 'salt', { noteType: 'discharge' }],
    ['template', 'salt', { templateId: 'other' }],
    ['patient', 'salt', { patientId: 'patient' }],
    ['shorthand', 'salt', { quickNotes: 'Fictional hip pain' }],
    ['section text', 'salt', { sections: [subjective, { ...plan, content: 'Three' }] }],
    ['section title', 'salt', { sections: [subjective, { ...plan, title: 'Goals' }] }],
    ['section id', 'salt', { sections: [subjective, { ...plan, sectionId: 'c' }] }],
    ['section order', 'salt', { sections: [plan, subjective] }],
    // The same characters, split differently between two fields.
    ['field boundary', 'salt', { sections: [{ ...subjective, title: 'SubjectiveO', content: 'ne' }, plan] }],
  ])('changes with the %s', (_name, salt, change) => {
    expect(fingerprintDraft(salt, { ...draft, ...change })).not.toEqual(fingerprintDraft('salt', draft));
  });
});
