import 'server-only';

import type pg from 'pg';
import { z } from 'zod';

import { db } from '@/server/db';
import type { OrganizationMemberRow } from '@/lib/types/database';
import type { OrgRole } from '@/server/types';

/**
 * Application-level membership type (camelCase)
 */
export interface ActiveMembership {
  organizationId: string;
  role: OrgRole;
  isBillable: boolean;
}

// L-5 fix: Zod schema to validate role from DB instead of unsafe `as OrgRole` cast
const orgRoleSchema = z.enum(['owner', 'admin', 'member']);

/**
 * Add a member to an organization within a transaction.
 */
export async function addMember(
  client: pg.PoolClient,
  organizationId: string,
  userId: string,
  role: OrgRole,
  isBillable: boolean
): Promise<void> {
  await client.query(
    `INSERT INTO organization_members (organization_id, user_id, role, is_billable)
     VALUES ($1, $2, $3, $4)`,
    [organizationId, userId, role, isBillable]
  );
}

/**
 * Find the user's active membership (WHERE removed_at IS NULL).
 * Returns null if the user has no active membership.
 * Uses the connection pool — for use outside transactions.
 */
// L-5 fix: Validate role with Zod instead of `as OrgRole` cast
export async function findActiveMembership(
  userId: string
): Promise<ActiveMembership | null> {
  const result = await db.query<OrganizationMemberRow>(
    `SELECT id, organization_id, user_id, role, is_billable, joined_at, removed_at
     FROM organization_members
     WHERE user_id = $1 AND removed_at IS NULL`,
    [userId]
  );

  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  const parsedRole = orgRoleSchema.parse(row.role);
  return {
    organizationId: row.organization_id,
    role: parsedRole,
    isBillable: row.is_billable,
  };
}

/**
 * Count billable seats for an organization within a transaction.
 * Caller must lock the org row first via FOR UPDATE to serialize seat allocation.
 */
// H-12 fix: Defensive check on rows[0] even though COUNT always returns a row
export async function countBillableSeats(
  client: pg.PoolClient,
  orgId: string
): Promise<number> {
  const result = await client.query<{ count: string }>(
    `SELECT COUNT(*) as count FROM organization_members
     WHERE organization_id = $1 AND removed_at IS NULL AND is_billable = TRUE`,
    [orgId]
  );

  if (result.rows.length === 0) return 0;
  return parseInt(result.rows[0].count, 10);
}
