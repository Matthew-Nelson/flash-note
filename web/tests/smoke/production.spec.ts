import { test as base, expect } from '@playwright/test';

import { fill, signInNewUser } from '../e2e/fixtures/web';
import { GENERATED_NOTE } from './env';

/**
 * The main path through the production build, where the content security policy
 * is enforced. The e2e suite runs with NODE_ENV=test, even on a built app.
 */

const test = base.extend({
  // Checked after the test rather than in it: a blocked script usually makes the
  // test time out first, and the violation is what explains the timeout.
  page: async ({ page }, use) => {
    const problems: string[] = [];

    page.on('pageerror', (error) => problems.push(`Uncaught page error: ${error.message}`));
    // Without this, a missing or report-only policy would pass: it blocks nothing
    page.on('response', (response) => {
      if (response.request().resourceType() === 'document' && !response.headers()['content-security-policy']) {
        problems.push(`No enforced content security policy: ${response.url()}`);
      }
    });
    await page.exposeFunction('reportCspViolation', (violation: string) => {
      problems.push(`Content security policy violation: ${violation}`);
    });
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        const { reportCspViolation } = window as unknown as { reportCspViolation: (violation: string) => void };
        reportCspViolation(`${event.effectiveDirective} blocked ${event.blockedURI} on ${event.documentURI}`);
      });
    });

    await use(page);

    // The last page can still be loading, and what it loads can be blocked too
    await page.waitForLoadState('networkidle');
    expect(problems).toEqual([]);
  },
});

test('signs in, generates a note, saves it, opens it again and signs out', async ({ page }) => {
  await signInNewUser(page, { label: 'smoke' });

  await page.goto('/dashboard/notes/new');
  await fill(page.getByLabel('Session Notes'), 'Pt reports L knee pain 5/10 after stairs, no swelling, cont HEP');
  await page.getByRole('button', { name: 'Generate Professional Note' }).click();
  await expect(page.getByText(GENERATED_NOTE.subjective)).toBeVisible();

  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page).toHaveURL(/\/dashboard\/notes\/[0-9a-f-]{36}$/);
  const savedNoteUrl = page.url();

  await page.goto('/dashboard/notes');
  await page.getByRole('main').getByRole('table').getByRole('link').click();
  await expect(page).toHaveURL(savedNoteUrl);
  for (const text of Object.values(GENERATED_NOTE)) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});
