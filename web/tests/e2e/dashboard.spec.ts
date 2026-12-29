import { test, expect } from '@playwright/test';

import { createPatient, createNote, createUser, uniqueWord } from './helpers/db';
import { SHARED_USER_STATE, fill, loginViaUI, signInNewUser } from './fixtures/web';

/**
 * Dashboard E2E tests: sidebar navigation, subscription banners, and sign out.
 */

test.describe('Sidebar navigation', () => {
  test.use({ storageState: SHARED_USER_STATE });

  for (const { link, url, heading } of [
    { link: 'Notes', url: '/dashboard/notes', heading: 'Notes' },
    { link: 'Patients', url: '/dashboard/patients', heading: 'Patients' },
    { link: 'Settings', url: '/dashboard/settings', heading: 'Account Settings' },
    { link: 'New Note', url: '/dashboard/notes/new', heading: 'New Note' },
  ]) {
    test(`${link} link opens ${url}`, async ({ page }) => {
      await page.goto('/dashboard');
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      await nav.getByRole('link', { name: link }).click();

      await expect(page).toHaveURL(url);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('banner').getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    });
  }

  test('Dashboard link returns to the dashboard', async ({ page }) => {
    await page.goto('/dashboard/settings');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Dashboard' }).click();
    await expect(page).toHaveURL('/dashboard');
  });
});

test.describe('Mobile navigation drawer', () => {
  test.use({ storageState: SHARED_USER_STATE, viewport: { width: 390, height: 800 } });

  test('holds focus while open and hands it back or on when it closes', async ({ page }) => {
    await page.goto('/dashboard');
    const menu = page.getByRole('button', { name: 'Open navigation menu' });
    const drawer = page.getByRole('dialog', { name: 'Navigation menu' });
    const close = drawer.getByRole('button', { name: 'Close navigation menu' });
    const main = page.locator('#main-content');

    // The click does nothing until React has hydrated the button
    await expect(async () => {
      await menu.click();
      await expect(close).toBeFocused({ timeout: 1000 });
    }).toPass();

    await page.keyboard.press('Shift+Tab');
    await expect(drawer.getByRole('button', { name: 'Sign out' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(menu).toBeFocused();

    // Notes has its own loading fallback, Settings shares one that has no <main>
    for (const [link, url] of [['Notes', '/dashboard/notes'], ['Settings', '/dashboard/settings']] as const) {
      await menu.click();
      await drawer.getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(url);
      await expect(main).toBeFocused();
      await expect(main).not.toHaveAttribute('aria-busy', 'true');
    }

    await menu.click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(drawer).toHaveCount(0);
    await expect(page.locator('[inert] #main-content')).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveCSS('overflow', 'hidden');
  });
});

test.describe('Subscription status', () => {
  test('a trialing account sees the days remaining', async ({ page }) => {
    await signInNewUser(page, {
      label: 'trial-banner',
      trialEndsAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
    });

    await expect(page.getByText('5 days remaining in your free trial. Upgrade to keep generating notes.')).toBeVisible();
  });

  test('an expired trial is told to subscribe', async ({ page }) => {
    await signInNewUser(page, { label: 'trial-ended', trialEndsAt: new Date(Date.now() - 60_000) });

    await expect(page.getByText('Your trial has ended. Subscribe to continue.')).toBeVisible();
    await page.getByRole('link', { name: 'View Plans' }).click();
    await expect(page).toHaveURL('/pricing');
  });

  test('an active subscription sees no trial banner', async ({ page }) => {
    await signInNewUser(page, { label: 'active', subscriptionStatus: 'active' });

    await expect(page.getByText('Your subscription is active.')).toBeVisible();
    await expect(page.getByText(/remaining in your free trial/)).toHaveCount(0);
  });

  test('returning from Stripe checkout shows a confirmation and cleans the URL', async ({ page }) => {
    await signInNewUser(page, { label: 'checkout-return' });
    await page.goto('/dashboard?success=true&session_id=cs_test_mock123');

    await expect(page.getByText('Subscription activated! Thank you for subscribing to FlashNote.')).toBeVisible();
    await expect(page).toHaveURL('/dashboard');
  });
});

test.describe('Sign Out', () => {
  test('signs out to the login page and the dashboard is closed afterwards', async ({ page }) => {
    await signInNewUser(page, { label: 'signout' });

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/login');

    await page.goto('/dashboard');
    await expect(page).toHaveURL('/login');
  });

  test('signs out while another page is still loading', async ({ page }) => {
    await signInNewUser(page, { label: 'signout-loading' });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let loading = false;
    await page.route('**/dashboard/patients?**', async (route) => {
      loading = true;
      await held;
      await route.abort();
    });
    await page.getByRole('link', { name: 'Patients', exact: true }).click();
    await expect.poll(() => loading).toBe(true);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/login');
    release();
  });

  test('keeps an edit that is still being saved', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'signout-saving' });
    const patient = await createPatient(user.id, { firstName: 'Test', lastName: uniqueWord('Saving') });
    await page.goto(`/dashboard/patients/${patient.id}`);
    await page.getByRole('button', { name: 'Edit patient context' }).click();
    const context = uniqueWord('context');
    await fill(page.getByRole('textbox', { name: 'Patient context' }), context);
    let sent = false;
    await page.route(`**/dashboard/patients/${patient.id}`, async (route) => {
      sent = true;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      await route.continue();
    });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => sent).toBe(true);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/login');
    await loginViaUI(page, user);
    await page.goto(`/dashboard/patients/${patient.id}`);
    await expect(page.getByText(context)).toBeVisible();
  });

  test('leaves nothing about the last patient in the page after signing out', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'signout-patient' });
    const lastName = uniqueWord('Leftover');
    const patient = await createPatient(user.id, { firstName: 'Test', lastName });
    await page.goto(`/dashboard/notes/new?patientId=${patient.id}`);
    expect(await page.content()).toContain(lastName);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    expect(await page.content()).not.toContain(lastName);
  });

  test('hides saved patient data while signing out, and shows it again if that fails', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'signout-hides' });
    const lastName = uniqueWord('Hidden');
    const patient = await createPatient(user.id, { firstName: 'Test', lastName });
    await page.goto(`/dashboard/patients/${patient.id}`);
    const name = page.getByRole('heading', { level: 1 });
    await expect(name).toContainText(lastName);
    const held = Promise.withResolvers<void>();
    await page.route('**/api/sign-out', async (route) => {
      await held.promise;
      await route.abort();
    }, { times: 1 });

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(name).toHaveText('Signing out…');
    await expect(page.getByText(lastName).filter({ visible: true })).toHaveCount(0);

    held.resolve();
    await expect(name).toContainText(lastName);
    await expect(page.getByRole('alert').filter({ hasText: 'sign' })).toBeVisible();
  });

  test('a different user signing in clears this one’s other windows, but the same user does not', async ({ context, page }) => {
    const first = await signInNewUser(page, { label: 'shared-first' });
    const second = await createUser({ label: 'shared-second' });
    await page.goto('/dashboard/notes/new');
    const notes = page.getByLabel('Session Notes');
    await fill(notes, 'Fictional shorthand');

    // What an expired session leaves behind
    await context.clearCookies();
    const other = await context.newPage();
    await loginViaUI(other, first);
    await expect(other.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    await expect(notes).toHaveValue('Fictional shorthand');

    await context.clearCookies();
    await loginViaUI(other, second);
    await expect(page).toHaveURL('/dashboard');
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toContainText(second.email);
    await expect(page.getByText(first.email)).toHaveCount(0);
  });

  test('a signed-out session token cannot be replayed', async ({ context, page }) => {
    await signInNewUser(page, { label: 'replay' });
    const sessionCookie = (await context.cookies()).find((c) => c.name === 'session_id');
    expect(sessionCookie).toBeDefined();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/login');

    // Put the old cookie back, as an attacker who copied it would.
    // Logout must have deleted the session row, not just the cookie.
    await context.addCookies([sessionCookie!]);
    await page.goto('/dashboard');

    // The proxy lets the cookie through, the DB lookup rejects it, and the layout
    // redirects with ?reason=session_expired. Assert the message rather than the
    // URL: SessionAlert strips the param from the address bar once it renders.
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('Your session has expired. Please sign in again.')).toBeVisible();
  });
});

test('recent work hides identifiers by default, scopes records and opens a linked follow-up', async ({ page }) => {
  const user = await signInNewUser(page, { label: 'recent' });
  const other = await createUser({ label: 'other' });
  const hidden = uniqueWord('Other');
  const foreign = await createPatient(other.id, { firstName: 'Test', lastName: hidden });
  await createNote(other.id, { patientId: foreign.id, subjective: 'Other visit' });
  const lastName = uniqueWord('Recent');
  const patient = await createPatient(user.id, { firstName: 'Test', lastName });
  const note = await createNote(user.id, { patientId: patient.id, subjective: 'Do not show visit text' });
  await expect(page.getByText(lastName, { exact: false })).toHaveCount(0);
  const reveal = page.getByRole('button', { name: 'Show records' });
  await reveal.click();
  const recent = page.getByRole('region', { name: 'Recent work' });
  await expect(recent.getByRole('link', { name: /Daily note/ })).toHaveAttribute('href', `/dashboard/notes/${note.id}`);
  await expect(recent).not.toContainText(hidden);
  await expect(recent).not.toContainText('Do not show visit text');
  await recent.getByRole('button', { name: 'Hide records' }).click();
  await expect(recent).not.toContainText(lastName);
  await reveal.click();
  await recent.getByRole('link', { name: `New note for Test ${lastName}` }).click();
  await expect(page.getByRole('textbox', { name: 'Patient', exact: true })).toHaveValue(`Test ${lastName}`);
});
