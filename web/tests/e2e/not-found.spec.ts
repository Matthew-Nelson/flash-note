import { test, expect } from '@playwright/test';

test.describe('Page not found', () => {
  test('returns 404 and a figure that can be helped up', async ({ page }) => {
    const response = await page.goto('/no-such-page');
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.getByTestId('limp-figure').locator('canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Help it up' }).click();
    await expect(page.getByText('Tolerated standing for one second.')).toBeVisible();
    await page.getByRole('link', { name: 'Return to home' }).click();
    await expect(page).toHaveURL('/');
  });

  test('is a still drawing with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/no-such-page', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('limp-figure').locator('svg')).toBeVisible();
    await expect(page.getByTestId('limp-figure').locator('canvas')).toHaveCount(0);
  });
});
