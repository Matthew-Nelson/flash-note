import { test, expect } from '@playwright/test';

import { SHARED_USER_STATE, fill, signInNewUser } from './fixtures/web';
import { deleteSessions } from './helpers/db';

/**
 * Navigation and routing E2E tests: protected-route redirects and auth-aware
 * routing. Route protection is security-critical (Rule 8).
 */

test.describe('Protected Routes (Unauthenticated)', () => {
  for (const path of [
    '/dashboard',
    '/dashboard/settings',
    '/dashboard/notes',
    '/dashboard/notes/new',
    '/dashboard/patients',
    '/dashboard/templates',
  ]) {
    test(`redirects ${path} to /login`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL('/login');
    });
  }

  test('a forged session cookie is rejected by the server, not just the proxy', async ({ context, page }) => {
    // The proxy only checks that a cookie exists; getSession() must reject an unknown token
    await context.addCookies([
      { name: 'session_id', value: 'forged-token', domain: 'localhost', path: '/' },
    ]);
    await page.goto('/dashboard');
    await expect(page).toHaveURL('/login');
    // The proxy leaves the cookie alone, so its absence shows that the server looked it up
    expect((await context.cookies()).map((c) => c.name)).not.toContain('session_id');
  });
});

test.describe('Authenticated Route Behavior', () => {
  test.use({ storageState: SHARED_USER_STATE });

  test('login page redirects to dashboard when already authenticated', async ({ page }) => {
    await page.goto('/login');
    await expect(page).toHaveURL('/dashboard');
  });

  test('signup page redirects to dashboard when already authenticated', async ({ page }) => {
    await page.goto('/signup');
    await expect(page).toHaveURL('/dashboard');
  });

  test('a signed-in user who opens a login link with a reason goes to the dashboard', async ({ page }) => {
    await page.goto('/login?reason=session_expired');
    await expect(page).toHaveURL('/dashboard');

    await page.goto('/dashboard/settings');
    await expect(page.getByRole('heading', { name: 'Account Settings', level: 1 })).toBeVisible();
  });

  test('settings is accessible when authenticated', async ({ page }) => {
    await page.goto('/dashboard/settings');
    await expect(page.getByRole('heading', { name: 'Account Settings', level: 1 })).toBeVisible();
  });
});

test.describe('A session that has ended', () => {
  const EXPIRED = 'Your session has expired. Please sign in again.';

  for (const path of ['/dashboard', '/dashboard/notes', '/login']) {
    test(`says nothing about it to someone who opens ${path} afresh`, async ({ context, page }) => {
      const user = await signInNewUser(page, { label: 'ended-fresh' });
      await deleteSessions(user.id);

      await page.goto(path);
      await expect(page).toHaveURL('/login');
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      await expect(page.getByText(EXPIRED)).toHaveCount(0);
      expect((await context.cookies()).map((c) => c.name)).not.toContain('session_id');
    });
  }

  for (const link of ['Sign in', 'Get Started']) {
    test(`says nothing about it to someone who follows ${link} from the home page`, async ({ page }) => {
      const user = await signInNewUser(page, { label: 'ended-home' });
      await deleteSessions(user.id);

      await page.goto('/');
      await page.getByRole('link', { name: link }).first().click();
      await expect(page).toHaveURL('/login');
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      await expect(page.getByText(EXPIRED)).toHaveCount(0);
    });
  }

  test('is explained after a full page load from inside the dashboard, and signup works afterwards', async ({ context, page }) => {
    const user = await signInNewUser(page, { label: 'ended-load' });
    await deleteSessions(user.id);

    await page.evaluate(() => window.location.assign('/dashboard/notes'));
    await expect(page.getByText(EXPIRED)).toBeVisible();
    await expect(page).toHaveURL('/login');
    expect((await context.cookies()).map((c) => c.name)).not.toContain('session_id');

    await page.getByRole('link', { name: 'Sign up' }).click();
    await expect(page).toHaveURL('/signup');
  });

  test('reaches the login page from a link inside the dashboard, and can sign in again', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'ended-link' });
    await deleteSessions(user.id);

    await page.getByRole('link', { name: 'Settings' }).click();
    await expect(page.getByText(EXPIRED)).toBeVisible();

    await fill(page.getByLabel('Email address'), user.email);
    await fill(page.getByLabel('Password'), user.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL('/dashboard');
  });
});

test.describe('Cross-Page Navigation Flows', () => {
  test('landing → signup → login → forgot password → login → signup', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('link', { name: 'Get Started' }).click();
    await expect(page).toHaveURL('/signup');

    await page.getByRole('link', { name: 'Sign in' }).click();
    await expect(page).toHaveURL('/login');

    await page.getByRole('link', { name: 'Forgot password?' }).click();
    await expect(page).toHaveURL('/forgot-password');

    await page.getByRole('link', { name: 'Back to login' }).click();
    await expect(page).toHaveURL('/login');

    await page.getByRole('link', { name: 'Sign up' }).click();
    await expect(page).toHaveURL('/signup');
  });
});
