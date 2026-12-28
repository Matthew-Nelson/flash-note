import { describe, it, expect } from 'vitest';
import { mockDbQuery } from '@/test/dal-helpers';
import { createMockPatientRow } from '@/test/factories/patient-factory';
import type { QueryScope } from '@/lib/types';
import {
  createPatient,
  findPatientById,
  findPatientsByScope,
  updatePatient,
  archivePatient,
} from './patients';

const USER_A = '00000000-0000-0000-0000-0000000000a1';
const PATIENT_1 = '00000000-0000-0000-0000-000000000p01';

const userScope: QueryScope = { type: 'user', userId: USER_A };

describe('patients DAL', () => {
  // ---------------------------------------------------------------------------
  // createPatient
  // ---------------------------------------------------------------------------

  describe('createPatient', () => {
    it('Rule 10: throws when INSERT RETURNING returns no rows', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      await expect(
        createPatient(
          { userId: USER_A, organizationId: null },
          { firstName: 'Jane', lastName: 'Doe' }
        )
      ).rejects.toThrow(/INSERT RETURNING returned no rows/);
    });

    it('passes null for the optional fields left out', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockPatientRow()] });

      await createPatient({ userId: USER_A, organizationId: null }, { firstName: 'Jane', lastName: 'Doe' });

      const [, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual([USER_A, null, 'Jane', 'Doe', null, null, null, null, null]);
    });

    it('transforms snake_case row fields to camelCase', async () => {
      const row = createMockPatientRow({
        first_name: 'Jane',
        last_name: 'Doe',
        date_of_birth: '1985-03-15',
        archived_at: null,
      });
      mockDbQuery.mockResolvedValueOnce({ rows: [row] });

      const patient = await createPatient(
        { userId: USER_A, organizationId: null },
        { firstName: 'Jane', lastName: 'Doe' }
      );
      expect(patient.firstName).toBe('Jane');
      expect(patient.lastName).toBe('Doe');
      expect(patient.dateOfBirth).toEqual('1985-03-15');
      expect(patient.archivedAt).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // findPatientById
  // ---------------------------------------------------------------------------

  describe('findPatientById', () => {
    it('returns null when no rows match', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      const result = await findPatientById(userScope, PATIENT_1);
      expect(result).toBeNull();
    });

    it('returns mapped Patient when row exists', async () => {
      const row = createMockPatientRow({ id: PATIENT_1, first_name: 'Jane' });
      mockDbQuery.mockResolvedValueOnce({ rows: [row] });
      const result = await findPatientById(userScope, PATIENT_1);
      expect(result?.id).toBe(PATIENT_1);
      expect(result?.firstName).toBe('Jane');
    });
  });

  // ---------------------------------------------------------------------------
  // findPatientsByScope
  // ---------------------------------------------------------------------------

  describe('findPatientsByScope', () => {
    it('returns mapped patients + total', async () => {
      mockDbQuery
        .mockResolvedValueOnce({ rows: [{ total: 3 }] })
        .mockResolvedValueOnce({
          rows: [
            createMockPatientRow({ id: 'p1', first_name: 'Alice' }),
            createMockPatientRow({ id: 'p2', first_name: 'Bob' }),
          ],
        });

      const result = await findPatientsByScope(userScope);
      expect(result.total).toBe(3);
      expect(result.patients).toHaveLength(2);
      expect(result.patients[0].firstName).toBe('Alice');
    });

    it('handles empty count result defensively (no rows)', async () => {
      mockDbQuery
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      const result = await findPatientsByScope(userScope);
      expect(result.total).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // updatePatient
  // ---------------------------------------------------------------------------

  describe('updatePatient', () => {
    it('returns the current row when there is nothing to change', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockPatientRow({ id: PATIENT_1 })] });

      expect((await updatePatient(userScope, PATIENT_1, {}))?.id).toBe(PATIENT_1);
    });

    const fields = {
      firstName: 'Jane', lastName: 'Doe', dateOfBirth: '1985-03-15', pronoun: 'they/them' as const,
      phone: '555-1234', email: 'jane@example.com', context: 'Post-op TKA',
    };

    it.each([
      ['every value given', fields, Object.values(fields)],
      [
        'null for a nullable field given as undefined',
        { dateOfBirth: undefined, pronoun: undefined, phone: undefined, email: undefined, context: undefined },
        [null, null, null, null, null],
      ],
    ])('passes %s', async (_label, input, values) => {
      mockDbQuery.mockResolvedValueOnce({ rows: [createMockPatientRow()] });

      await updatePatient(userScope, PATIENT_1, input);

      const [, params] = mockDbQuery.mock.calls[0] as [string, unknown[]];
      expect(params).toEqual([...values, USER_A, PATIENT_1]);
    });

    it('returns null when UPDATE affects 0 rows (out of scope or archived)', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });

      const result = await updatePatient(userScope, PATIENT_1, {
        firstName: 'Janet',
      });
      expect(result).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // archivePatient
  // ---------------------------------------------------------------------------

  describe('archivePatient', () => {
    it('returns true when a row is archived', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [{ id: PATIENT_1 }] });
      expect(await archivePatient(userScope, PATIENT_1)).toBe(true);
    });

    it('returns false when no rows are affected', async () => {
      mockDbQuery.mockResolvedValueOnce({ rows: [] });
      expect(await archivePatient(userScope, PATIENT_1)).toBe(false);
    });
  });
});
