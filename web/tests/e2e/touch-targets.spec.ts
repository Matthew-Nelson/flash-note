import { expect, test, type Locator } from '@playwright/test';

import { fill, signInNewUser } from './fixtures/web';
import { createNote, createPatient } from './helpers/db';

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
      page.getByRole('button', { name: 'Dictate' }),
      page.getByRole('button', { name: 'Generate Professional Note' }),
    );
  });

  test('a tap low on Unlink patient unlinks, and does not open the patient below it', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'touch-unlink' });
    await createPatient(user.id, { firstName: 'Test', lastName: 'Unlink' });
    await page.goto('/dashboard/notes/new');
    await page.getByRole('button', { name: 'Link patient' }).click();
    await fill(page.getByRole('combobox', { name: 'Search patients by name' }), 'Unlink');
    await page.getByRole('option', { name: /Test Unlink/ }).click();

    const box = (await page.getByRole('button', { name: 'Unlink patient' }).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height - 3);
    await expect(page.getByRole('button', { name: 'Link patient', exact: true })).toBeVisible();
    await expect(page).toHaveURL('/dashboard/notes/new');
  });

  test('the patients list fits just above the phone layout', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'touch-landscape' });
    await createPatient(user.id, { firstName: 'Test', lastName: 'Landscape' });
    for (const width of [640, 667]) {
      await page.setViewportSize({ width, height: 375 });
      await page.goto('/dashboard/patients');
      const table = page.getByRole('table');
      await expect(table).toBeVisible();
      const hidden = await table.evaluate((element) => element.parentElement!.scrollWidth - element.parentElement!.clientWidth);
      expect(hidden, `${width}px`).toBe(0);
    }
  });

  test('links in a phone list row have a 44px touch area', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const user = await signInNewUser(page, { label: 'touch-rows' });
    const patient = await createPatient(user.id, { firstName: 'Test', lastName: 'Rows' });
    for (const subjective of ['First visit.', 'Second visit.']) await createNote(user.id, { subjective, patientId: patient.id });
    await page.goto('/dashboard/notes');
    for (const row of [0, 1]) {
      for (const name of ['Visit undated', 'Test Rows']) {
        const link = page.getByRole('table').getByRole('link', { name }).nth(row);
        await expect(link).toBeVisible();
        const height = await link.evaluate((element) => {
          const { left, top, bottom, width } = element.getBoundingClientRect();
          let hits = 0;
          for (let y = top - 30; y < bottom + 30; y++) {
            if (element.contains(document.elementFromPoint(left + width / 2, y))) hits++;
          }
          return hits;
        });
        expect(height, `${name}, row ${row + 1}`).toBeGreaterThanOrEqual(43);
      }
    }
  });
});

test.describe('Tab order on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('follows the layout on Home and in the new note patient row', async ({ page }) => {
    await signInNewUser(page, { label: 'tab-order' });
    const box = async (locator: Locator) => (await locator.boundingBox())!;

    const generate = page.getByRole('main').getByRole('link', { name: 'Generate Professional Note' });
    await generate.focus();
    await page.keyboard.press('Tab');
    const add = page.getByRole('main').getByRole('link', { name: 'Add a Patient' });
    await expect(add).toBeFocused();
    expect((await box(add)).x).toBeGreaterThan((await box(generate)).x);

    await page.goto('/dashboard/notes/new');
    const link = page.getByRole('button', { name: 'Link patient' });
    const patient = page.getByLabel('Patient', { exact: true });
    await link.focus();
    await page.keyboard.press('Tab');
    await expect(patient).toBeFocused();
    expect((await box(patient)).y).toBeGreaterThan((await box(link)).y);
  });
});
