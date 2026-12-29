import { globSync } from 'node:fs';
import path from 'node:path';

import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionData } from '@/server/types';
import { createMockSession } from '@/test/factories/session-factory';

/** Finds the pages on disk, so a new one is covered without being listed here. */
const pages = globSync('**/page.tsx', { cwd: import.meta.dirname });

const mockGetSession = vi.hoisted(() => vi.fn<() => Promise<SessionData | null>>());
const mockQuery = vi.hoisted(() => vi.fn());
const mockAuditLog = vi.hoisted(() => vi.fn());
vi.mock('@/server/lib/get-session', () => ({ getSession: mockGetSession }));
vi.mock('@/server/db', () => ({ db: { query: mockQuery, connect: mockQuery } }));
vi.mock('@/server/db/config', () => ({ config: { PILOT_MODE: true }, isProduction: false, isTest: true }));
vi.mock('@/server/lib/redis', () => ({ redis: null }));
vi.mock('@/server/services/audit', () => ({ auditService: { log: mockAuditLog } }));

const ID = '11111111-1111-1111-1111-111111111111';

describe('dashboard page access', () => {
  beforeEach(() => {
    vi.mocked(redirect).mockImplementation((url): never => {
      throw new Error(`NEXT_REDIRECT ${url}`);
    });
  });

  it('finds the pages', () => {
    expect(pages).toContain(path.join('notes', '[id]', 'page.tsx'));
  });

  describe.each(pages)('%s', (file) => {
    it.each([
      ['no session', null, '/login?reason=session_expired'],
      ['an unverified email', createMockSession({ emailVerified: false }), '/resend-verification'],
      ['an unconfirmed pilot account', createMockSession({ mustConfirmFictionalOnly: true }), '/confirm-fictional-only'],
      [
        'an unverified and unconfirmed account',
        createMockSession({ emailVerified: false, mustConfirmFictionalOnly: true }),
        '/resend-verification',
      ],
    ])('turns away %s before loading anything', async (_who, session, target) => {
      mockGetSession.mockResolvedValue(session);
      const page = (await import(path.join(import.meta.dirname, file))) as {
        default: (props: object) => Promise<unknown>;
      };

      const props = { params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({ patientId: ID }) };
      await expect(page.default(props)).rejects.toThrow(`NEXT_REDIRECT ${target}`);
      expect(mockQuery).not.toHaveBeenCalled();
      expect(mockAuditLog).not.toHaveBeenCalled();
    });
  });
});
