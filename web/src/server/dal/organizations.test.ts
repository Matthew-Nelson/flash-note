import { describe, it, expect } from 'vitest';
import { mockDbQuery, mockClientQuery, createMockOrgRow } from '@/test/dal-helpers';

import {
  findOrganizationById,
  findOrganizationByIdForUpdate,
  getOrgSubscription,
} from './organizations';

describe('Organization Queries', () => {
  describe('findOrganizationById', () => {
    it('should return organization when found', async () => {
      const orgRow = createMockOrgRow({
        max_seats: 7,
        stripe_customer_id: 'cus_test',
        subscription_id: 'sub_test',
        subscription_status: 'past_due',
        trial_ends_at: new Date('2026-01-15'),
      });
      mockDbQuery.mockResolvedValueOnce({ rows: [orgRow] });

      const result = await findOrganizationById('org-uuid');

      expect(result).toEqual({
        id: 'org-uuid',
        name: 'Test Clinic',
        maxSeats: 7,
        stripeCustomerId: 'cus_test',
        subscriptionId: 'sub_test',
        subscriptionStatus: 'past_due',
        trialEndsAt: orgRow.trial_ends_at,
        createdAt: orgRow.created_at,
        updatedAt: orgRow.updated_at,
      });
    });

    it('should return null when not found', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const result = await findOrganizationById('nonexistent');

      expect(result).toBeNull();
    });

    it('should use parameterized query', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      await findOrganizationById('org-123');

      const [sql, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('$1');
      expect(params).toEqual(['org-123']);
    });

    it('should propagate database errors to the caller', async () => {
      mockDbQuery.mockRejectedValueOnce(new Error('connection refused'));

      await expect(findOrganizationById('org-123')).rejects.toThrow('connection refused');
    });
  });

  describe('findOrganizationByIdForUpdate', () => {
    it('should use FOR UPDATE for row locking', async () => {
      mockClientQuery.mockResolvedValueOnce({
        rows: [{ max_seats: 10, name: 'Clinic' }],
      });

      const mockClient = { query: mockClientQuery } as never;
      const result = await findOrganizationByIdForUpdate(mockClient, 'org-123');

      expect(result).toEqual({ maxSeats: 10, name: 'Clinic' });

      const [sql] = mockClientQuery.mock.calls[0] as [string];
      expect(sql).toContain('FOR UPDATE');
    });

    it('should return null when org not found', async () => {
      mockClientQuery.mockResolvedValueOnce({ rows: [] });

      const mockClient = { query: mockClientQuery } as never;
      const result = await findOrganizationByIdForUpdate(mockClient, 'nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('getOrgSubscription', () => {
    it('should JOIN organizations and organization_members for defense-in-depth', async () => {
      mockDbQuery.mockResolvedValueOnce({
        rows: [{ subscription_status: 'active', trial_ends_at: null }],
      });

      const result = await getOrgSubscription('org-123', 'user-123');

      expect(result).toEqual({ subscription_status: 'active', trial_ends_at: null });

      const [sql, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('JOIN organization_members');
      // The membership filter is what stops a user from reading a subscription for an org they left
      expect(sql).toContain('WHERE o.id = $1 AND om.user_id = $2 AND om.removed_at IS NULL');
      expect(params).toEqual(['org-123', 'user-123']);
    });

    it('should return null when no active membership found', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const result = await getOrgSubscription('org-123', 'user-123');

      expect(result).toBeNull();
    });

    it('should use parameterized query', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      await getOrgSubscription("'; DROP TABLE organizations; --", 'user-123');

      const [sql, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('$1');
      expect(sql).toContain('$2');
      expect(sql).not.toContain('DROP TABLE');
      expect(params[0]).toContain('DROP TABLE');
    });

    it('should propagate database errors to the caller', async () => {
      mockDbQuery.mockRejectedValueOnce(new Error('connection refused'));

      await expect(getOrgSubscription('org-123', 'user-123')).rejects.toThrow('connection refused');
    });
  });
});
