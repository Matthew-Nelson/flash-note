import { test, expect, type BrowserContext, type Request } from '@playwright/test';

import { fill, signInNewUser } from './fixtures/web';
import { breakSessionLookups, restoreSessionLookups, uniqueWord } from './helpers/db';

/**
 * The database is down and then comes back. The breakage is shared by the whole
 * server, so these run in order, after every other spec (playwright.config.ts).
 */
test.describe.configure({ mode: 'default' });

const UNAVAILABLE =
  "FlashNote is temporarily unavailable. You're still signed in. Please try again in a few minutes.";

async function hasSessionCookie(context: BrowserContext): Promise<boolean> {
  return (await context.cookies()).some((c) => c.name === 'session_id' && c.value !== '');
}

test.afterEach(async () => {
  await restoreSessionLookups();
});

test('a page load says the outage is temporary, and Try Again recovers it', async ({ context, page }) => {
  await signInNewUser(page, { label: 'outage-load' });
  await breakSessionLookups();

  await page.goto('/dashboard/settings');
  await expect(page.getByText(UNAVAILABLE)).toBeVisible();
  await expect(page).toHaveURL('/dashboard/settings');
  await expect(page.getByRole('heading', { name: 'Account Settings' })).toHaveCount(0);

  // The first error stays on screen until the refetch ends, so seeing it proves nothing
  // The browser can abort the failed refetch partway, and then finished() never resolves
  const isRefetch = (request: Request) => request.method() === 'GET' && request.url().includes('/dashboard/settings');
  const refetchEnded = Promise.race([
    page.waitForEvent('requestfinished', isRefetch),
    page.waitForEvent('requestfailed', isRefetch),
  ]);
  await page.getByRole('button', { name: 'Try Again' }).click();
  await refetchEnded;
  await expect(page.getByText(UNAVAILABLE)).toBeVisible();
  expect(await hasSessionCookie(context)).toBe(true);

  await restoreSessionLookups();
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.getByRole('heading', { name: 'Account Settings', level: 1 })).toBeVisible();
});

test('a link inside the dashboard fails in place, and Try Again recovers it', async ({ page }) => {
  await signInNewUser(page, { label: 'outage-link' });
  await breakSessionLookups();

  await page.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByText(UNAVAILABLE)).toBeVisible();

  await restoreSessionLookups();
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.getByRole('heading', { name: 'Account Settings', level: 1 })).toBeVisible();
});

test('a login link with a reason keeps the session', async ({ context, page }) => {
  await signInNewUser(page, { label: 'outage-login-link' });
  await breakSessionLookups();

  await page.goto('/login?reason=session_expired');
  await expect(page.getByText(UNAVAILABLE)).toBeVisible();
  expect(await hasSessionCookie(context)).toBe(true);
});

test('a form keeps what was typed and can be submitted once the outage ends', async ({ page }) => {
  await signInNewUser(page, { label: 'outage-form' });
  await page.goto('/dashboard/patients/new');
  const lastName = uniqueWord('Outage');
  await fill(page.getByLabel(/First name/), 'Test');
  await fill(page.getByLabel(/Last name/), lastName);
  await breakSessionLookups();

  await page.getByRole('button', { name: 'Save patient' }).click();
  await expect(page.getByText(UNAVAILABLE)).toBeVisible();
  await expect(page.getByLabel(/Last name/)).toHaveValue(lastName);

  await restoreSessionLookups();
  await page.getByRole('button', { name: 'Save patient' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(lastName);
});

test('signing out still clears the cookie', async ({ context, page }) => {
  await signInNewUser(page, { label: 'outage-sign-out' });
  await breakSessionLookups();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(await hasSessionCookie(context)).toBe(false);
});

test('signing out from the error page says when the clipboard could not be cleared', async ({ context, page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  await signInNewUser(page, { label: 'outage-clipboard' });
  await breakSessionLookups();

  await page.getByRole('link', { name: 'Templates' }).click();
  await page.getByRole('button', { name: 'Return to sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'clipboard' })).toBeVisible();
  await expect(page).toHaveURL('/login');
  expect(await hasSessionCookie(context)).toBe(false);
});

test('the error page stays and offers another try when the sign-out response is lost', async ({ context, page }) => {
  await signInNewUser(page, { label: 'outage-lost-sign-out' });
  await breakSessionLookups();
  await page.getByRole('link', { name: 'Templates' }).click();
  await expect(page.getByText(UNAVAILABLE)).toBeVisible();

  let lost = false;
  await page.route('**/*', (route) => {
    if (lost || !route.request().headers()['next-action']) return route.fallback();
    lost = true;
    return route.abort();
  });
  await page.getByRole('button', { name: 'Return to sign in' }).click();
  await expect(page.getByText('We couldn’t confirm that you’re signed out. Refresh the page and try again.')).toBeVisible();
  expect(await hasSessionCookie(context)).toBe(true);

  await page.getByRole('button', { name: 'Return to sign in' }).click();
  await expect(page).toHaveURL('/login');
  expect(await hasSessionCookie(context)).toBe(false);
});

