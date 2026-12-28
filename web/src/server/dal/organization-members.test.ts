import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import { mockDbQuery, mockClientQuery, createMockOrgMemberRow } from '@/test/dal-helpers';

import {
  addMember,
  findActiveMembership,
  countBillableSeats,
} from './organization-members';

describe('Organization Member Queries', () => {
  describe('addMember', () => {
    it('should INSERT with parameterized query', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });

      const mockClient = { query: mockClientQuery } as never;
      await addMember(mockClient, 'org-123', 'user-123', 'member', true);

      const [sql, params] = mockClientQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('INSERT INTO organization_members');
      expect(sql).toContain('$1');
      expect(params).toEqual(['org-123', 'user-123', 'member', true]);
    });

    it('should accept different roles', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });

      const mockClient = { query: mockClientQuery } as never;
      await addMember(mockClient, 'org-123', 'user-123', 'owner', false);

      const [, params] = mockClientQuery.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual(['org-123', 'user-123', 'owner', false]);
    });
  });

  describe('findActiveMembership', () => {
    it('should return membership for active member', async () => {
      const memberRow = createMockOrgMemberRow();
      mockDbQuery.mockResolvedValueOnce({ rows: [memberRow] });

      const result = await findActiveMembership('test-user-id');

      expect(result).toEqual({
        organizationId: 'org-uuid',
        role: 'member',
        isBillable: true,
      });
    });

    it('should return null for non-member', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const result = await findActiveMembership('nonexistent-user');

      expect(result).toBeNull();
    });

    it('should filter by user_id and removed_at IS NULL', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      await findActiveMembership('user-123');

      const [sql, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('WHERE user_id = $1 AND removed_at IS NULL');
      expect(params).toEqual(['user-123']);
    });

    it('should use explicit column list (no SELECT *)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      await findActiveMembership('user-123');

      const [sql] = mockDbQuery.mock.calls[0] as [string];
      expect(sql).not.toContain('SELECT *');
      expect(sql).toContain('organization_id');
      expect(sql).toContain('role');
      expect(sql).toContain('is_billable');
    });

    it('should use parameterized query', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      await findActiveMembership('user-123');

      const [sql, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('$1');
      expect(params).toEqual(['user-123']);
    });

    // L-5 fix: Zod-validate role instead of `as OrgRole` cast
    it('should throw on invalid role from database', async () => {
      const memberRow = createMockOrgMemberRow({ role: 'superadmin' });
      mockDbQuery.mockResolvedValueOnce({ rows: [memberRow] });

      await expect(findActiveMembership('test-user-id')).rejects.toBeInstanceOf(ZodError);
    });
  });

  describe('countBillableSeats', () => {
    it('should count only billable active members', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [{ count: '3' }] });

      const mockClient = { query: mockClientQuery } as never;
      const result = await countBillableSeats(mockClient, 'org-123');

      expect(result).toBe(3);

      const [sql, params] = mockClientQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('WHERE organization_id = $1 AND removed_at IS NULL AND is_billable = TRUE');
      expect(params).toEqual(['org-123']);
    });

    it('should return 0 when no billable members', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });

      const mockClient = { query: mockClientQuery } as never;
      const result = await countBillableSeats(mockClient, 'org-123');

      expect(result).toBe(0);
    });

    // H-12 fix: Defensive check on empty rows
    it('should return 0 when rows are unexpectedly empty', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });

      const mockClient = { query: mockClientQuery } as never;
      const result = await countBillableSeats(mockClient, 'org-123');

      expect(result).toBe(0);
    });
  });

  describe('DB error propagation', () => {
    it('findActiveMembership should propagate database errors', async () => {
      mockDbQuery.mockRejectedValueOnce(new Error('connection refused'));

      await expect(findActiveMembership('user-123')).rejects.toThrow('connection refused');
    });
  });
});
