// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';

const mockConfig = vi.hoisted((): Record<string, string | undefined> => ({
  RESEND_API_KEY: 'test-api-key',
  WEB_URL: 'https://app.flashnote.test',
  EMAIL_FROM_NAME: 'FlashNote',
  EMAIL_FROM_ADDRESS: 'noreply@flashnote.test',
}));

// Mock config with RESEND_API_KEY set (production-like)
vi.mock('@/server/db/config', () => ({
  config: mockConfig,
  isDevelopment: false,
  isTest: false,
}));

// Track calls to resend.emails.send via a global holder
// vi.hoisted runs before vi.mock and makes the variable available in the factory
const mockSend = vi.hoisted(() => vi.fn());

vi.mock('resend', () => ({
  Resend: class MockResend {
    emails = { send: mockSend };
  },
}));

import { sendPilotInviteRedeemedEmail, sendVerificationEmail, sendPasswordResetEmail } from './email';

describe('email service', () => {
  describe('sendVerificationEmail', () => {
    it('sends email with correct parameters', async () => {
      mockSend.mockResolvedValueOnce({ error: null });

      await sendVerificationEmail('user@example.com', 'test-token-123');

      expect(mockSend).toHaveBeenCalledTimes(1);
      const call = mockSend.mock.calls[0][0] as Record<string, string>;
      expect(call.from).toBe('FlashNote <noreply@flashnote.test>');
      expect(call.to).toBe('user@example.com');
      expect(call.subject).toContain('Verify your email');
      expect(call.html).toContain('test-token-123');
      expect(call.text).toContain('test-token-123');
    });

    it('includes correct verification URL', async () => {
      mockSend.mockResolvedValueOnce({ error: null });

      await sendVerificationEmail('user@example.com', 'abc+/=123');

      const call = mockSend.mock.calls[0][0] as Record<string, string>;
      expect(call.html).toContain('https://app.flashnote.test/verify-email?token=abc%2B%2F%3D123');
    });
  });

  describe('sendPasswordResetEmail', () => {
    it('sends email with correct parameters', async () => {
      mockSend.mockResolvedValueOnce({ error: null });

      await sendPasswordResetEmail('user@example.com', 'reset-token-456');

      expect(mockSend).toHaveBeenCalledTimes(1);
      const call = mockSend.mock.calls[0][0] as Record<string, string>;
      expect(call.from).toBe('FlashNote <noreply@flashnote.test>');
      expect(call.to).toBe('user@example.com');
      expect(call.subject).toContain('Reset your FlashNote password');
      expect(call.html).toContain('reset-token-456');
      expect(call.html).toContain('15 minutes');
    });
  });

  it.each([
    ['verify-email', sendVerificationEmail],
    ['reset-password', sendPasswordResetEmail],
  ] as const)('uses a solid, readable action and a clickable fallback for %s', async (path, send) => {
    mockSend.mockResolvedValueOnce({ error: null });

    await send('user@example.com', 'abc+/=123');

    const call = mockSend.mock.calls[0][0] as Record<string, string>;
    const url = `https://app.flashnote.test/${path}?token=abc%2B%2F%3D123`;
    const html = new DOMParser().parseFromString(call.html, 'text/html');
    const [action, fallback] = html.querySelectorAll<HTMLAnchorElement>('a');

    expect(action.style.backgroundColor).toBe('rgb(23, 97, 79)');
    expect(action.style.color).toBe('rgb(255, 255, 255)');
    expect(action.href).toBe(url);
    expect(fallback?.href).toBe(url);
    expect(call.text).toContain(url);
  });

  describe('sendPilotInviteRedeemedEmail', () => {
    it('sends the operator the role and user ID', async () => {
      mockConfig.PILOT_ALERT_EMAIL = 'operator@example.test';
      mockSend.mockResolvedValueOnce({ error: null });

      await sendPilotInviteRedeemedEmail('pt', 'user-id-1');

      const call = mockSend.mock.calls[0][0] as Record<string, string>;
      expect(call.to).toBe('operator@example.test');
      expect(call.text).toContain('A pt pilot invite was redeemed.');
      expect(call.text).toContain('user-id-1');
    });

    it('sends nothing when no operator address is set', async () => {
      delete mockConfig.PILOT_ALERT_EMAIL;
      await sendPilotInviteRedeemedEmail('pt', 'user-id-1');
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('error handling', () => {
    it('throws on Resend error', async () => {
      mockSend.mockResolvedValueOnce({
        error: { name: 'validation_error', message: 'Invalid recipient' },
      });

      await expect(
        sendVerificationEmail('bad@example.com', 'token')
      ).rejects.toThrow('Failed to send email: Invalid recipient');
    });
  });
});
