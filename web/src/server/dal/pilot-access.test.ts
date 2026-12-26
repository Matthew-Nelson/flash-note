import { describe, expect, it, vi } from 'vitest';
import { mockClientQuery, mockDbQuery, setupMockClient } from '@/test/dal-helpers';

vi.mock('@/server/db/config', () => ({ config: { PILOT_MODE: false }, MAX_SESSIONS_PER_USER: 5, SESSION_IDLE_TTL_MS: 1000 }));
vi.mock('@/server/services/audit', () => ({ auditService: { logWithClient: vi.fn() } }));

import { auditService } from '@/server/services/audit';
import { extendPilotAccess, issuePilotInvite, redeemPilotAccess, revokePilotInvites, setPilotAccessDisabled } from './pilot-access';

describe('pilot access operator transactions', () => {
  it('rolls back issuance if the audit log cannot be written', async () => {
    setupMockClient();
    mockDbQuery.mockResolvedValueOnce({ rows: [] });
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ invite_code_id: 'invite-id' }] })
      .mockResolvedValueOnce({ rows: [] });
    vi.mocked(auditService.logWithClient).mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(issuePilotInvite('operator-id', 'pilot@example.test', 'pt')).rejects.toThrow('audit unavailable');
    expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
  });

  it('returns the issued code only after committing the audit and invite', async () => {
    const client = setupMockClient();
    mockDbQuery.mockResolvedValueOnce({ rows: [] });
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ invite_code_id: 'invite-id' }] })
      .mockResolvedValueOnce({ rows: [] });

    const code = await issuePilotInvite('operator-id', 'pilot@example.test', 'pt');
    expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO pilot_access'), [
      code, 'operator-id', 'pilot@example.test', 'pt',
    ]);
    expect(auditService.logWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      metadata: { codeId: 'invite-id', pilot: true, role: 'pt' },
    }));
    expect(mockClientQuery).toHaveBeenCalledWith('COMMIT');
  });

  it.each([true, false])('sets disabled to %s and commits the audit atomically', async (disabled) => {
    const client = setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    mockClientQuery.mockResolvedValue({ rows: [] });

    expect(await setPilotAccessDisabled('operator-id', 'pilot-id', disabled)).toBe('changed');
    expect(auditService.logWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      action: disabled ? 'PILOT_ACCESS_DISABLED' : 'PILOT_ACCESS_ENABLED',
    }));
    expect(mockClientQuery.mock.calls.some(([sql]) => String(sql).startsWith('DELETE FROM sessions'))).toBe(disabled);
    expect(mockClientQuery).toHaveBeenCalledWith('COMMIT');
  });

  it.each([
    { grants: [{}], expected: 'unchanged' },
    { grants: [], expected: 'not_found' },
  ])('skips revocation and audit when access is $expected', async ({ grants, expected }) => {
    setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: grants })
      .mockResolvedValueOnce({ rows: [] });

    expect(await setPilotAccessDisabled('operator-id', 'pilot-id', true)).toBe(expected);
    expect(auditService.logWithClient).not.toHaveBeenCalled();
    expect(mockClientQuery).toHaveBeenCalledTimes(4);
  });

  it('audits each revoked invite before committing', async () => {
    const client = setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'invite-1' }, { id: 'invite-2' }] })
      .mockResolvedValueOnce({ rows: [] });

    expect(await revokePilotInvites('operator-id', ' pilot@example.test ')).toBe(2);
    expect(mockClientQuery).toHaveBeenCalledWith(expect.stringContaining('UPDATE invite_codes'), ['pilot@example.test']);
    for (const codeId of ['invite-1', 'invite-2']) {
      expect(auditService.logWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
        userId: 'operator-id', action: 'INVITE_CODE_REVOKED', metadata: { codeId, pilot: true },
      }));
    }
    expect(mockClientQuery).toHaveBeenCalledWith('COMMIT');
  });

  it('rolls back revocation if the audit log cannot be written', async () => {
    setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 'invite-1' }] })
      .mockResolvedValueOnce({ rows: [] });
    vi.mocked(auditService.logWithClient).mockRejectedValueOnce(new Error('audit unavailable'));

    await expect(revokePilotInvites('operator-id', 'pilot@example.test')).rejects.toThrow('audit unavailable');
    expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
  });

  it('extends a grant and commits the audit atomically', async () => {
    const client = setupMockClient();
    const expiresAt = new Date('2027-01-09T00:00:00Z');
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ expires_at: expiresAt, disabled: false }] })
      .mockResolvedValueOnce({ rows: [] });

    expect(await extendPilotAccess('operator-id', 'pilot-id')).toEqual({ expiresAt, disabled: false });
    expect(auditService.logWithClient).toHaveBeenCalledWith(client, expect.objectContaining({
      userId: 'operator-id',
      action: 'PILOT_ACCESS_EXTENDED',
      metadata: { targetUserId: 'pilot-id', expiresAt: expiresAt.toISOString() },
    }));
    expect(mockClientQuery).toHaveBeenCalledWith('COMMIT');
  });

  it('extends nothing and writes no audit row for an unknown user', async () => {
    setupMockClient();
    mockClientQuery.mockResolvedValue({ rows: [] });
    expect(await extendPilotAccess('operator-id', 'unknown-id')).toBeNull();
    expect(auditService.logWithClient).not.toHaveBeenCalled();
  });

  it('rolls back an extension if the audit log cannot be written', async () => {
    setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ expires_at: new Date(), disabled: false }] })
      .mockResolvedValueOnce({ rows: [] });
    vi.mocked(auditService.logWithClient).mockRejectedValueOnce(new Error('audit unavailable'));
    await expect(extendPilotAccess('operator-id', 'pilot-id')).rejects.toThrow('audit unavailable');
    expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClientQuery).not.toHaveBeenCalledWith('COMMIT');
  });

  it('fails registration if a locked pilot invite could not activate access', async () => {
    const client = setupMockClient();
    mockClientQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(redeemPilotAccess(client as never, 'invite-id', 'pilot-id')).rejects.toThrow('could not be activated');
  });
});
