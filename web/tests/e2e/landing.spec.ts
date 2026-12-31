import { test, expect } from '@playwright/test';

/**
 * Landing page E2E tests.
 *
 * Focus: Navigation works, CTAs lead to correct destinations.
 * Deleted: Pure visibility checks for marketing copy (breaks on content changes).
 */

test.describe('Landing Page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
  });

  test.describe('Navigation', () => {
    test('Pricing link navigates to pricing page', async ({ page }) => {
      await page.getByRole('navigation').getByRole('link', { name: 'Pricing' }).click();
      await expect(page).toHaveURL('/pricing');
    });

    test('Sign In link navigates to login page', async ({ page }) => {
      await page.getByRole('link', { name: 'Sign In' }).click();
      await expect(page).toHaveURL('/login');
    });

    test('Get Started link navigates to signup page', async ({ page }) => {
      await page.getByRole('link', { name: 'Get Started' }).click();
      await expect(page).toHaveURL('/signup');
    });
  });

  test.describe('Hero Section', () => {
    test('Start Free Trial CTA links to signup', async ({ page }) => {
      await page.getByRole('link', { name: 'Start Free Trial' }).first().click();
      await expect(page).toHaveURL('/signup');
    });
  });

  test.describe('Knee flexion example', () => {
    test('the slider and dragging the leg both update the note', async ({ page }) => {
      const note = page.getByRole('figure');
      const slider = page.getByRole('slider', { name: 'Bend the knee' });
      await slider.focus();
      await page.keyboard.press('Home');
      await expect(note).toContainText('Left knee flexion unchanged at 95°.');

      const stage = page.getByTestId('goniometer');
      await expect(stage.locator('canvas')).toBeVisible();
      const box = await stage.boundingBox();
      if (!box) throw new Error('The leg has no size');
      const knee = { x: box.x + box.width * 0.64, y: box.y + box.height * 0.46 };
      await page.mouse.move(knee.x, knee.y + 100);
      await page.mouse.down();
      await page.mouse.move(knee.x + 100, knee.y + 100, { steps: 8 });
      await page.mouse.up();
      await expect(slider).toHaveValue('140');
      await expect(note).toContainText('Left knee flexion improved from 95° to 140°.');
    });
  });

  test.describe('Footer', () => {
    test('Privacy Policy link navigates correctly', async ({ page }) => {
      await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy Policy' }).click();
      await expect(page).toHaveURL('/privacy');
    });

    test('Terms of Service link navigates correctly', async ({ page }) => {
      await page.getByRole('contentinfo').getByRole('link', { name: 'Terms of Service' }).click();
      await expect(page).toHaveURL('/terms');
    });
  });
});
