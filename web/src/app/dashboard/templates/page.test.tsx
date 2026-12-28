import { describe, it, expect, vi, beforeEach } from 'vitest';
import { redirect } from 'next/navigation';
import TemplatesPage from './page';
import type { SessionData } from '@/server/types';
import { createMockSession } from '@/test/factories/session-factory';

// Mock getSession
const mockGetSession = vi.fn<() => Promise<SessionData | null>>();
vi.mock('@/server/lib/get-session', () => ({
  getSession: (): Promise<SessionData | null> => mockGetSession(),
}));

describe('TemplatesPage', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((): never => {
      throw new Error('NEXT_REDIRECT');
    });
  });

  it('redirects to /login?reason=session_expired when no session (Rule 8)', async () => {
    mockGetSession.mockResolvedValue(null);

    await expect(TemplatesPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/login?reason=session_expired');
  });

  it('sends a signed-in user to the dashboard', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    await expect(TemplatesPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledExactlyOnceWith('/dashboard');
  });
});
