import 'server-only';

import type pg from 'pg';

import { getPoolClient } from '@/server/db';
import { generateUniqueCode } from '@/server/dal/invite-codes';
import { deleteSessionsByUserId } from '@/server/dal/sessions';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

/** Called in the registration transaction after locking the single-use invite. */
export async function redeemPilotAccess(client: pg.PoolClient, inviteId: string, userId: string): Promise<void> {
  const result = await client.query(
    `UPDATE pilot_access SET user_id = $2, expires_at = NOW() + INTERVAL '7 days'
     WHERE invite_code_id = $1 AND user_id IS NULL`,
    [inviteId, userId],
  );
  if (result.rowCount !== 1) throw new Error('Pilot access could not be activated');
}

/** Operator-only. Call from a process authorized to administer the database. */
export async function issuePilotInvite(operatorId: string, email: string, role: 'pt' | 'recruiter'): Promise<string> {
  const code = await generateUniqueCode();
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ invite_code_id: string }>(
      `WITH invite AS (
         INSERT INTO invite_codes (code, type, created_by, expires_at)
         VALUES ($1, 'beta', $2, NOW() + INTERVAL '7 days')
         RETURNING id
       )
       INSERT INTO pilot_access (invite_code_id, invited_email, tester_role)
       SELECT id, lower($3), $4 FROM invite RETURNING invite_code_id`,
      [code, operatorId, email.trim(), role],
    );
    const invite = result.rows[0];
    if (!invite) throw new Error('Pilot invite could not be issued');
    await auditService.logWithClient(client, {
      userId: operatorId,
      action: AuditAction.INVITE_CODE_GENERATED,
      status: 'SUCCESS',
      metadata: { codeId: invite.invite_code_id, pilot: true, role },
    });
    await client.query('COMMIT');
    return code;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}

/** Operator-only. Serialize access changes with session creation on the grant row. */
export async function setPilotAccessDisabled(operatorId: string, userId: string, disabled: boolean): Promise<boolean> {
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `UPDATE pilot_access SET disabled_at = CASE WHEN $2 THEN NOW() ELSE NULL END
       WHERE user_id = $1 AND (disabled_at IS NOT NULL) <> $2`,
      [userId, disabled],
    );
    const changed = result.rowCount === 1;
    if (changed) {
      if (disabled) await deleteSessionsByUserId(userId, client);
      await auditService.logWithClient(client, {
        userId: operatorId,
        action: disabled ? AuditAction.PILOT_ACCESS_DISABLED : AuditAction.PILOT_ACCESS_ENABLED,
        status: 'SUCCESS',
        metadata: { targetUserId: userId },
      });
    }
    await client.query('COMMIT');
    return changed;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}
