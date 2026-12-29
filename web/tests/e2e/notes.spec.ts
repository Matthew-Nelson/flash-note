import { test, expect, type Page } from '@playwright/test';

import { fill, recordUrls, signInNewUser } from './fixtures/web';
import { createNote, createPatient, uniqueWord } from './helpers/db';

/**
 * Note workflows: generation (USE_MOCK_AI on the e2e server), subscription
 * gating, PHI clearing on logout, and the saved-notes list, search and detail.
 *
 * The list, search and detail tests insert their notes through the DB helper
 * so they don't depend on generation. Saving through the UI is covered in
 * patients.spec.ts.
 */

// First line of the mock generator's Subjective section (services/note-generation.ts)
const MOCK_SUBJECTIVE = 'Patient reports pain level of 4/10 at rest';

async function generateNote(page: Page, quickNotes: string): Promise<void> {
  await page.goto('/dashboard/notes/new');
  await fill(page.getByLabel('Session Notes'), quickNotes);
  await page.getByRole('button', { name: 'Generate Professional Note' }).click();
}

test.describe('Note generation', () => {
  test('cancelling in-app navigation keeps unsaved shorthand and accepting leaves', { tag: '@webkit' }, async ({ page }) => {
    await signInNewUser(page, { label: 'leave-draft' });
    await page.goto('/dashboard/notes/new');
    const notes = page.getByLabel('Session Notes');
    await fill(notes, 'Unfinished shorthand');
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    let warnings = 0;
    page.on('dialog', dialog => ++warnings === 1 ? dialog.dismiss() : dialog.accept());
    await navigation.getByRole('link', { name: 'Patients' }).click();
    await expect(notes).toHaveValue('Unfinished shorthand');
    await expect(page).toHaveURL('/dashboard/notes/new');
    expect(warnings).toBe(1);
    await page.getByRole('link', { name: 'Go back' }).click();
    await expect(page).toHaveURL('/dashboard');
    expect(warnings).toBe(2);
  });

  test('mobile drawer stays open on a cancelled exit and same-route New Note keeps the draft', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await signInNewUser(page, { label: 'mobile-draft' });
    await page.goto('/dashboard/notes/new');
    const notes = page.getByLabel('Session Notes');
    await fill(notes, 'Unfinished shorthand');

    let warnings = 0;
    page.on('dialog', dialog => { warnings++; return dialog.dismiss(); });
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('link', { name: 'Patients' }).click();
    await expect(navigation).toBeInViewport();
    expect(warnings).toBe(1);

    await navigation.getByRole('link', { name: 'New Note' }).click();
    await expect(navigation).not.toBeInViewport();
    expect(warnings).toBe(1);
    await expect(notes).toHaveValue('Unfinished shorthand');
  });

  test('keeps the patient status legible alongside the sidebar and generates from the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await signInNewUser(page, { label: 'keyboard' });
    await page.goto('/dashboard/notes/new');
    const patient = page.getByPlaceholder('No patient selected');
    await expect(patient).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // An empty input's scrollWidth doesn't include its placeholder.
    const fits = await patient.evaluate((input: HTMLInputElement) => {
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = getComputedStyle(input).font;
      return context.measureText(input.placeholder).width <= input.clientWidth;
    });
    expect(fits).toBe(true);

    const notes = page.getByLabel('Session Notes');
    await fill(notes, 'Pt reports L knee pain after exercise');
    await notes.press('Control+Enter');
    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();
  });

  test('keeps edits after cancelling discard and saving from mobile review', { tag: '@webkit' }, async ({ page }) => {
    await signInNewUser(page, { label: 'mobile-review' });
    await page.setViewportSize({ width: 390, height: 700 });
    const original = 'Pt reports L knee pain after stairs\nHEP 3x/wk, no swelling';
    await page.goto('/dashboard/notes/new');
    await page.getByLabel('Visit date').fill('2024-02-29');
    await fill(page.getByLabel('Session Notes'), original);
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();
    await expect(page.getByText('Visit 2/29/2024').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save note' })).toBeInViewport({ ratio: 1 });
    // Moving focus to the review must not scroll the step indicator under the sticky header
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByText('Original session notes').click();
    await expect(page.getByText(original, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Edit Plan section' }).click();
    const plan = page.getByLabel('Edit Plan section content');
    await fill(plan, 'Reassess next visit.');
    await page.getByRole('button', { name: 'Discard and edit session notes' }).click();
    await page.getByRole('button', { name: 'Keep reviewing' }).click();
    await expect(plan).toHaveValue('Reassess next visit.');
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);
    await expect(page.getByText('Visit 2/29/2024').first()).toBeVisible();
    await expect(page.getByText('Reassess next visit.', { exact: true })).toBeVisible();

    const savedShorthand = page.getByRole('main').locator('details > p');
    await expect(savedShorthand).toBeHidden();
    await page.getByText('Original session notes').click();
    await expect(savedShorthand).toBeVisible();
    // Submitting a form turns \n into \r\n.
    expect((await savedShorthand.innerText()).replaceAll('\r\n', '\n')).toBe(original);
  });

  test('generates a SOAP note and counts it toward monthly usage', async ({ page }) => {
    await signInNewUser(page, { label: 'generate' });
    await expect(page.getByRole('main')).toContainText(/Notes This Month\s*0(?!\d)/);

    await generateNote(page, 'Pt reports L knee pain 5/10, AROM flex 95, manual therapy + ther ex');

    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();
    for (const section of ['Subjective', 'Objective', 'Assessment', 'Plan']) {
      await expect(page.getByRole('heading', { name: section, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Copy full SOAP note' })).toBeVisible();

    await page.goto('/dashboard');
    await expect(page.getByRole('main')).toContainText(/Notes This Month\s*1(?!\d)/);
  });

  test('billing codes can be copied from a review that says they are not saved', async ({ context, page }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await signInNewUser(page, { label: 'not-saved' });
    await generateNote(page, 'Pt reports L knee pain 5/10, manual therapy + ther ex');

    // The narrow layout's copy is hidden at this width, so one is on screen.
    const notice = page.getByText('Not saved with the note. Copy anything you need before saving.')
      .filter({ visible: true });
    await expect(notice).toHaveCount(1);
    await page.getByRole('button', { name: 'Copy billing codes' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe('97140 Manual Therapy\n97110 Therapeutic Exercise');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(notice).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Copy billing codes' })).toBeVisible();
  });

  test('lists numbers missing from the input until they are edited out, and does not save the list', async ({ page }) => {
    await signInNewUser(page, { label: 'number-check' });
    await page.goto('/dashboard/notes/new');
    // The mock note also has flexion 60° (supported by the context), 80%, 15°, 15 min and 20 min.
    await fill(page.getByLabel('Session Notes'), 'LBP 4/10 rest, 6/10 standing. R hip abd 4/5. STM + ther ex');
    await fill(page.getByLabel('Additional Context'), 'Baseline lumbar flexion 60');
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();

    const items = page.getByRole('group', { name: /^Check \d+ numbers? before saving$/ }).getByRole('listitem');
    await expect(items).toHaveText(['Subjective: 80%', 'Objective: 15°, 15 min, 20 min']);

    await page.getByRole('button', { name: 'Edit Objective section' }).click();
    await fill(page.getByLabel('Edit Objective section content'), 'Lumbar extension 15°.');
    await page.getByRole('button', { name: 'Save Objective section' }).click();
    await expect(items).toHaveText(['Subjective: 80%', 'Objective: 15°']);

    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);
    await expect(page.getByText('Lumbar extension 15°.', { exact: true })).toBeVisible();
    await expect(page.getByText(/before saving/)).toHaveCount(0);
  });

  test('original session notes stay open when the draft replaces the skeleton', async ({ page }) => {
    await signInNewUser(page, { label: 'open-shorthand' });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/dashboard/notes/new', async (route) => {
      if (route.request().method() === 'POST') await held;
      await route.continue();
    });
    const shorthand = 'Pt reports L knee pain after stairs';
    await generateNote(page, shorthand);

    await expect(page.getByRole('heading', { name: 'Writing your note…' })).toBeVisible();
    await page.getByText('Original session notes').click();
    await expect(page.getByText(shorthand, { exact: true })).toBeVisible();
    release();

    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();
    await expect(page.getByText(shorthand, { exact: true })).toBeVisible();
  });

  test('a dropped connection keeps the shorthand, then the draft', async ({ page }) => {
    await signInNewUser(page, { label: 'dropped-connection' });
    let offline = true;
    await page.route('**/dashboard/notes/new', async (route) => {
      if (offline && route.request().method() === 'POST') await route.abort('connectionfailed');
      else await route.continue();
    });
    const shorthand = 'Pt reports L knee pain after stairs';
    await generateNote(page, shorthand);
    await expect(page.getByText(/^The request didn’t go through/)).toBeVisible();
    await expect(page.getByLabel('Session Notes')).toHaveValue(shorthand);

    offline = false;
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();
    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();

    offline = true;
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page.getByText(/^We couldn’t confirm that your note was saved/)).toBeVisible();
    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();

    offline = false;
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);
  });

  test('starting a new note while the saved one opens clears the form and stores one copy', async ({ page }) => {
    await signInNewUser(page, { label: 'interrupted-open' });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let opening = false;
    await page.route(/\/dashboard\/notes\/[a-f0-9]{8}-[a-f0-9-]+/, async (route) => {
      opening = true;
      await held;
      await route.continue().catch(() => {}); // The page may have dropped the request by now
    });
    let warnings = 0;
    page.on('dialog', (dialog) => { warnings++; return dialog.accept(); });

    await page.goto('/dashboard/notes/new');
    const visitDate = page.getByLabel('Visit date');
    await expect(visitDate).toBeEnabled();
    const today = await visitDate.inputValue();
    await visitDate.fill('2024-02-29');
    await fill(page.getByLabel('Session Notes'), 'Pt reports L knee pain after stairs');
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect.poll(() => opening).toBe(true);
    await expect(page.getByRole('button', { name: /Save note/ })).toBeDisabled();
    await expect(page.getByLabel('Session Notes')).toHaveCount(0);

    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByRole('link', { name: 'New Note' }).click();
    await expect(page.getByLabel('Session Notes')).toHaveValue('');
    await expect(page.getByLabel('Session Notes')).toBeEnabled();
    await expect(visitDate).toHaveValue(today);
    release();

    await navigation.getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL('/dashboard/notes');
    await expect(page.locator('main a[href^="/dashboard/notes/"]:not([href$="/new"])')).toHaveCount(1);
    expect(warnings).toBe(0);
  });

  test('a review edit is kept apart from the AI text in the saved history', async ({ page }) => {
    await signInNewUser(page, { label: 'review-history' });
    // Line breaks and quotes have to survive the trip back to the server unchanged.
    await generateNote(page, 'Pt reports L knee pain after stairs\n"Better" since last visit\nHEP 3x/wk');
    await page.getByRole('button', { name: 'Edit Plan section' }).click();
    await fill(page.getByLabel('Edit Plan section content'), 'Reassess next visit.\nContinue HEP.');
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);

    const history = page.getByRole('button', { name: /^History/ });
    await expect(history).toHaveCount(1);
    await history.click();
    const versions = page.getByRole('region', { name: 'Plan' }).getByRole('listitem');
    await expect(versions).toHaveText([/Version 2\s*\(current\).*MANUAL EDIT/, /Version 1.*GENERATED/]);
    await versions.nth(1).getByRole('button', { name: 'Show content' }).click();
    await expect(versions.nth(1)).toContainText('Continue PT 2x/week for 3 weeks.');
  });

  test('editing a section moves focus to its text box and back, in the draft and the saved note', { tag: '@webkit' }, async ({ page }) => {
    await signInNewUser(page, { label: 'edit-focus' });
    await generateNote(page, 'Pt reports L knee pain after stairs');
    const edit = page.getByRole('button', { name: 'Edit Plan section' });

    // Typed without clicking the box, as a keyboard user would
    await edit.press('Enter');
    await expect(page.getByLabel('Edit Plan section content')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Reassess next visit.');
    await expect(page.getByLabel('Edit Plan section content')).toHaveValue('Reassess next visit.');
    await page.getByRole('button', { name: 'Save Plan section' }).press('Enter');
    await expect(edit).toBeFocused();
    await edit.press('Enter');
    await page.getByRole('button', { name: 'Cancel editing Plan section' }).press('Enter');
    await expect(edit).toBeFocused();

    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);
    const plan = page.getByRole('region', { name: 'Plan' });
    await edit.press('Enter');
    await expect(plan.getByRole('textbox')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Discharge next visit.');
    await plan.getByRole('button', { name: 'Save section' }).press('Enter');
    await expect(plan.getByText('Discharge next visit.')).toBeVisible();
    await expect(edit).toBeFocused();
    await edit.press('Enter');
    await plan.getByRole('button', { name: 'Discard changes' }).press('Enter');
    await expect(edit).toBeFocused();
  });

  test('after a conflict, refreshing keeps the unsaved text and lets it be saved', { tag: '@webkit' }, async ({ context, page }) => {
    const user = await signInNewUser(page, { label: 'edit-conflict' });
    const note = await createNote(user.id, { subjective: 'Knee pain.' });
    const other = await context.newPage();
    for (const tab of [page, other]) await tab.goto(`/dashboard/notes/${note.id}`);

    async function edit(tab: Page, title: string, text: string) {
      const section = tab.getByRole('region', { name: title });
      await section.getByRole('button', { name: `Edit ${title} section` }).click();
      await fill(section.getByRole('textbox'), text);
      return section;
    }
    async function saveElsewhere(title: string, text: string) {
      const section = await edit(other, title, text);
      await section.getByRole('button', { name: 'Save section' }).click();
      // Not the text alone, which the text box also holds during the save
      await expect(section.getByRole('textbox')).toHaveCount(0);
      await expect(section.getByText(text)).toBeVisible();
    }

    // Another section changed: the refresh is enough
    const mine = await edit(page, 'Subjective', 'Knee pain 2/10.');
    await saveElsewhere('Plan', 'Discharge next visit.');
    await mine.getByRole('button', { name: 'Save section' }).click();
    await mine.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByText('Discharge next visit.')).toBeVisible();
    await expect(mine.getByRole('alert')).toContainText('This section isn’t saved yet.');
    await expect(mine.getByRole('textbox')).toHaveValue('Knee pain 2/10.');
    await mine.getByRole('button', { name: 'Save section' }).click();
    await expect(mine.getByRole('textbox')).toHaveCount(0);
    await expect(mine.getByText('Knee pain 2/10.')).toBeVisible();

    // The same section changed: the other text is shown before it is replaced
    await edit(page, 'Subjective', 'My version.');
    await other.reload();
    await saveElsewhere('Subjective', 'Their version.');
    await mine.getByRole('button', { name: 'Save section' }).click();
    await mine.getByRole('button', { name: 'Refresh' }).click();
    await expect(mine.getByRole('alert')).toContainText('Their version.');
    await expect(mine.getByRole('textbox')).toHaveValue('My version.');
    await mine.getByRole('button', { name: 'Save section' }).click();
    await expect(mine.getByText('My version.')).toBeVisible();
    await expect(mine.getByRole('button', { name: 'History (3 edits)' })).toBeVisible();
  });

  test('the saved note shows the additional context the draft was written from', async ({ page }) => {
    await signInNewUser(page, { label: 'saved-context' });
    await page.goto('/dashboard/notes/new');
    await fill(page.getByLabel('Session Notes'), 'Pt reports L knee pain after stairs');
    await fill(page.getByLabel('Additional Context'), 'Six weeks post-op');
    await page.getByRole('button', { name: 'Generate Professional Note' }).click();
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);

    const context = page.getByText('Six weeks post-op', { exact: true });
    await expect(context).toBeHidden();
    await page.getByText('Context given to the AI').click();
    await expect(context).toBeVisible();
    await expect(page.getByText('Original session notes')).toBeVisible();
  });

  test('saving again after a lost response opens the first note with the later edit', async ({ page }) => {
    await signInNewUser(page, { label: 'lost-response' });
    await generateNote(page, 'Pt reports L knee pain after stairs');
    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();

    let lost = 0;
    await page.route('**/dashboard/notes/new', async (route) => {
      if (route.request().method() !== 'POST' || lost > 0) return route.continue();
      lost++;
      await route.fetch(); // The server saves the note
      await route.abort('connectionreset');
    });
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page.getByText(/^We couldn’t confirm that your note was saved/)).toBeVisible();

    await page.getByRole('button', { name: 'Edit Plan section' }).click();
    await fill(page.getByLabel('Edit Plan section content'), 'Edited after the lost response.');
    await page.getByRole('button', { name: 'Save note' }).click();
    await expect(page).toHaveURL(/dashboard\/notes\/[a-f0-9-]+$/);
    await expect(page.getByText('Edited after the lost response.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'History (1 edit)' })).toBeVisible();

    await page.goto('/dashboard/notes');
    await expect(page.locator('main a[href^="/dashboard/notes/"]:not([href$="/new"])')).toHaveCount(1);
  });

  test('rejects empty session notes without generating', async ({ page }) => {
    await signInNewUser(page, { label: 'generate-empty' });
    await page.goto('/dashboard/notes/new');

    await page.getByRole('button', { name: 'Generate Professional Note' }).click();

    await expect(page.getByText('Please check your input and try again.')).toBeVisible();
    await expect(page.getByText(MOCK_SUBJECTIVE)).toHaveCount(0);
  });

  test('an expired trial is blocked from generating', async ({ page }) => {
    await signInNewUser(page, { label: 'generate-expired', trialEndsAt: new Date(Date.now() - 60_000) });

    await generateNote(page, 'Pt reports L knee pain 5/10');

    await expect(page.getByText('Your free trial has ended. Please subscribe to continue.')).toBeVisible();
    await expect(page.getByText(MOCK_SUBJECTIVE)).toHaveCount(0);
  });

  test('a canceled subscription is blocked from generating', async ({ page }) => {
    await signInNewUser(page, { label: 'generate-canceled', subscriptionStatus: 'canceled' });

    await generateNote(page, 'Pt reports L knee pain 5/10');

    await expect(page.getByText('An active subscription is required to generate notes.')).toBeVisible();
    await expect(page.getByText(MOCK_SUBJECTIVE)).toHaveCount(0);
  });

  test('signing out clears the note and the clipboard before the session ends (Rule 4)', async ({ context, page }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await signInNewUser(page, { label: 'phi-logout' });
    const shorthand = `Pt ${uniqueWord('marker')} reports knee pain`;
    await generateNote(page, shorthand);
    await expect(page.getByText(MOCK_SUBJECTIVE)).toBeVisible();
    await page.getByRole('button', { name: 'Copy full SOAP note' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(MOCK_SUBJECTIVE);

    // Hold the sign-out request so the page stays mounted. Once /login
    // replaces it, the form's state is gone regardless of whether logout
    // cleared it, so clearing can only be observed before the redirect.
    let releaseLogout!: () => void;
    const logoutHeld = new Promise<void>((resolve) => { releaseLogout = resolve; });
    await page.route('**/api/sign-out', async (route) => {
      await logoutHeld;
      await route.continue();
    });

    await page.getByRole('button', { name: 'Sign out' }).click();

    await expect(page).toHaveURL('/dashboard/notes/new');
    await expect(page.getByText(MOCK_SUBJECTIVE)).toHaveCount(0);
    await expect(page.getByLabel('Session Notes')).toHaveValue('');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('');

    releaseLogout();
    await expect(page).toHaveURL('/login');
  });
});

test.describe('Saved notes', () => {
  test('the notes list shows a saved note and search narrows it', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'notes-list' });
    const knee = uniqueWord('knee');
    const shoulder = uniqueWord('shoulder');
    await createNote(user.id, { subjective: `Reports ${knee} pain after stairs.` });
    await createNote(user.id, { subjective: `Reports ${shoulder} stiffness on waking.` });

    const urls = recordUrls(page);
    await page.goto('/dashboard/notes');
    const table = page.getByRole('table', { name: 'Your notes' });
    await expect(table.getByText(knee)).toBeVisible();
    await expect(table.getByText(shoulder)).toBeVisible();

    const search = page.getByLabel('Search notes');
    await fill(search, knee);
    await expect(page.getByRole('status').filter({ hasText: '1 note found' })).toBeAttached();
    await expect(table.getByText(knee)).toBeVisible();
    await expect(table.getByText(shoulder)).toHaveCount(0);

    const absent = uniqueWord('nomatch');
    await fill(search, absent);
    await expect(page.getByRole('heading', { name: 'No matching notes' })).toBeVisible();

    await expect(page).toHaveURL('/dashboard/notes');
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((url) => url.includes(knee) || url.includes(absent))).toEqual([]);
  });

  test('the sidebar link for the current list clears a search', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'notes-sidebar' });
    const knee = uniqueWord('knee');
    const shoulder = uniqueWord('shoulder');
    await createNote(user.id, { subjective: `Reports ${knee} pain.` });
    await createNote(user.id, { subjective: `Reports ${shoulder} pain.` });
    await page.goto('/dashboard/notes');
    const search = page.getByLabel('Search notes');
    await fill(search, knee);
    await expect(page.getByText(knee)).toBeVisible();
    await expect(page.getByText(shoulder)).toHaveCount(0);

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByText(knee)).toBeVisible();
    await expect(page.getByText(shoulder)).toBeVisible();
  });

  test("search stays within the page's patient filter until the filter is dropped", async ({ page }) => {
    const user = await signInNewUser(page, { label: 'notes-filter' });
    const patient = await createPatient(user.id, { firstName: 'Pat', lastName: uniqueWord('Filter') });
    const term = uniqueWord('knee');
    await createNote(user.id, { subjective: `Linked ${term} pain.`, patientId: patient.id });
    await createNote(user.id, { subjective: `Unlinked ${term} pain.` });

    await page.goto(`/dashboard/notes?patientId=${patient.id}`);
    await fill(page.getByLabel('Search notes'), term);
    await expect(page.getByRole('status').filter({ hasText: '1 note found' })).toBeAttached();
    await expect(page.getByText(`Linked ${term} pain.`, { exact: true })).toBeVisible();
    await expect(page.getByText(`Unlinked ${term} pain.`)).toHaveCount(0);

    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Notes', exact: true }).click();
    await expect(page).toHaveURL('/dashboard/notes');
    await expect(page.getByLabel('Search notes')).toHaveValue('');
    await expect(page.getByText(`Linked ${term} pain.`, { exact: true })).toBeVisible();
    await expect(page.getByText(`Unlinked ${term} pain.`)).toBeVisible();
  });

  test('editing a section saves it and records a version', { tag: '@webkit' }, async ({ page }) => {
    const user = await signInNewUser(page, { label: 'notes-edit' });
    const original = `Reports ${uniqueWord('orig')} pain.`;
    const edited = `Reports ${uniqueWord('edit')} pain, improving.`;
    const note = await createNote(user.id, { subjective: original });

    await page.goto(`/dashboard/notes/${note.id}`);
    await expect(page.getByText(original)).toBeVisible();

    await page.getByRole('button', { name: 'Edit Subjective section' }).click();
    await fill(page.getByLabel('Edit Subjective'), edited);
    await page.getByRole('button', { name: 'Save section' }).click();

    await expect(page.getByText(edited)).toBeVisible();
    await expect(page.getByRole('button', { name: 'History (1 edit)' })).toBeVisible();

    // Persisted, not just local state
    await page.reload();
    await expect(page.getByText(edited)).toBeVisible();
    await expect(page.getByText(original)).toHaveCount(0);
  });

  test('a printed note names the patient, the visit and each section', { tag: '@webkit' }, async ({ page }) => {
    const user = await signInNewUser(page, { label: 'note-print' });
    const patient = await createPatient(user.id, { firstName: 'Fictional', lastName: 'Printout' });
    const note = await createNote(user.id, { subjective: 'Knee pain 2/10.', patientId: patient.id, visitDate: '2026-04-17' });
    await page.goto(`/dashboard/notes/${note.id}`);
    await expect(page.getByRole('heading', { name: /Fictional Printout/ })).toBeVisible();
    await page.emulateMedia({ media: 'print' });

    await expect(page.getByRole('heading', { name: /Fictional Printout/ })).toBeVisible();
    await expect(page.getByText('Visit 4/17/2026')).toBeVisible();
    for (const section of ['Subjective', 'Objective', 'Assessment', 'Plan']) {
      await expect(page.getByRole('heading', { name: section, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('link', { name: 'Go back' })).toBeHidden();
    await expect(page.getByRole('button')).toHaveCount(0);
  });

  test('Tab stays in a dialog opened over an open editor', { tag: '@webkit' }, async ({ page }) => {
    const user = await signInNewUser(page, { label: 'dialog-tab' });
    const note = await createNote(user.id, { subjective: 'Knee pain 2/10.' });
    await page.goto(`/dashboard/notes/${note.id}`);
    await page.getByRole('button', { name: 'Edit Subjective section' }).click();
    await page.getByRole('button', { name: 'Archive note' }).click();

    const dialog = page.getByRole('dialog', { name: 'Archive this note?' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });
    const archive = dialog.getByRole('button', { name: 'Archive' });
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(archive).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await dialog.getByRole('heading').click();
    await page.keyboard.press('Shift+Tab');
    await expect(archive).toBeFocused();
  });

  test('archiving a note removes it from the list', async ({ page }) => {
    const user = await signInNewUser(page, { label: 'notes-archive' });
    const marker = uniqueWord('archive');
    const note = await createNote(user.id, { subjective: `Reports ${marker} pain.` });

    await page.goto(`/dashboard/notes/${note.id}`);
    await page.getByRole('button', { name: 'Archive note' }).click();
    await page.getByRole('dialog', { name: 'Archive this note?' }).getByRole('button', { name: 'Archive' }).click();

    await expect(page).toHaveURL('/dashboard/notes');
    await expect(page.getByText(marker)).toHaveCount(0);
  });
});
