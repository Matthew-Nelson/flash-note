/**
 * The patient, note and version queries against PostgreSQL: who can reach a
 * record, what archiving hides, and what lists and searches return.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestDbHandle } from '@/test/db-harness';
import type { NoteSection, QueryScope } from '@/lib/types';
import type { CreateClinicalNoteInput } from '@/server/dal/clinical-notes';

const TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';
const SUBJECTIVE_ID = '00000000-0000-0000-0000-000000000011';
const OBJECTIVE_ID = '00000000-0000-0000-0000-000000000012';

const section = (content: string, sectionId = SUBJECTIVE_ID, title = 'Subjective'): NoteSection =>
  ({ sectionId, title, content });
const userScope = (userId: string): QueryScope => ({ type: 'user', userId });
const orgScope = (organizationId: string): QueryScope => ({ type: 'organization', organizationId });

describe.skipIf(!process.env.DATABASE_URL_TEST)('PHI data access with PostgreSQL', () => {
  let database: TestDbHandle;
  let patients: typeof import('@/server/dal/patients');
  let notes: typeof import('@/server/dal/clinical-notes');
  let versions: typeof import('@/server/dal/note-versions');
  let withTransaction: typeof import('@/server/db/transaction').withTransaction;

  beforeAll(async () => {
    database = await (await import('@/test/db-harness')).setupTestDb();
    patients = await import('@/server/dal/patients');
    notes = await import('@/server/dal/clinical-notes');
    versions = await import('@/server/dal/note-versions');
    ({ withTransaction } = await import('@/server/db/transaction'));
  });

  afterAll(async () => {
    await database?.cleanup();
    if (patients) await (await import('@/server/db')).db.end();
  });

  async function insert(sql: string, params: unknown[]): Promise<string> {
    const { rows: [row] } = await database.pool.query<{ id: string }>(`${sql} RETURNING id`, params);
    if (!row) throw new Error('Expected a row');
    return row.id;
  }

  // Every test makes its own accounts, so no test can see another's records.
  async function account(): Promise<{ userId: string; organizationId: string }> {
    const organizationId = await insert('INSERT INTO organizations (name, max_seats) VALUES ($1, 5)', ['Fictional Clinic']);
    const userId = await insert(
      "INSERT INTO users (email, password_hash, organization_id) VALUES ($1, 'unusable', $2)",
      [`${randomUUID()}@example.test`, organizationId],
    );
    return { userId, organizationId };
  }

  const patient = (
    owner: { userId: string; organizationId: string | null },
    firstName = 'Sam',
    lastName = 'Sample',
  ) => patients.createPatient(owner, { firstName, lastName });

  const note = (
    owner: { userId: string; organizationId: string | null },
    input: Partial<CreateClinicalNoteInput> = {},
  ) => withTransaction((client) => notes.createClinicalNote(client, owner, {
    templateId: TEMPLATE_ID,
    visitDate: '2026-04-17',
    noteType: 'daily_note',
    content: [section('Fictional text.')],
    quickNotes: 'fictional shorthand',
    ...input,
  }));

  const generation = (userId: string) => insert(
    "INSERT INTO note_generations (user_id, digest, model, app_version) VALUES ($1, $2, 'mock', 'test')",
    [userId, Buffer.alloc(32)],
  );

  async function stored(table: 'patients' | 'clinical_notes', id: string) {
    const { rows } = await database.pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    return rows[0] as Record<string, unknown>;
  }

  async function records() {
    const owner = await account();
    const own = await patient(owner);
    const generationId = await generation(owner.userId);
    const saved = await note(owner, {
      patientId: own.id,
      generation: { id: generationId, model: 'mock', appVersion: 'test', saveAttempt: 1 },
    });
    await withTransaction((client) =>
      versions.createInitialVersions(client, saved.id, saved.content, 'generated', owner.userId));
    return { owner, patientId: own.id, note: saved, generationId };
  }

  type Records = Awaited<ReturnType<typeof records>>;

  /** `nothing` is what a caller who may not reach the record gets back. */
  const scoped: {
    name: string;
    run: (scope: QueryScope, target: Records) => Promise<unknown>;
    nothing: unknown;
  }[] = [
    { name: 'findPatientById', run: (s, t) => patients.findPatientById(s, t.patientId), nothing: null },
    { name: 'findPatientsByScope', run: (s) => patients.findPatientsByScope(s), nothing: { patients: [], total: 0 } },
    { name: 'updatePatient', run: (s, t) => patients.updatePatient(s, t.patientId, { context: 'Changed' }), nothing: null },
    { name: 'updatePatient without fields', run: (s, t) => patients.updatePatient(s, t.patientId, {}), nothing: null },
    { name: 'archivePatient', run: (s, t) => patients.archivePatient(s, t.patientId), nothing: false },
    { name: 'findClinicalNoteById', run: (s, t) => notes.findClinicalNoteById(s, t.note.id), nothing: null },
    { name: 'findClinicalNotesByScope', run: (s) => notes.findClinicalNotesByScope(s), nothing: { notes: [], total: 0 } },
    {
      name: 'updateClinicalNoteContent',
      run: (s, t) => withTransaction((client) =>
        notes.updateClinicalNoteContent(client, s, t.note.id, [section('Changed')], t.note.updatedAt)),
      nothing: null,
    },
    {
      name: 'archiveClinicalNote',
      run: (s, t) => withTransaction((client) => notes.archiveClinicalNote(client, s, t.note.id)),
      nothing: false,
    },
  ];

  describe.each(scoped)('$name', ({ run, nothing }) => {
    it.each(['user', 'organization'] as const)('reaches a record only inside its %s scope', async (type) => {
      const target = await records();
      const stranger = await account();
      const scopeOf = (who: { userId: string; organizationId: string }) =>
        type === 'user' ? userScope(who.userId) : orgScope(who.organizationId);
      const before = [await stored('patients', target.patientId), await stored('clinical_notes', target.note.id)];

      expect(await run(scopeOf(stranger), target)).toEqual(nothing);
      expect([await stored('patients', target.patientId), await stored('clinical_notes', target.note.id)])
        .toEqual(before);
      // The same call by the owner does reach it, so the refusal above is the scope's.
      expect(await run(scopeOf(target.owner), target)).not.toEqual(nothing);
    });

    it('does not reach an archived record', async () => {
      const target = await records();
      await database.pool.query('UPDATE patients SET archived_at = NOW() WHERE id = $1', [target.patientId]);
      await database.pool.query('UPDATE clinical_notes SET archived_at = NOW() WHERE id = $1', [target.note.id]);
      const { rows: [at] } = await database.pool.query<{ updated_at: Date }>(
        'SELECT updated_at FROM clinical_notes WHERE id = $1', [target.note.id],
      );
      if (!at) throw new Error('Expected the note');
      // A current token, so that only the archived filter can refuse the edit.
      target.note.updatedAt = at.updated_at;
      const before = [await stored('patients', target.patientId), await stored('clinical_notes', target.note.id)];

      expect(await run(userScope(target.owner.userId), target)).toEqual(nothing);
      expect([await stored('patients', target.patientId), await stored('clinical_notes', target.note.id)])
        .toEqual(before);
    });
  });

  it('lets only its author lock or rewrite a saved draft', async () => {
    const target = await records();
    const stranger = await account();
    const lock = (userId: string) =>
      withTransaction((client) => notes.lockClinicalNoteByGeneration(client, userId, target.generationId));
    const rewrite = (userId: string) => withTransaction((client) =>
      notes.updateNoteFromDraft(client, userId, target.note.id, [section('Rewritten.')], 2));

    expect(await lock(stranger.userId)).toBeNull();
    await expect(rewrite(stranger.userId)).rejects.toThrow('returned no rows');
    expect(await stored('clinical_notes', target.note.id)).toMatchObject({ content: target.note.content, save_attempt: 1 });

    expect(await lock(target.owner.userId)).toMatchObject({ id: target.note.id, saveAttempt: 1 });
    expect(await rewrite(target.owner.userId)).toMatchObject({ content: [section('Rewritten.')] });
    expect(await stored('clinical_notes', target.note.id)).toMatchObject({ save_attempt: 2 });
  });

  it('does not rewrite an archived note from its draft, but still finds it by that draft', async () => {
    const target = await records();
    await withTransaction((client) =>
      notes.archiveClinicalNote(client, userScope(target.owner.userId), target.note.id));

    await expect(withTransaction((client) =>
      notes.updateNoteFromDraft(client, target.owner.userId, target.note.id, [section('Rewritten.')], 2),
    )).rejects.toThrow('returned no rows');
    expect(await withTransaction((client) =>
      notes.lockClinicalNoteByGeneration(client, target.owner.userId, target.generationId),
    )).toMatchObject({ id: target.note.id, archivedAt: expect.any(Date) });
  });

  it('stores every patient field, and null for those left out', async () => {
    const owner = await account();
    const fields = {
      firstName: 'Sam', lastName: 'Sample', dateOfBirth: '1980-02-29', pronoun: 'they/them' as const,
      phone: '555-0100', email: 'sam@example.test', context: 'Fictional context',
    };
    const full = await patients.createPatient(owner, fields);
    expect(await patients.findPatientById(userScope(owner.userId), full.id))
      .toMatchObject({ ...fields, userId: owner.userId, organizationId: owner.organizationId });

    const bare = await patient({ userId: owner.userId, organizationId: null }, 'Bo', 'Bare');
    expect(await patients.findPatientById(userScope(owner.userId), bare.id)).toMatchObject({
      organizationId: null, dateOfBirth: null, pronoun: null, phone: null, email: null, context: null,
    });
  });

  it('changes only the patient fields it is given, and null clears one', async () => {
    const owner = await account();
    const scope = userScope(owner.userId);
    const fields = {
      firstName: 'Sam', lastName: 'Sample', dateOfBirth: '1980-02-29', pronoun: 'they/them' as const,
      phone: '555-0100', email: 'sam@example.test', context: 'Fictional context',
    };
    const { id } = await patients.createPatient(owner, fields);

    await patients.updatePatient(scope, id, { context: null, firstName: 'Alex' });
    expect(await patients.findPatientById(scope, id))
      .toMatchObject({ ...fields, firstName: 'Alex', context: null });

    const replaced = {
      firstName: 'Kit', lastName: 'Kind', dateOfBirth: '1990-01-31', pronoun: 'she/her' as const,
      phone: '555-0199', email: 'kit@example.test', context: 'New context',
    };
    expect(await patients.updatePatient(scope, id, replaced)).toMatchObject(replaced);
    expect(await patients.updatePatient(scope, id, {})).toMatchObject(replaced);
  });

  it('stores every note field, and null for those left out', async () => {
    const owner = await account();
    const own = await patient(owner, 'Jane', 'Fiction');
    const fields = {
      patientId: own.id, visitDate: '2024-02-29', noteType: 'progress_note' as const,
      content: [section('Stored.')], quickNotes: 'stored shorthand', patientContext: 'As generated',
      modality: 'telehealth' as const, durationMinutes: 45, generationTimeMs: 1200,
    };
    const full = await note(owner, fields);
    expect(await notes.findClinicalNoteById(userScope(owner.userId), full.id)).toMatchObject({
      ...fields, userId: owner.userId, organizationId: owner.organizationId,
      patientFirstName: 'Jane', patientLastName: 'Fiction',
    });

    const bare = await note({ userId: owner.userId, organizationId: null });
    expect(await notes.findClinicalNoteById(userScope(owner.userId), bare.id)).toMatchObject({
      organizationId: null, patientId: null, patientContext: null, modality: null,
      durationMinutes: null, generationTimeMs: null, generationId: null,
      patientFirstName: null, patientLastName: null,
    });
  });

  it('reads and writes inside the caller\'s transaction', async () => {
    const target = await records();
    const scope = userScope(target.owner.userId);
    const before = [await stored('patients', target.patientId), await stored('clinical_notes', target.note.id)];
    const abandoned = new Error('abandoned');
    let createdId = '';

    await expect(withTransaction(async (client) => {
      createdId = (await patients.createPatient(target.owner, { firstName: 'Gone', lastName: 'Soon' }, client)).id;
      expect(await patients.findPatientById(scope, createdId, client)).not.toBeNull();
      await patients.updatePatient(scope, target.patientId, { context: 'Uncommitted' }, client);
      await patients.archivePatient(scope, target.patientId, client);
      await notes.updateClinicalNoteContent(client, scope, target.note.id, [section('Uncommitted')], target.note.updatedAt);
      expect(await notes.findClinicalNoteById(scope, target.note.id, client))
        .toMatchObject({ content: [section('Uncommitted')] });
      await notes.archiveClinicalNote(client, scope, target.note.id);
      throw abandoned;
    })).rejects.toBe(abandoned);

    expect(await stored('patients', createdId)).toBeUndefined();
    expect([await stored('patients', target.patientId), await stored('clinical_notes', target.note.id)])
      .toEqual(before);
  });

  describe('patient list', () => {
    let scope: QueryScope;

    beforeAll(async () => {
      const owner = await account();
      scope = userScope(owner.userId);
      for (const [firstName, lastName] of [
        ['Ann', 'Lee'], ['Bo', 'Annand'], ['Cy', '100%'], ['Cy', '100x'],
        ['Di', 'a_b'], ['Di', 'axb'], ['Ed', 'back\\slash'],
      ] as const) {
        await patient(owner, firstName, lastName);
      }
    });

    it.each([
      ['a first or last name in any case', 'ANN', ['Annand', 'Lee']],
      ['first and last name together', 'ann le', ['Lee']],
      ['a term with spaces around it', '  lee  ', ['Lee']],
      ['a percent sign as itself', '0%', ['100%']],
      ['an underscore as itself', 'a_b', ['a_b']],
      ['a backslash as itself', 'k\\s', ['back\\slash']],
    ])('matches %s', async (_label, search, lastNames) => {
      const result = await patients.findPatientsByScope(scope, { search });
      expect(result.patients.map((p) => p.lastName)).toEqual(lastNames);
      expect(result.total).toBe(lastNames.length);
    });

    it('lists everyone for a blank term', async () => {
      expect((await patients.findPatientsByScope(scope, { search: '   ' })).total).toBe(7);
    });

    it('sorts by last name, then first name, and pages in that order', async () => {
      const owner = await account();
      for (const [firstName, lastName] of [['Bob', 'Cole'], ['Amy', 'Cole'], ['Zed', 'Abel']] as const) {
        await patient(owner, firstName, lastName);
      }
      const names = async (input: { limit?: number; offset?: number }) =>
        (await patients.findPatientsByScope(userScope(owner.userId), input)).patients.map((p) => p.firstName);

      expect(await names({})).toEqual(['Zed', 'Amy', 'Bob']);
      expect(await names({ limit: 1, offset: 1 })).toEqual(['Amy']);
    });
  });

  describe('note list', () => {
    let owner: { userId: string; organizationId: string };
    let patientId: string;

    beforeAll(async () => {
      owner = await account();
      patientId = (await patient(owner)).id;
      await note(owner, { quickNotes: 'first: hamstring', content: [section('Plain.')] });
      await note(owner, { quickNotes: 'second', content: [section('Knee 100% better_now')], patientId });
      await note(owner, {
        quickNotes: 'third', noteType: 'initial_eval',
        content: [section('Plain.'), section('Back\\slash 100x betterXnow', OBJECTIVE_ID, 'Assessment')],
      });
    });

    const found = async (filters: Parameters<typeof notes.findClinicalNotesByScope>[1]) => {
      const result = await notes.findClinicalNotesByScope(userScope(owner.userId), filters);
      expect(result.total).toBe(result.notes.length);
      return result.notes.map((n) => n.quickNotes.split(':')[0]);
    };

    it.each([
      ['shorthand', 'hamstring', ['first']],
      ['the text of any section', 'slash', ['third']],
      ['a term with spaces around it, in any case', '  KNEE ', ['second']],
      ['a percent sign as itself', '100%', ['second']],
      ['an underscore as itself', 'better_', ['second']],
      ['a backslash as itself', 'k\\s', ['third']],
      ['no section title', 'assessment', []],
      ['no section title of the first section', 'subjective', []],
      ['no key of the stored content', 'sectionId', []],
      ['no section ID', OBJECTIVE_ID, []],
    ])('searches %s', async (_label, search, expected) => {
      expect(await found({ search })).toEqual(expected);
    });

    it('lists newest first, and everything for a blank term', async () => {
      expect(await found({ search: '   ' })).toEqual(['third', 'second', 'first']);
    });

    it('filters by patient and by note type', async () => {
      expect(await found({ patientId })).toEqual(['second']);
      expect(await found({ noteType: 'initial_eval' })).toEqual(['third']);
      expect(await found({ noteType: 'initial_eval', search: 'knee' })).toEqual([]);
    });

    it('pages newest first and reports the total of all matches', async () => {
      const result = await notes.findClinicalNotesByScope(userScope(owner.userId), { limit: 1, offset: 1 });
      expect(result).toMatchObject({ total: 3, notes: [{ quickNotes: 'second' }] });
    });

    it('still searches when a stored note has content that is not a list', async () => {
      const other = await account();
      await note(other, { quickNotes: 'hamstring' });
      await database.pool.query(
        `INSERT INTO clinical_notes (user_id, template_id, note_type, content, quick_notes)
         VALUES ($1, $2, 'daily_note', '{"content": "malformed"}'::jsonb, 'unrelated')`,
        [other.userId, TEMPLATE_ID],
      );

      expect(await notes.findClinicalNotesByScope(userScope(other.userId), { search: 'hamstring' }))
        .toMatchObject({ total: 1 });
    });
  });

  it.each(['patients', 'notes'] as const)('returns between 1 and 100 %s, 50 unless asked', async (list) => {
    const owner = await account();
    await database.pool.query(
      list === 'patients'
        ? `INSERT INTO patients (user_id, first_name, last_name)
           SELECT $1, 'Sam', 'Number' || n FROM generate_series(1, 101) AS n`
        : `INSERT INTO clinical_notes (user_id, template_id, note_type, content, quick_notes)
           SELECT $1, '${TEMPLATE_ID}', 'daily_note', '[]'::jsonb, 'number ' || n FROM generate_series(1, 101) AS n`,
      [owner.userId],
    );
    const page = async (input: { limit?: number; offset?: number }) => {
      const scope = userScope(owner.userId);
      if (list === 'patients') {
        const result = await patients.findPatientsByScope(scope, input);
        return [result.patients.length, result.total];
      }
      const result = await notes.findClinicalNotesByScope(scope, input);
      return [result.notes.length, result.total];
    };

    expect(await page({})).toEqual([50, 101]);
    expect(await page({ limit: 999 })).toEqual([100, 101]);
    expect(await page({ limit: 0 })).toEqual([1, 101]);
    expect(await page({ offset: -5 })).toEqual([50, 101]);
    expect(await page({ offset: 100 })).toEqual([1, 101]);
  });

  describe('recent work', () => {
    const at = (day: number) => `2026-03-${String(day).padStart(2, '0')}T12:00:00Z`;

    const patientAt = (userId: string, name: string, day: number, archived = false) => insert(
      `INSERT INTO patients (user_id, first_name, last_name, updated_at, archived_at)
       VALUES ($1, $2, 'Fiction', $3, $4)`,
      [userId, name, at(day), archived ? at(day) : null],
    );
    const noteAt = (userId: string, patientId: string | null, day: number, archived = false) => insert(
      `INSERT INTO clinical_notes (user_id, patient_id, template_id, note_type, content, quick_notes, updated_at, archived_at)
       VALUES ($1, $2, $3, 'daily_note', '[]'::jsonb, 'fictional', $4, $5)`,
      [userId, patientId, TEMPLATE_ID, at(day), archived ? at(day) : null],
    );

    it("holds only the account's own unarchived records and names", async () => {
      const owner = await account();
      const other = await account();
      const own = await patientAt(owner.userId, 'Own', 1);
      const gone = await patientAt(owner.userId, 'Gone', 2, true);
      const foreign = await patientAt(other.userId, 'Foreign', 3);
      const linked = await noteAt(owner.userId, own, 4);
      const toGone = await noteAt(owner.userId, gone, 5);
      const toForeign = await noteAt(owner.userId, foreign, 6);
      await noteAt(owner.userId, own, 20, true);
      await noteAt(other.userId, foreign, 21);
      // Another account's note must not count as activity on this patient.
      await noteAt(other.userId, own, 22);

      const work = await notes.findRecentWork(owner.userId);

      expect(work.notes.map((n) => [n.id, n.patientId, n.patientName])).toEqual([
        [toForeign, null, null],
        [toGone, null, null],
        [linked, own, 'Own Fiction'],
      ]);
      expect(work.patients).toEqual([{ id: own, name: 'Own Fiction', lastActivity: new Date(at(4)) }]);
    });

    it('returns the five most recently active of each', async () => {
      const owner = await account();
      const patientIds: string[] = [];
      for (let day = 1; day <= 6; day++) patientIds.push(await patientAt(owner.userId, `P${day}`, day));
      const noteIds: string[] = [];
      // A note on the oldest patient makes that patient the most recently active.
      for (let day = 10; day <= 15; day++) {
        noteIds.push(await noteAt(owner.userId, day === 15 ? patientIds[0] : null, day));
      }

      const work = await notes.findRecentWork(owner.userId);

      expect(work.notes.map((n) => n.id)).toEqual(noteIds.slice(1).reverse());
      expect(work.patients.map((p) => p.id)).toEqual([0, 5, 4, 3, 2].map((i) => patientIds[i]));
    });
  });

  describe('note versions', () => {
    it('numbers each section of each note from 1 and lists the newest first', async () => {
      const owner = await account();
      const content = [section('First subjective'), section('First objective', OBJECTIVE_ID, 'Objective')];
      const saved = await note(owner, { content });
      const untouched = await note(owner);

      await withTransaction(async (client) => {
        await versions.createInitialVersions(client, saved.id, content, 'generated', owner.userId, true);
        await versions.createInitialVersions(client, untouched.id, untouched.content, 'manual', owner.userId);
        await versions.createVersionForSection(client, saved.id, SUBJECTIVE_ID, 'Second', 'manual', owner.userId, true);
        await versions.createVersionForSection(client, saved.id, SUBJECTIVE_ID, 'Third', 'magic_edit', owner.userId);
        await versions.createVersionForSection(client, saved.id, OBJECTIVE_ID, 'Second objective', 'manual', owner.userId);
        await versions.createVersionForSection(client, untouched.id, SUBJECTIVE_ID, 'Its second', 'manual', owner.userId);
      });

      const history = await versions.findVersionsByNoteId(userScope(owner.userId), saved.id);
      expect(history.map((v) => [v.sectionTitle, v.version, v.content, v.source])).toEqual([
        ['Subjective', 3, 'Third', 'magic_edit'],
        ['Subjective', 2, 'Second', 'manual'],
        ['Subjective', 1, 'First subjective', 'generated'],
        ['Objective', 2, 'Second objective', 'manual'],
        ['Objective', 1, 'First objective', 'generated'],
      ]);
      expect(history.map((v) => [v.noteId, v.createdBy])).toEqual(history.map(() => [saved.id, owner.userId]));
      expect(await versions.findVersionsByNoteId(userScope(owner.userId), untouched.id))
        .toMatchObject([{ version: 2 }, { version: 1, source: 'manual' }]);

      const texts = await withTransaction((client) => versions.findVersionTexts(client, owner.userId, saved.id));
      expect(texts.filter((t) => t.sectionId === SUBJECTIVE_ID).map((t) => [t.content, t.fromReview])).toEqual([
        ['First subjective', true], ['Second', true], ['Third', false],
      ]);
    });

    it.each(['user', 'organization'] as const)('shows history only inside the note\'s %s scope', async (type) => {
      const target = await records();
      const stranger = await account();
      const scopeOf = (who: { userId: string; organizationId: string }) =>
        type === 'user' ? userScope(who.userId) : orgScope(who.organizationId);

      expect(await versions.findVersionsByNoteId(scopeOf(stranger), target.note.id)).toEqual([]);
      expect(await versions.findVersionsByNoteId(scopeOf(target.owner), target.note.id)).toHaveLength(1);
    });

    it('gives the texts of a note only to its author', async () => {
      const target = await records();
      const stranger = await account();
      const texts = (userId: string) =>
        withTransaction((client) => versions.findVersionTexts(client, userId, target.note.id));

      expect(await texts(stranger.userId)).toEqual([]);
      expect(await texts(target.owner.userId)).toHaveLength(1);
    });
  });
});
