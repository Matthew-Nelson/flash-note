import 'server-only';

import type pg from 'pg';

import { getPoolClient } from '@/server/db';
import { generateUniqueCode } from '@/server/dal/invite-codes';
import { deleteSessionsByUserId } from '@/server/dal/sessions';
import { auditService } from '@/server/services/audit';
import { AuditAction } from '@/server/types';

/** Called in the registration transaction after locking the single-use invite. */
export async function redeemPilotAccess(client: pg.PoolClient, inviteId: string, userId: string): Promise<'pt' | 'recruiter'> {
  const { rows: [grant] } = await client.query<{ tester_role: 'pt' | 'recruiter' }>(
    `UPDATE pilot_access SET user_id = $2, expires_at = NOW() + INTERVAL '7 days'
     WHERE invite_code_id = $1 AND user_id IS NULL RETURNING tester_role`,
    [inviteId, userId],
  );
  if (!grant) throw new Error('Pilot access could not be activated');
  return grant.tester_role;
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

/**
 * Operator-only. Revoke every unredeemed pilot invite for an email address.
 * The update waits on the row lock registration holds, then rechecks used_by,
 * so an invite redeemed in the meantime is left alone.
 */
export async function revokePilotInvites(operatorId: string, email: string): Promise<number> {
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      `UPDATE invite_codes i SET is_active = FALSE
       FROM pilot_access p
       WHERE p.invite_code_id = i.id AND p.invited_email = lower($1)
         AND i.used_by IS NULL AND i.is_active
       RETURNING i.id`,
      [email.trim()],
    );
    for (const { id } of rows) {
      await auditService.logWithClient(client, {
        userId: operatorId,
        action: AuditAction.INVITE_CODE_REVOKED,
        status: 'SUCCESS',
        metadata: { codeId: id, pilot: true },
      });
    }
    await client.query('COMMIT');
    return rows.length;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Operator-only. Serialize access changes with session creation on the grant row.
 * 'not_found' is separate from 'unchanged' so that a mistyped user ID does not
 * look like access that was already in the requested state.
 */
export async function setPilotAccessDisabled(
  operatorId: string,
  userId: string,
  disabled: boolean,
): Promise<'changed' | 'unchanged' | 'not_found'> {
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
    const grant = changed ? null : await client.query('SELECT 1 FROM pilot_access WHERE user_id = $1', [userId]);
    await client.query('COMMIT');
    if (!grant) return 'changed';
    return grant.rows.length > 0 ? 'unchanged' : 'not_found';
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Operator-only. Add seven days to a redeemed grant, counted from today or the
 * current end date, whichever is later. A disabled grant stays disabled.
 * Returns null when the user has no grant.
 */
export async function extendPilotAccess(
  operatorId: string,
  userId: string,
): Promise<{ expiresAt: Date; disabled: boolean } | null> {
  const client = await getPoolClient();
  try {
    await client.query('BEGIN');
    const { rows: [grant] } = await client.query<{ expires_at: Date; disabled: boolean }>(
      `UPDATE pilot_access SET expires_at = GREATEST(expires_at, NOW()) + INTERVAL '7 days'
       WHERE user_id = $1 RETURNING expires_at, disabled_at IS NOT NULL AS disabled`,
      [userId],
    );
    if (grant) {
      await auditService.logWithClient(client, {
        userId: operatorId,
        action: AuditAction.PILOT_ACCESS_EXTENDED,
        status: 'SUCCESS',
        metadata: { targetUserId: userId, expiresAt: grant.expires_at.toISOString() },
      });
    }
    await client.query('COMMIT');
    return grant ? { expiresAt: grant.expires_at, disabled: grant.disabled } : null;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be unusable */ }
    throw error;
  } finally {
    client.release();
  }
}
