import 'server-only';

import type pg from 'pg';

import { db } from '@/server/db';

/**
 * Data Access Layer for note_generations: one fingerprint per generated draft.
 * The digest is derived from clinical text, so never log it.
 */

export interface NoteGeneration {
  id: string;
  digest: Buffer;
  model: string;
  appVersion: string;
}

export async function createNoteGeneration(
  userId: string,
  { digest, model, appVersion }: Omit<NoteGeneration, 'id'>,
): Promise<string> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO note_generations (user_id, digest, model, app_version)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [userId, digest, model, appVersion],
  );
  if (result.rows.length === 0) {
    throw new Error('createNoteGeneration: INSERT RETURNING returned no rows');
  }
  return result.rows[0].id;
}

/** Locks the row, so two saves of one draft run one after the other. */
export async function lockNoteGeneration(
  client: pg.PoolClient,
  userId: string,
  generationId: string,
): Promise<NoteGeneration | null> {
  const result = await client.query<NoteGeneration>(
    `SELECT id, digest, model, app_version AS "appVersion"
     FROM note_generations
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [generationId, userId],
  );
  return result.rows[0] ?? null;
}
