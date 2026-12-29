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

/** As another tab would, while this one still shows the old page count. */
async function archiveOne(table: 'clinical_notes' | 'patients', userId: string): Promise<void> {
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  await client.query(
    `UPDATE ${table} SET archived_at = NOW() WHERE id = (SELECT id FROM ${table} WHERE user_id = $1 LIMIT 1)`,
    [userId],
  );
  await client.end();
}

async function setCreatedAt(userId: string, createdAt: string): Promise<void> {
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  await client.query('UPDATE clinical_notes SET created_at = $2 WHERE user_id = $1', [userId, createdAt]);
  await client.query('UPDATE patients SET created_at = $2 WHERE user_id = $1', [userId, createdAt]);
  await client.end();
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

// Always on different days from each other, so whatever zone the server is in,
// at least one of them differs from it.
for (const { timezoneId, day } of [
  { timezoneId: 'Pacific/Kiritimati', day: 'Jan 16, 2026' },
  { timezoneId: 'Pacific/Pago_Pago', day: 'Jan 14, 2026' },
]) {
  test.describe(`Created dates in ${timezoneId}`, () => {
    test.use({ timezoneId });

    test('are the day it was for the reader, on every list', async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
      page.on('pageerror', (error) => errors.push(error.message));
      const user = await signInNewUser(page, { label: 'created-dates' });
      const patient = await createPatient(user.id, { firstName: 'Test', lastName: 'Dates' });
      await createNote(user.id, { subjective: 'Knee pain.', patientId: patient.id });
      await setCreatedAt(user.id, '2026-01-15T10:30:00Z');

      for (const path of ['/dashboard/notes', '/dashboard/patients', `/dashboard/patients/${patient.id}`]) {
        await page.goto(path);
        await expect(page.getByRole('main').getByRole('table').getByText(day)).toBeVisible();
      }
      expect(errors.filter((text) => /hydrat/i.test(text))).toEqual([]);
    });
  });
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

  for (const list of [
    { name: 'notes', path: '/dashboard/notes', label: 'Notes pagination' },
    { name: 'patients', path: '/dashboard/patients', label: 'Pagination' },
  ] as const) {
    test(`${list.name}: paging from the keyboard keeps focus in the pager`, async ({ page }) => {
      const user = await signInNewUser(page, { label: `${list.name}-focus` });
      for (let i = 0; i < 101; i++) {
        if (list.name === 'notes') await createNote(user.id, { subjective: `Fictional visit ${i}.` });
        else await createPatient(user.id, { firstName: 'Pat', lastName: `Sample${i}` });
      }
      await page.goto(list.path);
      const pager = page.getByRole('navigation', { name: list.label, exact: true });
      const previous = pager.getByRole('link', { name: 'Previous' });
      const next = pager.getByRole('link', { name: 'Next' });

      await next.press('Enter');
      await expect(pager).toContainText('Page 2 of 3');
      await expect(next).toBeFocused();

      // The used link is gone on the last page, so the pager itself takes focus.
      await page.keyboard.press('Enter');
      await expect(pager).toContainText('Page 3 of 3');
      await expect(pager).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(previous).toBeFocused();

      await page.keyboard.press('Enter');
      await expect(pager).toContainText('Page 2 of 3');
      await expect(previous).toBeFocused();

      await page.keyboard.press('Enter');
      await expect(pager).toContainText('Page 1 of 3');
      await expect(pager).toBeFocused();
    });
  }

  test('a page past the end shows the last page and keeps the filter', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'past-the-end' });
    for (let i = 0; i < 51; i++) await createNote(user.id, { subjective: `Fictional visit ${i}.` });

    await page.goto('/dashboard/notes?noteType=daily_note&page=99');
    await expect(page).toHaveURL('/dashboard/notes?noteType=daily_note&page=2');
    await expect(page.getByRole('navigation', { name: 'Notes pagination' })).toContainText('Page 2 of 2');

    await page.goto('/dashboard/patients?page=99');
    await expect(page).toHaveURL('/dashboard/patients?page=1');
    await expect(page.getByRole('heading', { name: 'No patients yet' })).toBeVisible();
  });

  for (const list of [
    { name: 'notes', table: 'clinical_notes', path: '/dashboard/notes', label: 'Notes pagination' },
    { name: 'patients', table: 'patients', path: '/dashboard/patients', label: 'Pagination' },
  ] as const) {
    test(`${list.name}: paging into a page that no longer exists keeps focus in the pager`, async ({ page }) => {
      const user = await signInNewUser(page, { label: `${list.name}-emptied` });
      for (let i = 0; i < 101; i++) {
        if (list.name === 'notes') await createNote(user.id, { subjective: `Fictional visit ${i}.` });
        else await createPatient(user.id, { firstName: 'Pat', lastName: `Sample${i}` });
      }
      await page.goto(`${list.path}?page=2`);
      const pager = page.getByRole('navigation', { name: list.label, exact: true });
      const next = pager.getByRole('link', { name: 'Next' });
      await expect(next).toBeVisible();
      await archiveOne(list.table, user.id);

      await next.press('Enter');
      await expect(pager).toContainText('Page 2 of 2');
      await expect(pager).toBeFocused();
    });
  }
});

