import { test, expect } from '@playwright/test';

import { fill, recordUrls, signInNewUser } from './fixtures/web';
import { createNote, createPatient, setPatientContext, uniqueWord } from './helpers/db';

/**
 * Patient workflows: create, find, start a note for, and archive a patient.
 */

test.describe('Patients', () => {
  test('creating a patient opens their record and lists them', { tag: '@webkit' }, async ({ page }) => {
    await signInNewUser(page, { label: 'patient-create' });
    const firstName = uniqueWord('Ada');
    const lastName = uniqueWord('Lovelace');

    await page.goto('/dashboard/patients');
    // The empty list repeats the header's Add patient CTA; take the header one
    await page.getByRole('link', { name: 'Add patient' }).first().click();
    await expect(page).toHaveURL('/dashboard/patients/new');

    await fill(page.getByLabel('First name'), firstName);
    await fill(page.getByLabel('Last name'), lastName);
    await fill(page.getByLabel('Patient context'), 'Chronic L knee pain.');
    await page.getByRole('button', { name: 'Save patient' }).click();

    await expect(page).toHaveURL(/\/dashboard\/patients\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('main').getByRole('heading', { name: `${firstName} ${lastName}` })).toBeVisible();
    await expect(page.getByText('Chronic L knee pain.')).toBeVisible();

    await page.goto('/dashboard/patients');
    await expect(page.getByRole('link', { name: `${firstName} ${lastName}` })).toBeVisible();
  });

  test('search narrows the patient list', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-search' });
    const match = uniqueWord('Match');
    const other = uniqueWord('Other');
    await createPatient(user.id, { firstName: 'Pat', lastName: match });
    await createPatient(user.id, { firstName: 'Pat', lastName: other });

    await page.goto('/dashboard/patients');
    const search = page.getByLabel('Search patients');
    await expect(page.getByRole('link', { name: `Pat ${other}` })).toBeVisible();
    await fill(search, match);

    await expect(page.getByRole('status').filter({ hasText: '1 patient found' })).toBeAttached();
    await expect(page.getByRole('link', { name: `Pat ${match}` })).toBeVisible();
    await expect(page.getByRole('link', { name: `Pat ${other}` })).toHaveCount(0);
    await expect(search).toBeFocused();

    await search.fill('');
    await expect(page.getByRole('link', { name: `Pat ${other}` })).toBeVisible();
  });

  test('a search term never reaches a URL, including while paging, and is gone on Back', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-search-url' });
    const term = uniqueWord('Paged');
    for (let i = 0; i < 51; i++) await createPatient(user.id, { firstName: 'Pat', lastName: `${term}${i}` });
    const urls = recordUrls(page);

    await page.goto('/dashboard/patients?page=2');
    const search = page.getByLabel('Search patients');
    await fill(search, term);
    await search.press('Enter');
    const pager = page.getByRole('navigation', { name: 'Search results pagination' });
    await expect(pager).toContainText('Page 1 of 2 · 51 patients');
    await expect(page.getByRole('row')).toHaveCount(51); // header + 50
    await pager.getByRole('button', { name: 'Next' }).click();
    await expect(pager).toContainText('Page 2 of 2 · 51 patients');
    await expect(page.getByRole('row')).toHaveCount(2);
    await expect(search).toHaveValue(term);
    await expect(pager.getByRole('button', { name: 'Next' })).toBeFocused();
    await expect(page).toHaveURL('/dashboard/patients?page=2');

    await page.getByRole('row').getByRole('link').click();
    await expect(page).toHaveURL(/\/dashboard\/patients\/[0-9a-f-]{36}$/);
    await page.goBack();
    await expect(page).toHaveURL('/dashboard/patients?page=2');
    await expect(search).toHaveValue('');

    // Proves the recorder saw the search requests
    expect(urls.filter((url) => url.endsWith('/dashboard/patients?page=2')).length).toBeGreaterThan(2);
    expect(urls.filter((url) => url.toLowerCase().includes(term.toLowerCase()))).toEqual([]);
  });

  test('the sidebar link for the current list clears a search', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-search-sidebar' });
    const match = uniqueWord('Match');
    const other = uniqueWord('Other');
    await createPatient(user.id, { firstName: 'Pat', lastName: match });
    await createPatient(user.id, { firstName: 'Pat', lastName: other });
    await page.goto('/dashboard/patients');
    const search = page.getByLabel('Search patients');
    await fill(search, match);
    await expect(page.getByRole('link', { name: `Pat ${match}` })).toBeVisible();
    await expect(page.getByRole('link', { name: `Pat ${other}` })).toHaveCount(0);

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Patients' }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByRole('link', { name: `Pat ${match}` })).toBeVisible();
    await expect(page.getByRole('link', { name: `Pat ${other}` })).toBeVisible();
  });

  test('an old ?q= link shows the whole list and loses the term', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-old-link' });
    const lastName = uniqueWord('Listed');
    await createPatient(user.id, { firstName: 'Pat', lastName });

    await page.goto(`/dashboard/patients?q=${uniqueWord('Absent')}`);
    await expect(page).toHaveURL('/dashboard/patients');
    await expect(page.getByRole('link', { name: `Pat ${lastName}` })).toBeVisible();
    await expect(page.getByLabel('Search patients')).toHaveValue('');
  });

  test('signing out clears a search before the session ends (Rule 4)', { tag: '@webkit' }, async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-search-logout' });
    const lastName = uniqueWord('Private');
    await createPatient(user.id, { firstName: 'Pat', lastName });
    await page.goto('/dashboard/patients');
    const search = page.getByLabel('Search patients');
    await fill(search, lastName);
    const status = page.getByRole('status').filter({ hasText: 'patient found' });
    await expect(status).toBeAttached();

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('flashnote:logout')));
    await expect(search).toHaveValue('');
    await expect(status).toHaveCount(0);
  });

  test('archiving a patient from search results removes them', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-search-archive' });
    const lastName = uniqueWord('Archived');
    await createPatient(user.id, { firstName: 'Alan', lastName });
    await createPatient(user.id, { firstName: 'Kept', lastName });
    await page.goto('/dashboard/patients');
    await fill(page.getByLabel('Search patients'), lastName);
    await expect(page.getByRole('status').filter({ hasText: '2 patients found' })).toBeAttached();

    await page.getByRole('button', { name: `Archive patient Alan ${lastName}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Archive patient' }).click();
    await expect(page.getByRole('link', { name: `Alan ${lastName}` })).toHaveCount(0);
    await expect(page.getByRole('link', { name: `Kept ${lastName}` })).toBeVisible();
  });

  test.describe('linking a patient in a Pacific browser', () => {
    test.use({ timezoneId: 'America/Los_Angeles' });

    test('links an existing patient from the editor and saves to that record', async ({ page }) => {
      const user = await signInNewUser(page, { label: 'link-patient' });
      const lastName = uniqueWord('River');
      await createPatient(user.id, { firstName: 'Test', lastName, dateOfBirth: '1984-06-12' });
      await page.goto('/dashboard/notes/new');
      const notes = page.getByLabel('Session Notes');
      await fill(notes, 'Session shorthand before linking');
      await page.getByRole('button', { name: 'Link patient' }).click();
      const search = page.getByRole('combobox', { name: 'Search patients by name' });
      await fill(search, lastName);
      await expect(page.getByRole('option', { name: `Test ${lastName} DOB 6/12/1984` })).toBeVisible();
      await search.press('Enter');
      await expect(page.getByRole('textbox', { name: 'Patient', exact: true })).toHaveValue(`Test ${lastName}`);
      await expect(page.getByRole('complementary', { name: 'Patient context' })).toContainText('DOB 6/12/1984');
      await expect(notes).toHaveValue('Session shorthand before linking');
      await page.getByRole('button', { name: 'Generate Professional Note' }).click();
      await page.getByRole('button', { name: 'Save note' }).click();
      await expect(page.getByRole('heading', { name: `Daily Note — Test ${lastName}` })).toBeVisible();
    });

  });

  test('adds a patient without leaving the draft and clears the link on logout', { tag: '@webkit' }, async ({ page }) => {
    await signInNewUser(page, { label: 'create-inline' });
    await page.goto('/dashboard/notes/new');
    const notes = page.getByLabel('Session Notes');
    await fill(notes, 'Shorthand entered before registration');
    await page.getByRole('button', { name: 'Link patient' }).click();
    await page.getByRole('button', { name: 'Add patient' }).click();
    await fill(page.getByLabel('First name'), 'Test');
    await fill(page.getByLabel('Last name'), 'Example');
    await fill(page.getByLabel('Patient context'), 'Previous visit context');
    await page.getByRole('button', { name: 'Save patient' }).click();
    await expect(page.getByText('Previous visit context')).toBeVisible();
    await expect(notes).toHaveValue('Shorthand entered before registration');
    await expect(page).toHaveURL('/dashboard/notes/new');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('flashnote:logout')));
    await expect(page.getByText('Previous visit context')).toHaveCount(0);
    await expect(notes).toHaveValue('');
  });

  test('a note started from a patient is reviewed, saved, and listed on their record', { tag: '@webkit' }, async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-note' });
    const lastName = uniqueWord('Hopper');
    const patient = await createPatient(user.id, { firstName: 'Grace', lastName });

    await page.goto(`/dashboard/patients/${patient.id}`);
    await page.getByRole('main').getByRole('link', { name: 'New note', exact: true }).click();
    await expect(page).toHaveURL(`/dashboard/notes/new?patientId=${patient.id}`);
    await expect(page.getByRole('textbox', { name: /^Patient/ })).toHaveValue(`Grace ${lastName}`);

    await fill(page.getByLabel('Session Notes'), 'Pt reports R shoulder pain 3/10');
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();

    // The review replaces the form, and an edit made here is what gets saved
    await expect(page.getByLabel('Session Notes')).toBeHidden();
    await page.getByRole('button', { name: 'Edit Subjective section' }).click();
    await page.getByRole('textbox', { name: 'Edit Subjective section content' }).fill('Edited during review.');
    await page.getByRole('button', { name: 'Save Subjective section' }).click();
    await page.getByRole('button', { name: 'Save note' }).click();

    await expect(page).toHaveURL(/\/dashboard\/notes\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: `Daily Note — Grace ${lastName}` })).toBeVisible();
    await expect(page.getByText('Edited during review.')).toBeVisible();

    await page.goto(`/dashboard/patients/${patient.id}`);
    const notes = page.getByRole('table', { name: 'Notes for this patient' });
    await expect(notes.getByRole('row')).toHaveCount(2); // header + the saved note
    await expect(notes).toContainText('Edited during review.');
  });

  test('a saved note keeps the patient context its draft was written from', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'context-used' });
    const context = 'R rotator cuff repair\n"Dr. visit" in May';
    const patient = await createPatient(user.id, { firstName: 'Grace', lastName: uniqueWord('Hopper'), context });
    await page.goto(`/dashboard/notes/new?patientId=${patient.id}`);
    await fill(page.getByLabel('Session Notes'), 'Pt reports R shoulder pain 3/10');
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();
    await expect(page.getByRole('button', { name: 'Save note' })).toBeVisible();
    await setPatientContext(patient.id, 'Changed before the save');
    await page.getByRole('button', { name: 'Save note' }).click();

    await expect(page).toHaveURL(/\/dashboard\/notes\/[0-9a-f-]{36}$/);
    await page.getByText('Context given to the AI').click();
    await expect(page.getByText(context, { exact: true })).toBeVisible();
    await expect(page.getByText('Changed before the save')).toHaveCount(0);
  });

  test("a patient's saved notes are listed on their record and open the note", async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-notes' });
    const lastName = uniqueWord('Curie');
    const patient = await createPatient(user.id, { firstName: 'Marie', lastName });
    const note = await createNote(user.id, { subjective: 'Reports neck pain.', patientId: patient.id });

    await page.goto(`/dashboard/patients/${patient.id}`);
    await page.getByRole('table', { name: 'Notes for this patient' }).getByRole('link').click();

    await expect(page).toHaveURL(`/dashboard/notes/${note.id}`);
    await expect(page.getByRole('heading', { name: `Daily Note — Marie ${lastName}` })).toBeVisible();
  });

  test("every column of a patient's notes can be reached on a phone", { tag: '@webkit' }, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const user = await signInNewUser(page, { label: 'patient-phone' });
    const patient = await createPatient(user.id, { firstName: 'Fictional', lastName: 'Phone' });
    await createNote(user.id, { subjective: 'Knee pain 2/10 after stairs.', patientId: patient.id });
    await page.goto(`/dashboard/patients/${patient.id}`);

    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    // Swiping can't scroll `overflow: hidden`, though scrollIntoView can
    const hidden = await table.evaluate((element) => {
      const box = element.parentElement!;
      return getComputedStyle(box).overflowX === 'auto' ? 0 : element.scrollWidth - document.documentElement.clientWidth;
    });
    expect(hidden).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });

  test('archiving a patient removes them from the active list', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'patient-archive' });
    const lastName = uniqueWord('Archived');
    const patient = await createPatient(user.id, { firstName: 'Alan', lastName });

    await page.goto(`/dashboard/patients/${patient.id}`);
    await page.getByRole('button', { name: 'Archive patient' }).click();
    await page
      .getByRole('dialog', { name: `Archive Alan ${lastName}?` })
      .getByRole('button', { name: 'Archive patient' })
      .click();

    await expect(page).toHaveURL('/dashboard/patients');
    await expect(page.getByRole('link', { name: `Alan ${lastName}` })).toHaveCount(0);
  });
});
