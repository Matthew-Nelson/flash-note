/* eslint-disable no-console -- developer-facing CLI */
/**
 * Erase the local dev database, migrate it, and fill it with fictional records.
 *
 * The target is fixed rather than read from DATABASE_URL, so this can never
 * erase the pilot database. Notes go through the same services as the app, which
 * gives them real versions and audit rows.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import bcrypt from 'bcryptjs';
import pg from 'pg';

import type { SessionData } from '@/server/types';

import { SEED_PATIENTS, UNLINKED_NOTE, type SeedNote } from './dev-seed-data';

const DB_NAME = 'flashnote_dev';
const DATABASE_URL = `postgres://localhost:5432/${DB_NAME}`;
const PASSWORD = 'Test1234!';
const SOAP_TEMPLATE_ID = '00000000-0000-0000-0000-000000000001';
const SECTIONS = ['Subjective', 'Objective', 'Assessment', 'Plan'].map((title, i) => ({
  sectionId: `00000000-0000-0000-0000-00000000001${i + 1}`,
  title,
}));
const ASSESSMENT = 2;
const PLAN = 3;

const daysFromNow = (days: number) => new Date(Date.now() + days * 86_400_000);

async function recreateDatabase() {
  const client = new pg.Client({ connectionString: 'postgres://localhost:5432/postgres' });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${DB_NAME}`);
  } finally {
    await client.end();
  }

  const webRoot = path.resolve(__dirname, '..');
  execFileSync(
    path.join(webRoot, 'node_modules/.bin/tsx'),
    [path.join(webRoot, 'src/server/db/migrate.ts')],
    { stdio: 'inherit', env: { ...process.env, DATABASE_URL } },
  );
}

async function seed() {
  // The app reads its config on import, so these must be set first.
  Object.assign(process.env, {
    DATABASE_URL, NODE_ENV: 'development', USE_MOCK_AI: 'true', PILOT_MODE: 'false', LOG_LEVEL: 'warn',
  });
  const { db } = await import('@/server/db');
  const { BCRYPT_ROUNDS } = await import('@/server/db/config');
  const { withTransaction } = await import('@/server/db/transaction');
  const { createUserWithClient, markEmailVerified } = await import('@/server/dal/users');
  const { recordLegalAcceptances } = await import('@/server/dal/legal-acceptances');
  const { seedRecruiterCases } = await import('@/server/services/recruiter-cases');
  const { archiveNote, recordGeneration, saveNote, updateNoteSections } = await import('@/server/services/notes');
  const { archivePatientRecord, createPatientRecord } = await import('@/server/services/patients');
  const { saveNoteSchema } = await import('@/lib/schemas/notes');

  const passwordHash = await bcrypt.hash(PASSWORD, BCRYPT_ROUNDS);

  async function addUser(
    email: string,
    subscriptionStatus: SessionData['subscriptionStatus'],
    trialEndsAt: Date,
    withSampleCase = false,
  ): Promise<SessionData> {
    return withTransaction(async (client) => {
      const user = await createUserWithClient(client, email, passwordHash);
      await recordLegalAcceptances(client, user.id, null, null);
      await markEmailVerified(user.id, client);
      await client.query('UPDATE users SET subscription_status = $2, trial_ends_at = $3 WHERE id = $1', [
        user.id, subscriptionStatus, trialEndsAt,
      ]);
      if (withSampleCase) await seedRecruiterCases(client, user);
      return {
        sessionId: 'dev-seed', userId: user.id, email, subscriptionStatus, trialEndsAt,
        emailVerified: true, organizationId: null, mustConfirmFictionalOnly: false,
      };
    });
  }

  async function addNote(
    session: SessionData,
    patientId: string | null,
    patientContext: string | null,
    seedNote: SeedNote,
  ) {
    const { noteType, quickNotes, soap, reviewedPlan, laterAssessment } = seedNote;
    const draft = SECTIONS.map((section, i) => ({ ...section, content: soap[i] }));
    const content = draft.map((section, i) =>
      i === PLAN && reviewedPlan ? { ...section, content: reviewedPlan } : section);

    const generation = await recordGeneration(session.userId, 'dev-seed', {
      noteType, templateId: SOAP_TEMPLATE_ID, patientId, quickNotes, patientContext, sections: draft,
    });
    const note = await saveNote(session, {}, saveNoteSchema.parse({
      // The local date, as the form sends it: UTC is already tomorrow on a US evening. en-CA is YYYY-MM-DD.
      visitDate: daysFromNow(-seedNote.daysAgo).toLocaleDateString('en-CA'),
      templateId: SOAP_TEMPLATE_ID,
      patientId,
      noteType,
      content,
      draft: { ...generation, content: draft, patientContext },
      attempt: 1,
      quickNotes,
      modality: seedNote.modality ?? 'in_person',
      durationMinutes: seedNote.minutes,
    }));

    if (laterAssessment) {
      await updateNoteSections(session, {}, {
        noteId: note.id,
        expectedUpdatedAt: note.updatedAt.toISOString(),
        sections: { [SECTIONS[ASSESSMENT].sectionId]: laterAssessment },
      });
    }
    if (seedNote.archived) await archiveNote(session, {}, note.id);
  }

  try {
    const active = await addUser('test@example.com', 'active', daysFromNow(-30), true);
    await addUser('new@example.com', 'trialing', daysFromNow(14));
    await addUser('expired@example.com', 'trialing', daysFromNow(-1));

    const saves = [{ daysAgo: UNLINKED_NOTE.daysAgo, save: () => addNote(active, null, null, UNLINKED_NOTE) }];
    const archivedIds: string[] = [];
    for (const { notes, archived, ...details } of SEED_PATIENTS) {
      const patient = await createPatientRecord(active, {}, details);
      if (archived) archivedIds.push(patient.id);
      for (const note of notes) {
        saves.push({ daysAgo: note.daysAgo, save: () => addNote(active, patient.id, details.context ?? null, note) });
      }
    }
    // Lists sort by when a note was saved, so save in visit order across patients.
    // The sample case is saved with its account, so its two notes are always last.
    saves.sort((a, b) => b.daysAgo - a.daysAgo);
    for (const { save } of saves) await save();
    for (const id of archivedIds) await archivePatientRecord(active, {}, id);
  } finally {
    await db.end();
  }
}

async function main() {
  await recreateDatabase();
  await seed();
  console.log(`\n${DB_NAME} is ready. The app uses it only if DATABASE_URL is ${DATABASE_URL}`);
  console.log(`Password for every account: ${PASSWORD}`);
  console.log('  test@example.com     active subscription, patients and notes');
  console.log('  new@example.com      14-day trial, no records');
  console.log('  expired@example.com  trial ended, no records');
}

main().catch((error: unknown) => {
  console.error('Failed to reset the dev database:', error);
  process.exit(1);
});
