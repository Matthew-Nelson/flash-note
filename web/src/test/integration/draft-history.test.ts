/**
 * What a generated note leaves behind in PostgreSQL, through the real Server
 * Actions with the mock model. Only the request (cookies, headers) and email
 * are faked.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateNoteResponse } from '@/actions/notes';
import type { NoteSection } from '@/lib/types';
import { withFailingInsert, type TestDbHandle } from '@/test/db-harness';
import { toFormData } from '@/test/form-data';

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => cookieJar.set(name, value),
    delete: (name: string) => cookieJar.delete(name),
  }),
  headers: () => Promise.resolve(new Headers({ 'x-forwarded-for': '203.0.113.9', 'user-agent': 'IntegrationTest/1.0' })),
}));
vi.mock('@/server/services/email', () => ({
  sendPasswordResetEmail: vi.fn(), sendPilotInviteRedeemedEmail: vi.fn(), sendVerificationEmail: vi.fn(),
}));

const password = 'FictionalPassword1';
const SHORTHAND = 'Fictional knee pain improved.\r\nHEP 3x/wk.';
const PLAN_ID = '00000000-0000-0000-0000-000000000014';
const MISSING_ID = '00000000-0000-4000-8000-00000000dead';

describe.skipIf(!process.env.DATABASE_URL_TEST)('generated note history with PostgreSQL', () => {
  let database: TestDbHandle;
  let auth: typeof import('@/actions/auth');
  let notes: typeof import('@/actions/notes');
  let logger: typeof import('@/server/lib/logger').logger;
  let userId: string;
  let users = 0;
  let attempts = 0;

  beforeAll(async () => {
    vi.stubEnv('REGISTRATION_MODE', 'open');
    database = await (await import('@/test/db-harness')).setupTestDb();
    auth = await import('@/actions/auth');
    notes = await import('@/actions/notes');
    ({ logger } = await import('@/server/lib/logger'));
  });

  beforeEach(async () => {
    vi.stubEnv('DEPLOY_VERSION', 'test-build');
    userId = await signUp();
  });

  afterAll(async () => {
    await database?.cleanup();
    if (auth) await (await import('@/server/db')).db.end();
  });

  const rows = async (sql: string, params: unknown[] = []) =>
    (await database.pool.query<Record<string, unknown>>(sql, params)).rows;
  const noteCount = async () => (await rows('SELECT id FROM clinical_notes WHERE user_id = $1', [userId])).length;
  const audits = async (action: string, noteId: string) =>
    (await rows("SELECT id FROM audit_logs WHERE action = $1 AND metadata->>'noteId' = $2", [action, noteId])).length;
  const versionsOf = (noteId: string, sectionId: string) => rows(
    'SELECT version, source, content FROM note_versions WHERE note_id = $1 AND section_id = $2 ORDER BY version', [noteId, sectionId],
  );

  /** Signs up and signs in: the session cookie is left in the jar. */
  async function signUp(): Promise<string> {
    cookieJar.clear();
    const result = await auth.registerAction(toFormData({
      email: `history-${++users}@example.test`, password, confirmPassword: password, acceptedLegalTerms: 'true',
    }));
    if (!result.success) throw new Error(`Expected signup to succeed, got ${result.error}`);
    const { id } = result.data.user;
    await database.pool.query('UPDATE users SET email_verified = true WHERE id = $1', [id]);
    return id;
  }

  async function generate(overrides: Record<string, string> = {}): Promise<GenerateNoteResponse> {
    const result = await notes.generateNoteAction(toFormData({ noteType: 'daily_note', quickNotes: SHORTHAND, ...overrides }));
    if (!result.success) throw new Error(`Expected a draft, got ${result.error}`);
    return result.data;
  }

  const edited = (sections: NoteSection[], plan: string) =>
    sections.map((section) => (section.sectionId === PLAN_ID ? { ...section, content: plan } : section));

  /**
   * The form the browser sends: like the real one, each has a higher attempt number
   * than the last. `draft` overrides replace parts of the AI draft it echoes back.
   */
  function saveForm(
    note: GenerateNoteResponse,
    { content = note.content, draft = {}, fields = {} }:
      { content?: NoteSection[]; draft?: Record<string, unknown>; fields?: Record<string, string> } = {},
  ): FormData {
    return toFormData({
      templateId: note.templateId, noteType: 'daily_note', visitDate: '2026-04-17', quickNotes: SHORTHAND,
      content: JSON.stringify(content),
      attempt: String(++attempts),
      draft: JSON.stringify({ ...note.draft, content: note.content, patientContext: note.patientContext, ...draft }),
      ...fields,
    });
  }

  async function save(...args: Parameters<typeof saveForm>): Promise<string> {
    const saved = await notes.saveNoteAction(saveForm(...args));
    if (!saved.success) throw new Error(`Expected the note to save, got ${saved.error}`);
    return saved.data.id;
  }

  const planOf = (note: GenerateNoteResponse) => {
    const plan = note.content.find((section) => section.sectionId === PLAN_ID);
    if (!plan) throw new Error('Expected a Plan section');
    return plan.content;
  };

  it('keeps the AI text as version 1 and a review edit as version 2', async () => {
    const note = await generate();
    const noteId = await save(note, { content: edited(note.content, 'Reassess next visit.') });

    for (const { sectionId, content } of note.content) {
      expect(await versionsOf(noteId, sectionId)).toEqual([
        { version: 1, source: 'generated', content },
        ...(sectionId === PLAN_ID ? [{ version: 2, source: 'manual', content: 'Reassess next visit.' }] : []),
      ]);
    }
    const [stored] = await rows('SELECT content, model, app_version FROM clinical_notes WHERE id = $1', [noteId]);
    expect(stored).toEqual({
      content: edited(note.content, 'Reassess next visit.'), model: 'mock-gemini', app_version: 'test-build',
    });
  });

  it('keeps only version 1 when nothing was edited', async () => {
    const note = await generate();
    const noteId = await save(note);
    expect(await rows('SELECT version, source FROM note_versions WHERE note_id = $1', [noteId]))
      .toEqual(note.content.map(() => ({ version: 1, source: 'generated' })));
  });

  describe('the context the AI was given', () => {
    async function createPatient(context: string | null): Promise<string> {
      const [patient] = await rows(
        "INSERT INTO patients (user_id, first_name, last_name, context) VALUES ($1, 'Test', 'Fictional', $2) RETURNING id",
        [userId, context],
      );
      return patient?.id as string;
    }
    const contextOf = async (noteId: string) =>
      (await rows('SELECT patient_context FROM clinical_notes WHERE id = $1', [noteId]))[0]?.patient_context;

    it('is saved for a note without a patient', async () => {
      const note = await generate({ patientContext: 'Six weeks post-op' });
      expect(await contextOf(await save(note))).toBe('Six weeks post-op');
    });

    it('is saved as it was at generation when the patient changes before the save', async () => {
      const patientId = await createPatient('First line\nsecond line');
      const note = await generate({ patientId });
      await database.pool.query("UPDATE patients SET context = 'Changed since' WHERE id = $1", [patientId]);
      expect(await contextOf(await save(note, { fields: { patientId } }))).toBe('First line\nsecond line');
    });

    it('is saved when it was typed for a patient who has none', async () => {
      const patientId = await createPatient(null);
      const note = await generate({ patientId, patientContext: 'Six weeks post-op' });
      expect(await contextOf(await save(note, { fields: { patientId } }))).toBe('Six weeks post-op');
    });

    it('is empty when there was none, even if the patient has some by the time of the save', async () => {
      const patientId = await createPatient(null);
      const note = await generate({ patientId });
      await database.pool.query("UPDATE patients SET context = 'Added since' WHERE id = $1", [patientId]);
      expect(await contextOf(await save(note, { fields: { patientId } }))).toBeNull();
    });

    it("cannot be moved to another patient's note", async () => {
      const [patientId, other] = [await createPatient('For one patient'), await createPatient(null)];
      const note = await generate({ patientId });
      expect(await notes.saveNoteAction(saveForm(note, { fields: { patientId: other } })))
        .toEqual({ success: false, error: 'draft_unverified' });
    });
  });

  it('returns the first note when the same draft is saved twice', async () => {
    const note = await generate();
    const content = edited(note.content, 'Reassess next visit.');
    const first = await save(note, { content });
    expect(await save(note, { content })).toBe(first);
    expect(await noteCount()).toBe(1);
    expect(await versionsOf(first, PLAN_ID)).toHaveLength(2);
    expect([await audits('NOTE_SAVED', first), await audits('NOTE_UPDATED', first)]).toEqual([1, 0]);
  });

  it('creates one note from two saves at the same time', async () => {
    const note = await generate();
    const [first, second] = await Promise.all([save(note), save(note)]);
    expect(second).toBe(first);
    expect(await noteCount()).toBe(1);
    expect(await audits('NOTE_SAVED', first)).toBe(1);
  });

  it('adds later edits to the first note when its response was lost', async () => {
    const note = await generate();
    const noteId = await save(note, { content: edited(note.content, 'First edit.') });

    expect(await save(note, { content: edited(note.content, 'Second edit.') })).toBe(noteId);
    // Back to the AI text is an edit too.
    expect(await save(note)).toBe(noteId);

    expect(await versionsOf(noteId, PLAN_ID)).toEqual([
      { version: 1, source: 'generated', content: planOf(note) },
      { version: 2, source: 'manual', content: 'First edit.' },
      { version: 3, source: 'manual', content: 'Second edit.' },
      { version: 4, source: 'manual', content: planOf(note) },
    ]);
    expect(await rows('SELECT content FROM clinical_notes WHERE user_id = $1', [userId])).toEqual([{ content: note.content }]);
    expect([await audits('NOTE_SAVED', noteId), await audits('NOTE_UPDATED', noteId)]).toEqual([1, 2]);
  });

  it('ignores an earlier save that arrives after its retry', async () => {
    const note = await generate();
    const first = saveForm(note);
    const retry = saveForm(note, { content: edited(note.content, 'Corrected: LEFT knee.') });

    const saved = await notes.saveNoteAction(retry);
    expect(saved).toMatchObject({ success: true });
    expect(await notes.saveNoteAction(first)).toEqual(saved);

    const [stored] = await rows('SELECT id, content FROM clinical_notes WHERE user_id = $1', [userId]);
    expect(stored?.content).toEqual(edited(note.content, 'Corrected: LEFT knee.'));
    expect((await versionsOf(stored?.id as string, PLAN_ID)).map((version) => version.content))
      .toEqual([planOf(note), 'Corrected: LEFT knee.']);
    expect(await audits('NOTE_UPDATED', stored?.id as string)).toBe(0);
  });

  it('ignores a held-up save when a newer one went back to the text already stored', async () => {
    const note = await generate();
    const noteId = await save(note);
    const heldUp = saveForm(note, { content: edited(note.content, 'Wrong: RIGHT knee.') });
    expect(await save(note)).toBe(noteId);

    expect(await notes.saveNoteAction(heldUp)).toEqual({ success: true, data: { id: noteId } });
    expect(await rows('SELECT content FROM clinical_notes WHERE id = $1', [noteId])).toEqual([{ content: note.content }]);
    expect(await versionsOf(noteId, PLAN_ID)).toHaveLength(1);
    expect(await audits('NOTE_UPDATED', noteId)).toBe(0);
  });

  it.each(['0', '-1', '1.5', '1001', 'x', ''])('refuses attempt number %j', async (attempt) => {
    expect(await notes.saveNoteAction(saveForm(await generate(), { fields: { attempt } }))).toEqual({
      success: false, error: 'validation_error', fieldErrors: { attempt: ['Validation failed'] },
    });
    expect(await noteCount()).toBe(0);
  });

  it('saves a note whose shorthand and context hold characters PostgreSQL cannot store', async () => {
    const quickNotes = 'Fictional\u0000 knee pain \ud800improved.';
    const note = await generate({ quickNotes, patientContext: 'Six\u0000 weeks \ud800post-op' });
    expect(note.patientContext).toBe('Six weeks \ufffdpost-op');
    const noteId = await save(note, { fields: { quickNotes } });
    expect(await rows('SELECT quick_notes, patient_context FROM clinical_notes WHERE id = $1', [noteId]))
      .toEqual([{ quick_notes: 'Fictional knee pain \ufffdimproved.', patient_context: 'Six weeks \ufffdpost-op' }]);
  });

  it('refuses different text once the note was edited elsewhere, and still recognises the same text', async () => {
    const note = await generate();
    const noteId = await save(note);
    const [stored] = await rows('SELECT updated_at FROM clinical_notes WHERE id = $1', [noteId]);
    expect(await notes.updateNoteSectionsAction(toFormData({
      noteId, expectedUpdatedAt: (stored?.updated_at as Date).toISOString(), sections: JSON.stringify({ [PLAN_ID]: 'Edited elsewhere.' }),
    }))).toMatchObject({ success: true });

    expect(await notes.saveNoteAction(saveForm(note, { content: edited(note.content, 'Late edit.') })))
      .toEqual({ success: false, error: 'draft_conflict' });
    const updatedAt = () => rows('SELECT updated_at FROM clinical_notes WHERE id = $1', [noteId]);
    const before = await updatedAt();
    expect(await save(note)).toBe(noteId);
    // Unchanged, so an edit open in another tab can still be saved.
    expect(await updatedAt()).toEqual(before);
    expect((await versionsOf(noteId, PLAN_ID)).map((version) => version.content)).toEqual([planOf(note), 'Edited elsewhere.']);
    expect(await noteCount()).toBe(1);
  });

  it('refuses any repeated save once the note was archived', async () => {
    const note = await generate();
    const noteId = await save(note);
    expect(await notes.archiveNoteAction(noteId)).toEqual({ success: true });

    // Its page can no longer be opened, so the same text must not count as saved either.
    expect(await notes.saveNoteAction(saveForm(note))).toEqual({ success: false, error: 'draft_conflict' });
    expect(await notes.saveNoteAction(saveForm(note, { content: edited(note.content, 'Late edit.') })))
      .toEqual({ success: false, error: 'draft_conflict' });
    expect(await noteCount()).toBe(1);
    expect(await versionsOf(noteId, PLAN_ID)).toHaveLength(1);
  });

  it.each<[string, (note: GenerateNoteResponse) => Parameters<typeof saveForm>[1]]>([
    ['the AI text was changed', (note) => ({ draft: { content: edited(note.content, 'Not what the AI wrote.') } })],
    ['the shorthand was changed', () => ({ fields: { quickNotes: 'Different fictional shorthand.' } })],
    ['the context was changed', () => ({ draft: { patientContext: 'Never given to the AI.' } })],
    ['the note type was changed', () => ({ fields: { noteType: 'discharge' } })],
    ['the salt is wrong', () => ({ draft: { salt: 'wrong' } })],
    ['the generation does not exist', () => ({ draft: { generationId: MISSING_ID } })],
    ['a section is missing', (note) => ({ content: note.content.slice(1) })],
    ['a section is not in the draft', (note) => ({
      content: note.content.map((section, i) => (i === 0 ? { ...section, sectionId: MISSING_ID } : section)),
    })],
    ['the sections are in another order', (note) => ({ content: note.content.toReversed() })],
  ])('refuses the save when %s, and logs nothing from the note', async (_name, change) => {
    const note = await generate();
    const log = vi.spyOn(logger, 'error');
    expect(await notes.saveNoteAction(saveForm(note, change(note)))).toEqual({ success: false, error: 'draft_unverified' });
    expect(await noteCount()).toBe(0);

    expect(log).toHaveBeenCalledExactlyOnceWith(
      { source: 'action_save_note', errorType: 'draft_unverified', userId, generationId: expect.any(String) as string },
      expect.any(String),
    );
    expect(await save(note)).toEqual(expect.any(String));
  });

  it("refuses a draft that was generated by another user, and leaves it to its owner", async () => {
    const owner = { userId, session: new Map(cookieJar) };
    const note = await generate();
    userId = await signUp();
    expect(await notes.saveNoteAction(saveForm(note))).toEqual({ success: false, error: 'draft_unverified' });
    expect(await noteCount()).toBe(0);

    owner.session.forEach((value, name) => cookieJar.set(name, value));
    const noteId = await save(note);
    expect(await rows('SELECT user_id FROM clinical_notes WHERE id = $1', [noteId])).toEqual([{ user_id: owner.userId }]);
  });

  it('refuses a save that names no draft', async () => {
    const form = saveForm(await generate());
    form.delete('draft');
    expect(await notes.saveNoteAction(form)).toEqual({
      success: false, error: 'validation_error', fieldErrors: { draft: ['Validation failed'] },
    });
    expect(await noteCount()).toBe(0);
  });

  it('fails the generation when its fingerprint cannot be stored', async () => {
    await withFailingInsert(database.pool, 'note_generations', 'true', async () => {
      expect(await notes.generateNoteAction(toFormData({ noteType: 'daily_note', quickNotes: SHORTHAND })))
        .toEqual({ success: false, error: 'internal_error' });
    });
    expect(await rows("SELECT status FROM audit_logs WHERE action = 'NOTE_GENERATED' AND user_id = $1", [userId]))
      .toEqual([{ status: 'FAILURE' }]);
  });

  it('saves nothing when the save cannot be audited, and the draft can be saved again', async () => {
    const note = await generate();
    await withFailingInsert(database.pool, 'audit_logs', "NEW.action = 'NOTE_SAVED'", async () => {
      expect(await notes.saveNoteAction(saveForm(note))).toEqual({ success: false, error: 'internal_error' });
    });
    expect(await noteCount()).toBe(0);

    const noteId = await save(note);
    await withFailingInsert(database.pool, 'audit_logs', "NEW.action = 'NOTE_UPDATED'", async () => {
      expect(await notes.saveNoteAction(saveForm(note, { content: edited(note.content, 'Late edit.') })))
        .toEqual({ success: false, error: 'internal_error' });
    });
    expect(await versionsOf(noteId, PLAN_ID)).toHaveLength(1);
  });

  it('settles a repeated save, a section edit and an archive of one note without a deadlock', async () => {
    for (let round = 0; round < 10; round++) {
      const note = await generate();
      const noteId = await save(note);
      const [stored] = await rows('SELECT updated_at FROM clinical_notes WHERE id = $1', [noteId]);
      const results = await Promise.all([
        notes.saveNoteAction(saveForm(note, { content: edited(note.content, 'Saved again.') })),
        notes.updateNoteSectionsAction(toFormData({
          noteId, expectedUpdatedAt: (stored?.updated_at as Date).toISOString(), sections: JSON.stringify({ [PLAN_ID]: 'Edited elsewhere.' }),
        })),
        notes.archiveNoteAction(noteId),
      ]);
      for (const result of results) {
        if (!result.success) expect(['draft_conflict', 'conflict', 'note_not_found']).toContain(result.error);
      }
      // The current text always matches the newest version, whichever writes won.
      const [current] = await rows('SELECT content FROM clinical_notes WHERE id = $1', [noteId]);
      expect((current?.content as NoteSection[]).find((section) => section.sectionId === PLAN_ID)?.content)
        .toBe((await versionsOf(noteId, PLAN_ID)).at(-1)?.content);
    }
  });

  it('stores no text for an unsaved draft, and nothing it could be guessed from', async () => {
    const note = await generate();
    const [row] = await rows('SELECT * FROM note_generations WHERE user_id = $1', [userId]);
    expect(row).toEqual({
      id: note.draft.generationId, user_id: userId, digest: expect.any(Buffer) as Buffer,
      model: 'mock-gemini', app_version: 'test-build', created_at: expect.any(Date) as Date,
    });
    expect((await rows('SELECT action, metadata FROM audit_logs WHERE user_id = $1', [userId])).map((r) => JSON.stringify(r)).join())
      .not.toContain(note.draft.salt);
  });

  it('lets a fingerprint be deleted only while no note uses it, and never changed', async () => {
    const [unsaved, used] = [await generate(), await generate()];
    await save(used);
    const remove = (id: string) => database.pool.query('DELETE FROM note_generations WHERE id = $1', [id]);

    await expect(database.pool.query("UPDATE note_generations SET model = 'other' WHERE id = $1", [used.draft.generationId]))
      .rejects.toThrow('note_generations rows cannot be modified');
    await expect(remove(used.draft.generationId)).rejects.toMatchObject({ code: '23503' });
    expect((await remove(unsaved.draft.generationId)).rowCount).toBe(1);
    expect(await notes.saveNoteAction(saveForm(unsaved))).toEqual({ success: false, error: 'draft_unverified' });
  });
});
