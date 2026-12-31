import { redirect } from 'next/navigation';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionUnavailableError } from '@/server/lib/session-unavailable-error';
import { createMockSession } from '@/test/factories/session-factory';

const mockGetSession = vi.hoisted(() => vi.fn());
const mockClearSessionCookie = vi.hoisted(() => vi.fn());
const mockGetSessionToken = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/server/lib/session-cookie', () => ({
  clearSessionCookie: mockClearSessionCookie,
  getSessionToken: mockGetSessionToken,
}));

const { GET } = await import('./route');

const visit = (query: string, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) =>
  GET(new NextRequest(`https://flashnote.co/api/session-end${query}`, { headers }));

describe('GET /api/session-end', () => {
  beforeEach(() => {
    mockGetSessionToken.mockResolvedValue('raw-token');
    vi.mocked(redirect).mockImplementation((url): never => {
      throw new Error(`NEXT_REDIRECT ${url}`);
    });
  });

  it('keeps a valid session and goes to the dashboard', async () => {
    mockGetSession.mockResolvedValue(createMockSession());

    await expect(visit('?reason=session_expired')).rejects.toThrow('NEXT_REDIRECT /dashboard');
    expect(mockClearSessionCookie).not.toHaveBeenCalled();
  });

  it('keeps the cookie when the session lookup fails', async () => {
    mockGetSession.mockRejectedValue(new SessionUnavailableError());

    await expect(visit('?reason=session_expired')).rejects.toThrow('NEXT_REDIRECT /dashboard');
    expect(mockClearSessionCookie).not.toHaveBeenCalled();
  });

  it.each([
    ['?reason=session_revoked', '/login?reason=session_revoked'],
    ['?reason=https://example.com', '/login'],
    ['', '/login'],
  ])('clears the cookie of an ended session (%s) and goes to %s', async (query, target) => {
    mockGetSession.mockResolvedValue(null);

    const error: unknown = await visit(query).catch((e: unknown) => e);

    expect(error).toMatchObject({ message: `NEXT_REDIRECT ${target}` });
    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
  });

  it.each([
    ['a typed address or bookmark', { 'sec-fetch-site': 'none' }],
    ['a link on another site', { 'sec-fetch-site': 'cross-site' }],
    ['a sibling subdomain', { 'sec-fetch-site': 'same-site' }],
    ['a browser that does not say', {}],
  ])('gives no reason after %s, but still clears the cookie', async (_from, headers) => {
    mockGetSession.mockResolvedValue(null);

    const error: unknown = await visit('?reason=session_expired', headers).catch((e: unknown) => e);

    expect(error).toMatchObject({ message: 'NEXT_REDIRECT /login' });
    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
  });

  it('has no cookie to clear when the request carried none', async () => {
    mockGetSessionToken.mockResolvedValue(null);
    mockGetSession.mockResolvedValue(null);

    await expect(visit('?reason=session_expired')).rejects.toThrow('NEXT_REDIRECT /login?reason=session_expired');
    expect(mockClearSessionCookie).not.toHaveBeenCalled();
  });

  it('clears a cookie that is empty', async () => {
    mockGetSessionToken.mockResolvedValue('');
    mockGetSession.mockResolvedValue(null);

    await expect(visit('?reason=session_expired')).rejects.toThrow('NEXT_REDIRECT /login?reason=session_expired');
    expect(mockClearSessionCookie).toHaveBeenCalledOnce();
  });

  it('does not hide any other error', async () => {
    mockGetSession.mockRejectedValue(new Error('other'));

    await expect(visit('?reason=session_expired')).rejects.toThrow('other');
    expect(mockClearSessionCookie).not.toHaveBeenCalled();
  });
});
