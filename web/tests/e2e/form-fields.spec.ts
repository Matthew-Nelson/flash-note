import { expect, test } from '@playwright/test';

import { fill, SHARED_USER_STATE } from './fixtures/web';

test.use({ storageState: SHARED_USER_STATE });

// Safari ignores the padding and minimum height of a dropdown it draws itself,
// and gives date fields a height of its own.
test.describe('Form fields', () => {
  test('dropdowns and dates are as tall as the fields beside them', { tag: '@webkit' }, async ({ page }) => {
    await page.goto('/dashboard/notes/new');
    const heights: Record<string, number> = {};
    for (const label of ['Note Type', 'Modality', /^Duration/, 'Visit date']) {
      const field = page.getByLabel(label);
      await expect(field).toBeVisible();
      heights[String(label)] = (await field.boundingBox())?.height ?? 0;
    }
    const all = Object.values(heights);
    expect(Math.min(...all), JSON.stringify(heights)).toBeGreaterThanOrEqual(44);
    expect(Math.max(...all) - Math.min(...all), JSON.stringify(heights)).toBeLessThanOrEqual(1);

    await page.goto('/dashboard/patients/new');
    const pronoun = page.getByLabel('Pronoun');
    await expect(pronoun).toBeVisible();
    expect((await pronoun.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });

  test('dropdown text fits on a small phone and when text is enlarged', { tag: '@webkit' }, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/dashboard/notes/new');
    const noteType = page.getByLabel('Note Type');
    await expect(noteType).toBeVisible();
    // A <select> doesn't report overflow, so compare with the width of its longest option
    const room = await noteType.evaluate(async (select: HTMLSelectElement) => {
      await document.fonts.ready;
      const style = getComputedStyle(select);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = style.font;
      const text = Math.max(...[...select.options].map((option) => context.measureText(option.text).width));
      return select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - text;
    });
    expect(room).toBeGreaterThanOrEqual(0);

    // Enlarging only the text leaves rem sizes as they are
    await noteType.evaluate((select) => { select.style.fontSize = '32px'; });
    expect((await noteType.boundingBox())?.height).toBeGreaterThanOrEqual(48);
  });

  test('an empty date does not look filled in', { tag: '@webkit' }, async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'Other browsers show the format, such as mm/dd/yyyy');
    await page.goto('/dashboard/patients/new');
    const dateOfBirth = page.getByLabel('Date of birth');
    await expect(dateOfBirth).toHaveCSS('color', 'rgba(0, 0, 0, 0)');

    await fill(dateOfBirth, '1980-05-01');
    await dateOfBirth.blur();
    await expect(dateOfBirth).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  });

  // Not in CI: WebKit on Linux has no date editor, only a text box that can't hold half a date
  test('a half-typed date, which is not saved, stays in sight', { tag: '@webkit' }, async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit' || process.platform !== 'darwin', 'Needs the date editor of WebKit on macOS');
    await page.goto('/dashboard/patients/new');
    const dateOfBirth = page.getByLabel('Date of birth');
    await dateOfBirth.click();
    await page.keyboard.type('05');
    await dateOfBirth.blur();
    expect(await dateOfBirth.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true);
    await expect(dateOfBirth).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  });
});
