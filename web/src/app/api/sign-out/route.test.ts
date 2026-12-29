import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SIGN_OUT_HEADER } from '@/lib/sign-out';
import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';
import { createMockSession } from '@/test/factories/session-factory';

const mockGetSession = vi.hoisted(() => vi.fn());
const mockDeleteSession = vi.hoisted(() => vi.fn());
const mockClearSessionCookie = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn());
const mockLogger = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/server/dal/sessions', () => ({ deleteSession: mockDeleteSession }));
vi.mock('@/server/lib/session-cookie', () => ({ clearSessionCookie: mockClearSessionCookie }));
vi.mock('@/server/lib/rate-limit', () => ({ apiRateLimit: null, checkRateLimit: vi.fn() }));
vi.mock('@/server/lib/request-context', () => ({
  getRequestContext: () => Promise.resolve({ ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0' }),
}));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mockAuditLog } }));
vi.mock('@/server/lib/logger', () => ({ logger: mockLogger }));

const { POST } = await import('./route');

const post = (headers: Record<string, string> = { [SIGN_OUT_HEADER]: '1' }) =>
  POST(new NextRequest('https://flashnote.co/api/sign-out', { method: 'POST', headers }));

describe('POST /api/sign-out', () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue(createMockSession({ sessionId: 'session-1', userId: 'user-1' }));
  });

  it('refuses a request without the header, as another site would send', async () => {
    expect((await post({})).status).toBe(403);

    expect(mockGetSession).not.toHaveBeenCalled();
    expect(mockDeleteSession).not.toHaveBeenCalled();
    expect(mockClearSessionCookie).not.toHaveBeenCalled();
  });

  it('deletes the current session, records it and clears the cookie', async () => {
    expect((await post()).status).toBe(204);

    expect(mockDeleteSession).toHaveBeenCalledExactlyOnceWith('session-1');
    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
    expect(mockAuditLog).toHaveBeenCalledExactlyOnceWith({
      userId: 'user-1', action: 'LOGOUT', status: 'SUCCESS', metadata: undefined,
      ipAddress: '203.0.113.7', userAgent: 'TestAgent/1.0',
    });
  });

  it('clears the cookie and records a failure when the session cannot be deleted', async () => {
    mockDeleteSession.mockRejectedValueOnce(new Error('db error'));

    expect((await post()).status).toBe(204);

    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
    expect(mockAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'LOGOUT', status: 'FAILURE', metadata: { reason: 'session_deletion_failed' },
    }));
  });

  it('clears the cookie and logs that the session row remains when the session lookup fails', async () => {
    mockGetSession.mockRejectedValueOnce(new SessionUnavailableError());

    expect((await post()).status).toBe(204);

    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
    expect(mockLogger.error).toHaveBeenCalledWith(
      { source: 'route_sign_out', errorType: 'session_lookup_failed', audit: true },
      'Signed out without deleting the session: its lookup failed',
    );
  });

  it('just clears the cookie when there is no session', async () => {
    mockGetSession.mockResolvedValueOnce(null);

    expect((await post()).status).toBe(204);

    expect(mockDeleteSession).not.toHaveBeenCalled();
    expect(mockAuditLog).not.toHaveBeenCalled();
    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
  });
});
