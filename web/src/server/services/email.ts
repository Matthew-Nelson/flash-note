import 'server-only';

import { Resend } from 'resend';

import { config, isDevelopment, isTest } from '@/server/db/config';
import { logger } from '@/server/lib/logger';

/**
 * Module-level Resend client singleton.
 * null when RESEND_API_KEY not configured (dev/test — emails logged to console).
 */
const resend = config.RESEND_API_KEY ? new Resend(config.RESEND_API_KEY) : null;

/**
 * Send email verification email to a new user.
 */
export async function sendVerificationEmail(email: string, token: string): Promise<void> {
  const verificationUrl = `${config.WEB_URL}/verify-email?token=${encodeURIComponent(token)}`;

  const subject = 'Verify your email for FlashNote';

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #17372f; margin: 0; padding: 0; background-color: #f8f8f2;">
  <div style="max-width: 560px; margin: 0 auto; padding: 32px 16px;">
    <!-- Wordmark -->
    <div style="text-align: center; margin-bottom: 32px;">
      <span style="font-size: 28px; font-weight: 700; color: #17372f;">FlashNote</span>
    </div>

    <!-- Main Card -->
    <div style="background-color: #ffffff; padding: 24px; border-radius: 12px; border: 1px solid #d6ded7;">
      <h1 style="color: #17372f; margin: 0 0 16px 0; font-size: 24px; font-weight: 600;">Welcome to FlashNote!</h1>

      <p style="margin: 0 0 24px 0; color: #495f55; font-size: 16px;">Verify your email address to finish setting up your FlashNote account.</p>

      <!-- CTA Button -->
      <div style="text-align: center; margin: 32px 0;">
        <a href="${verificationUrl}" style="display: inline-block; background-color: #17614f; color: #ffffff; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Verify Email Address</a>
      </div>

      <p style="margin: 24px 0 0 0; font-size: 14px; color: #58695f;">This link expires in 24 hours for security.</p>
    </div>

    <!-- Footer -->
    <div style="text-align: center; margin-top: 32px; padding-top: 24px;">
      <p style="font-size: 13px; color: #495f55; margin: 0 0 8px 0;">Didn't create a FlashNote account? You can safely ignore this email.</p>
      <p style="font-size: 12px; color: #495f55; margin: 16px 0 0 0;">If the button doesn't work, open this link:</p>
      <p style="font-size: 12px; word-break: break-all; margin: 4px 0 0 0;"><a href="${verificationUrl}" style="color: #17614f; text-decoration: underline;">${verificationUrl}</a></p>
    </div>

    <!-- Company Footer -->
    <div style="text-align: center; margin-top: 40px; padding-top: 24px; border-top: 1px solid #d6ded7;">
      <p style="font-size: 12px; color: #495f55; margin: 0;">FlashNote - AI-powered documentation for physical therapists</p>
    </div>
  </div>
</body>
</html>
  `.trim();

  const text = `
Welcome to FlashNote!

Verify your email address to finish setting up your FlashNote account:
${verificationUrl}

This link expires in 24 hours for security.

---

Didn't create a FlashNote account? You can safely ignore this email.

FlashNote - AI-powered documentation for physical therapists
  `.trim();

  await sendEmail(email, subject, html, text);
}

/**
 * Send password reset email.
 */
export async function sendPasswordResetEmail(email: string, token: string): Promise<void> {
  const resetUrl = `${config.WEB_URL}/reset-password?token=${encodeURIComponent(token)}`;

  const subject = 'Reset your FlashNote password';

  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #17372f; margin: 0; padding: 0; background-color: #f8f8f2;">
  <div style="max-width: 560px; margin: 0 auto; padding: 32px 16px;">
    <!-- Wordmark -->
    <div style="text-align: center; margin-bottom: 32px;">
      <span style="font-size: 28px; font-weight: 700; color: #17372f;">FlashNote</span>
    </div>

    <!-- Main Card -->
    <div style="background-color: #ffffff; padding: 24px; border-radius: 12px; border: 1px solid #d6ded7;">
      <h1 style="color: #17372f; margin: 0 0 16px 0; font-size: 24px; font-weight: 600;">Reset Your Password</h1>

      <p style="margin: 0 0 24px 0; color: #495f55; font-size: 16px;">We received a request to reset your FlashNote password. Click the button below to create a new password and get back to your documentation.</p>

      <!-- CTA Button -->
      <div style="text-align: center; margin: 32px 0;">
        <a href="${resetUrl}" style="display: inline-block; background-color: #17614f; color: #ffffff; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Reset Password</a>
      </div>

      <!-- Security Warning -->
      <div style="background-color: #fffbeb; border-left: 4px solid #8c4e09; padding: 12px 16px; border-radius: 0 8px 8px 0; margin: 24px 0;">
        <p style="margin: 0; font-size: 14px; color: #804104; font-weight: 500;">This link expires in 15 minutes for your security.</p>
      </div>

      <p style="margin: 16px 0 0 0; font-size: 14px; color: #58695f;">If you didn't request this reset, no action is needed. Your password will remain unchanged.</p>
    </div>

    <!-- Footer -->
    <div style="text-align: center; margin-top: 32px; padding-top: 24px;">
      <p style="font-size: 12px; color: #495f55; margin: 0;">If the button doesn't work, open this link:</p>
      <p style="font-size: 12px; word-break: break-all; margin: 4px 0 0 0;"><a href="${resetUrl}" style="color: #17614f; text-decoration: underline;">${resetUrl}</a></p>
    </div>

    <!-- Company Footer -->
    <div style="text-align: center; margin-top: 40px; padding-top: 24px; border-top: 1px solid #d6ded7;">
      <p style="font-size: 12px; color: #495f55; margin: 0;">FlashNote - AI-powered documentation for physical therapists</p>
    </div>
  </div>
</body>
</html>
  `.trim();

  const text = `
Reset Your Password

We received a request to reset your FlashNote password.

Click this link to create a new password:
${resetUrl}

IMPORTANT: This link expires in 15 minutes for your security.

If you didn't request this reset, no action is needed. Your password will remain unchanged.

---

FlashNote - AI-powered documentation for physical therapists
  `.trim();

  await sendEmail(email, subject, html, text);
}

/**
 * Tell the pilot operator that an invite was redeemed. Identifies the tester
 * by role and user ID only, never by email address.
 */
export async function sendPilotInviteRedeemedEmail(role: 'pt' | 'recruiter', userId: string): Promise<void> {
  if (!config.PILOT_ALERT_EMAIL) return;

  const text = `A ${role} pilot invite was redeemed.\n\nUser ID: ${userId}\n\nIf you did not expect this, disable the account with the operator CLI.`;
  await sendEmail(
    config.PILOT_ALERT_EMAIL,
    'FlashNote pilot invite redeemed',
    `<p>${text.replaceAll('\n\n', '</p><p>')}</p>`,
    text,
  );
}

/**
 * Internal: send email via Resend, or log to console in dev mode.
 */
async function sendEmail(
  to: string,
  subject: string,
  html: string,
  text: string
): Promise<void> {
  if (!resend) {
    if (!isDevelopment && !isTest) {
      throw new Error('Email service not configured in production');
    }
    logger.info({ source: 'email_service', subject, to: '[redacted]' }, 'Dev mode: email logged (Resend not configured)');
    return;
  }

  const from = `${config.EMAIL_FROM_NAME} <${config.EMAIL_FROM_ADDRESS}>`;

  const { error } = await resend.emails.send({
    from,
    to,
    subject,
    html,
    text,
  });

  if (error) {
    const emailError = new Error(`Failed to send email: ${error.message}`, { cause: error });
    logger.error({ err: emailError, source: 'email_service', errorType: 'send_failed' }, 'Email send failed');
    throw emailError;
  }
}
