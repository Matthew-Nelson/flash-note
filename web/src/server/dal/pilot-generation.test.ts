import { describe, expect, it, vi } from 'vitest';
import { mockClientQuery, mockDbQuery, setupMockClient } from '@/test/dal-helpers';

vi.mock('@/server/services/audit', () => ({ auditService: { logWithClient: vi.fn() } }));

import { auditService } from '@/server/services/audit';
import { getPilotGenerationStatus, reservePilotAttempt, updatePilotGeneration } from './pilot-generation';

describe('pilot generation transactions', () => {
  it('commits a reservation before allowing generation', async () => {
    const client = setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ cycle: 3, paused: false }] })
      .mockResolvedValueOnce({ rows: [{ tester_role: 'pt' }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [] });

    await reservePilotAttempt('pilot-id');
    expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO pilot_generation_attempts'), [
      3, 'pilot-id', 50,
    ]);
    expect(mockClientQuery).toHaveBeenLastCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  it.each([
    { control: [], message: 'Pilot generation control is missing' },
    { control: [{ cycle: 1, paused: true }], message: 'pilot_generation_paused' },
    { control: [{ cycle: 1, paused: false }], message: 'pilot_access_required' },
  ])('rolls back a denied reservation when control is $control', async ({ control, message }) => {
    setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: control })
      .mockResolvedValue({ rows: [] });

    await expect(reservePilotAttempt('pilot-id')).rejects.toThrow(message);
    expect(mockClientQuery).toHaveBeenLastCalledWith('ROLLBACK');
    expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
  });

  it('fails closed when committing the last reservation is uncertain', async () => {
    setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ cycle: 3, paused: false }] })
      .mockResolvedValueOnce({ rows: [{ tester_role: 'recruiter' }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockRejectedValueOnce(new Error('connection closed'));

    await expect(reservePilotAttempt('pilot-id')).rejects.toThrow('connection lost');
    expect(mockClientQuery).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('rolls back a reset if its audit write fails', async () => {
    const client = setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ cycle: 2, paused: true }] })
      .mockRejectedValueOnce(new Error('connection closed'));
    vi.mocked(auditService.logWithClient).mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(updatePilotGeneration('operator-id', 'reset')).rejects.toThrow('audit unavailable');
    expect(auditService.logWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      metadata: { operation: 'reset', cycle: 2, paused: true },
    }));
    expect(mockClientQuery).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('returns the current cycle and its attempt count and fails when control is missing', async () => {
    mockDbQuery.mockResolvedValueOnce({ rows: [{ cycle: 2, paused: false, attempts: 4 }] })
      .mockResolvedValueOnce({ rows: [] });
    await expect(getPilotGenerationStatus()).resolves.toEqual({ cycle: 2, paused: false, attempts: 4 });
    await expect(getPilotGenerationStatus()).rejects.toThrow('control is missing');
  });
});
