import { describe, expect, it } from 'vitest';

import { mockClientQuery, mockDbQuery } from '@/test/dal-helpers';

import { createNoteGeneration, lockNoteGeneration } from './note-generations';

const client = { query: mockClientQuery } as never;
const digest = Buffer.alloc(32, 1);

describe('note-generations DAL', () => {
  it('stores the fingerprint for the user', async () => {
    mockDbQuery.mockResolvedValueOnce({ rows: [{ id: 'g1' }] });
    expect(await createNoteGeneration('user-a', { digest, model: 'm', appVersion: 'v' })).toBe('g1');
    expect(mockDbQuery.mock.calls[0][1]).toEqual(['user-a', digest, 'm', 'v']);
  });

  it('throws when the insert returns no row', async () => {
    mockDbQuery.mockResolvedValueOnce({ rows: [] });
    await expect(createNoteGeneration('user-a', { digest, model: 'm', appVersion: 'v' }))
      .rejects.toThrow('returned no rows');
  });

  it('locks only a row that belongs to the user', async () => {
    mockClientQuery.mockResolvedValueOnce({ rows: [] });
    expect(await lockNoteGeneration(client, 'user-b', 'g1')).toBeNull();
    const [sql, params] = mockClientQuery.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/WHERE id = \$1 AND user_id = \$2\s+FOR UPDATE/);
    expect(params).toEqual(['g1', 'user-b']);
  });
});
