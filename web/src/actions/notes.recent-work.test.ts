import { describe, expect, it, vi } from 'vitest';
import { createMockSession } from '@/test/factories/session-factory';
import { loadRecentWork } from './notes';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  findRecentWork: vi.fn(),
  checkRateLimit: vi.fn(),
  auditLog: vi.fn(),
}));

vi.mock('@/server/db/config', () => ({ config: { PILOT_MODE: false } }));
vi.mock('@/server/lib/get-session', () => ({ getSession: mocks.getSession }));
vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: vi.fn(() => Promise.resolve({ ipAddress: '127.0.0.1', userAgent: 'TestAgent/1.0' })),
}));
vi.mock('@/server/lib/rate-limit', () => ({ checkRateLimit: mocks.checkRateLimit, apiRateLimit: null }));
vi.mock('@/server/dal', () => ({ findRecentWork: mocks.findRecentWork }));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mocks.auditLog } }));
vi.mock('@/server/services/subscription', () => ({}));
vi.mock('@/server/services/note-generation', () => ({}));
vi.mock('@/server/services/notes', () => ({}));
vi.mock('@/server/dal/usage', () => ({}));
vi.mock('@/server/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

describe('loadRecentWork', () => {
  it('reads nothing without a session', async () => {
    mocks.getSession.mockResolvedValue(null);

    expect(await loadRecentWork()).toEqual({ success: false, error: 'unauthenticated' });
    expect(mocks.findRecentWork).not.toHaveBeenCalled();
  });

  it('reads nothing once the rate limit is reached', async () => {
    mocks.getSession.mockResolvedValue(createMockSession());
    mocks.checkRateLimit.mockResolvedValue({ success: false });

    expect(await loadRecentWork()).toEqual({ success: false, error: 'rate_limit_exceeded' });
    expect(mocks.findRecentWork).not.toHaveBeenCalled();
  });

  it('audits every patient and note it returns, including patients named only by a note', async () => {
    mocks.getSession.mockResolvedValue(createMockSession({ userId: 'user-1' }));
    mocks.checkRateLimit.mockResolvedValue({ success: true });
    const work = {
      patients: [{ id: 'patient-1' }],
      notes: [
        { id: 'note-1', patientId: 'patient-1' },
        { id: 'note-2', patientId: 'patient-2' },
        { id: 'note-3', patientId: null },
      ],
    };
    mocks.findRecentWork.mockResolvedValue(work);

    expect(await loadRecentWork()).toEqual({ success: true, data: work });
    expect(mocks.findRecentWork).toHaveBeenCalledWith('user-1');
    expect(mocks.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', action: 'PATIENT_VIEWED',
      metadata: { source: 'dashboard', patientIds: ['patient-1', 'patient-2'] },
    }));
    expect(mocks.auditLog).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', action: 'NOTE_VIEWED',
      metadata: { source: 'dashboard', noteIds: ['note-1', 'note-2', 'note-3'] },
    }));
  });
});
