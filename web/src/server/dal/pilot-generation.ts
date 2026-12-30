import 'server-only';

import { db, getPoolClient } from '@/server/db';
import { withTransaction } from '@/server/db/transaction';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

export class PilotGenerationDenied extends Error {
  constructor(public readonly code: 'pilot_access_required' | 'pilot_generation_paused' | 'pilot_generation_limit') {
    super(code);
  }
}

export class PilotGenerationControlMissing extends Error {
  constructor() {
    super('Pilot generation control is missing');
  }
}

export class PilotReservationExpired extends Error {
  constructor() {
    super('Pilot reservation came too late to be used');
  }
}

export async function reservePilotAttempt(userId: string, latestStartMs = Infinity): Promise<void> {
  // An attempt counted after this could not be used for a model call.
  const assertStillUseful = () => {
    if (Date.now() > latestStartMs) throw new PilotReservationExpired();
  };
  const client = await getPoolClient();
  try {
    // withTransaction takes the database's default isolation level, and this depends on this one.
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // Serialize reservations and operator changes. The next statement sees the
    // attempts committed by any reservation that held this lock before us.
    const { rows: [control] } = await client.query<{ cycle: number; paused: boolean }>(
      'SELECT cycle, paused FROM pilot_generation_control WHERE singleton FOR UPDATE',
    );
    if (!control) throw new PilotGenerationControlMissing();
    if (control.paused) throw new PilotGenerationDenied('pilot_generation_paused');

    const { rows: [grant] } = await client.query<{ tester_role: 'pt' | 'recruiter' }>(
      `WITH access_grant AS MATERIALIZED (
         SELECT tester_role, expires_at, disabled_at FROM pilot_access WHERE user_id = $1 FOR SHARE
       )
       SELECT tester_role FROM access_grant JOIN users u ON u.id = $1
       WHERE disabled_at IS NULL AND expires_at > clock_timestamp()
         AND u.email_verified AND NOT u.is_deleted`,
      [userId],
    );
    if (!grant) throw new PilotGenerationDenied('pilot_access_required');

    const result = await client.query(
      `INSERT INTO pilot_generation_attempts (cycle, user_id)
       SELECT $1, $2
       FROM pilot_generation_attempts WHERE cycle = $1
       HAVING COUNT(*) < 100 AND COUNT(*) FILTER (WHERE user_id = $2) < $3`,
      [control.cycle, userId, grant.tester_role === 'pt' ? 50 : 5],
    );
    if (result.rowCount !== 1) throw new PilotGenerationDenied('pilot_generation_limit');
    // Checked only here, so that a denial is still reported as one however late.
    assertStillUseful();
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Refuse a user without pilot access, or everyone while an operator has paused the
 * pilot. For AI use that does not count as a note attempt.
 */
export async function assertPilotOpen(userId: string): Promise<void> {
  const { rows: [pilot] } = await db.query<{ paused: boolean; has_access: boolean }>(
    `SELECT c.paused, EXISTS (
       SELECT 1 FROM pilot_access a JOIN users u ON u.id = a.user_id
       WHERE a.user_id = $1 AND a.disabled_at IS NULL AND a.expires_at > clock_timestamp()
         AND u.email_verified AND NOT u.is_deleted
     ) AS has_access
     FROM pilot_generation_control c WHERE c.singleton`,
    [userId],
  );
  if (!pilot) throw new PilotGenerationControlMissing();
  if (pilot.paused) throw new PilotGenerationDenied('pilot_generation_paused');
  if (!pilot.has_access) throw new PilotGenerationDenied('pilot_access_required');
}

/** Whether an operator has turned dictation on. It is off by default. */
export async function isDictationEnabled(): Promise<boolean> {
  const { rows: [control] } = await db.query<{ dictation_enabled: boolean }>(
    'SELECT dictation_enabled FROM pilot_generation_control WHERE singleton',
  );
  if (!control) throw new PilotGenerationControlMissing();
  return control.dictation_enabled;
}

export async function getPilotGenerationStatus() {
  const { rows: [status] } = await db.query<{
    cycle: number; paused: boolean; dictation_enabled: boolean; attempts: number;
  }>(
    `SELECT c.cycle, c.paused, c.dictation_enabled, COUNT(a.id)::int AS attempts
     FROM pilot_generation_control c LEFT JOIN pilot_generation_attempts a ON a.cycle = c.cycle
     WHERE c.singleton GROUP BY c.cycle, c.paused, c.dictation_enabled`,
  );
  if (!status) throw new PilotGenerationControlMissing();
  return status;
}

export async function updatePilotGeneration(
  operatorId: string,
  action: 'pause' | 'resume' | 'reset' | 'dictation-on' | 'dictation-off',
): Promise<void> {
  await withTransaction(async (client) => {
    const { rows: [control] } = await client.query<{ cycle: number; paused: boolean; dictation_enabled: boolean }>(
      `UPDATE pilot_generation_control
       SET cycle = cycle + CASE WHEN $1 = 'reset' THEN 1 ELSE 0 END,
           paused = CASE WHEN $1 IN ('pause', 'resume') THEN $1 = 'pause' ELSE paused END,
           dictation_enabled = CASE WHEN $1 IN ('dictation-on', 'dictation-off') THEN $1 = 'dictation-on'
                                    ELSE dictation_enabled END
       WHERE singleton RETURNING cycle, paused, dictation_enabled`,
      [action],
    );
    if (!control) throw new PilotGenerationControlMissing();
    await auditService.logWithClient(client, {
      userId: operatorId,
      action: AuditAction.PILOT_GENERATION_CHANGED,
      status: 'SUCCESS',
      metadata: { operation: action, ...control },
    });
  });
}
