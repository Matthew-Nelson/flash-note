import { test, expect, type Locator, type Page } from '@playwright/test';
import pg from 'pg';

import { signInNewUser } from './fixtures/web';
import { createNote, createPatient } from './helpers/db';
import { E2E_DATABASE_URL } from './setup/env';

/**
 * Paging the notes and patients lists from the keyboard and with a screen reader.
 */

/** Hold a list query open, so its loading state lasts long enough to observe. */
async function lockTable(table: 'clinical_notes' | 'patients'): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  await client.query('BEGIN');
  await client.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
  return async () => {
    await client.query('ROLLBACK');
    await client.end();
  };
}

async function expectLoadingAnnounced(
  page: Page,
  { table, message, next }: { table: 'clinical_notes' | 'patients'; message: string; next: Locator },
): Promise<void> {
  // Held from before the click: the same node must receive the text.
  const region = await page.getByRole('main').getByRole('status').first().elementHandle();
  if (!region) throw new Error('no status region');
  expect(await region.textContent()).toBe('');

  const unlock = await lockTable(table);
  try {
    await next.press('Enter');
    await expect.poll(() => region.textContent()).toBe(message);
    expect(await region.evaluate((node) => node.isConnected)).toBe(true);
    await expect(page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(1);
  } finally {
    await unlock();
  }
  await expect.poll(() => region.textContent()).toBe('');
}

test.describe('List pagination', () => {
  test('notes: each direction is one tab stop, keeps the filter and announces loading', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'notes-pager' });
    for (let i = 0; i < 51; i++) await createNote(user.id, { subjective: `Fictional visit ${i}.` });
    await page.goto('/dashboard/notes?noteType=daily_note');
    const pager = page.getByRole('navigation', { name: 'Notes pagination' });
    const previous = pager.getByRole('link', { name: 'Previous' });
    const next = pager.getByRole('link', { name: 'Next' });
    await expect(next).toBeVisible();
    await expect(previous).toHaveCount(0);
    expect((await next.boundingBox())?.height).toBeGreaterThanOrEqual(44);

    await next.focus();
    await page.keyboard.press('Tab');
    await expect(pager.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(next).toBeFocused();

    await expectLoadingAnnounced(page, { table: 'clinical_notes', message: 'Loading notes', next });
    await expect(page).toHaveURL('/dashboard/notes?noteType=daily_note&page=2');
    await expect(next).toHaveCount(0);

    await previous.press('Enter');
    await expect(page).toHaveURL('/dashboard/notes?noteType=daily_note&page=1');
    await expect(next).toBeVisible();
  });

  test('patients: an unavailable direction is not focusable and announces loading', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patients-pager' });
    for (let i = 0; i < 51; i++) await createPatient(user.id, { firstName: 'Pat', lastName: `Sample${i}` });
    await page.goto('/dashboard/patients');
    const pager = page.getByRole('navigation', { name: 'Pagination', exact: true });
    const previous = pager.getByRole('link', { name: 'Previous' });
    const next = pager.getByRole('link', { name: 'Next' });
    await expect(next).toBeVisible();
    await expect(pager.getByRole('link')).toHaveCount(1);

    await next.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(pager.locator(':focus')).toHaveCount(0);

    await expectLoadingAnnounced(page, { table: 'patients', message: 'Loading patients', next });
    await expect(page).toHaveURL('/dashboard/patients?page=2');
    await expect(pager.getByRole('link')).toHaveCount(1);
    await previous.focus();
    await page.keyboard.press('Tab');
    await expect(pager.locator(':focus')).toHaveCount(0);
    expect((await previous.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });
});
