import { expect, test, type Locator } from '@playwright/test';

import { signInNewUser } from './fixtures/web';
import { createPatient } from './helpers/db';

// Controls are smaller for a mouse. Unit tests see only class names, so the size is checked here.
test.describe('Touch targets', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

  async function expectTouchable(...controls: Locator[]) {
    for (const control of controls) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      expect(box?.height, String(control)).toBeGreaterThanOrEqual(44);
      expect(box?.width, String(control)).toBeGreaterThanOrEqual(44);
    }
  }

  test('controls are at least 44px where a coarse pointer exists', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'touch-targets' });
    for (let i = 0; i < 51; i++) await createPatient(user.id, { firstName: 'Pat', lastName: `Sample${i}` });

    await page.goto('/dashboard/patients');
    expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    const main = page.getByRole('main');
    await expectTouchable(
      page.getByRole('button', { name: 'Open navigation menu' }),
      main.getByRole('searchbox'),
      main.getByRole('link', { name: 'Add patient' }),
      main.getByRole('button', { name: /^Archive patient/ }).first(),
      main.getByRole('link', { name: 'Next' }),
    );

    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation menu' });
    await expectTouchable(
      drawer.getByRole('link', { name: 'New Note' }),
      drawer.getByRole('link', { name: 'Notes', exact: true }),
      drawer.getByRole('button', { name: 'Sign out' }),
    );

    await page.goto('/dashboard/notes/new');
    await expectTouchable(
      page.getByRole('link', { name: 'Go back' }),
      page.getByLabel('Note Type'),
      page.getByLabel(/^Duration/),
      page.getByLabel('Visit date'),
      page.getByRole('button', { name: 'Link patient' }),
      page.getByRole('button', { name: 'Generate Professional Note' }),
    );
  });
});
