import { test, expect, type Page } from '@playwright/test';

import { fill, signInNewUser } from './fixtures/web';

/**
 * Dictation with a real recorder and Chromium's built-in fake microphone, which beeps.
 * The transcription is a mock, so these show that audio arrives, not what it says.
 */
test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

const TRANSCRIPTIONS = '**/api/transcriptions';

async function startDictating(page: Page) {
  await page.goto('/dashboard/notes/new');
  await fill(page.getByLabel('Session Notes'), 'Fictional visit.');
  await page.getByRole('button', { name: 'Dictate' }).click();
  await expect(page.getByRole('button', { name: 'Stop dictation' })).toBeVisible();
  await expect(page.getByText('0:02')).toBeVisible();
}

test('dictates into Session Notes and generates from it, storing nothing in the browser', async ({ page }) => {
  await signInNewUser(page, { label: 'dictate' });
  await startDictating(page);
  await expect(page.getByRole('button', { name: 'Generate Professional Note' })).toBeDisabled();

  const upload = page.waitForRequest(TRANSCRIPTIONS);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  const request = await upload;
  expect(request.headers()['content-type']).toContain('audio/webm');
  expect(request.postDataBuffer()?.byteLength).toBeGreaterThan(1_000);
  await expect(page.getByLabel('Session Notes')).toHaveValue(/^Fictional visit\. \[Mock transcription/);

  expect(await page.evaluate(async () => ({
    local: localStorage.length, session: sessionStorage.length, databases: (await indexedDB.databases()).length,
  }))).toEqual({ local: 0, session: 0, databases: 0 });

  await page.getByRole('button', { name: 'Generate Professional Note' }).click();
  await expect(page.getByRole('button', { name: 'Save note' })).toBeVisible();
});

test('keeps the end of a long note clear of the control, typed or dictated', async ({ page }) => {
  await signInNewUser(page, { label: 'dictate-long' });
  await page.goto('/dashboard/notes/new');
  const notes = page.getByLabel('Session Notes');
  await fill(notes, 'Fictional visit, knee flexion 95 deg. '.repeat(100));
  const hiddenBelow = () => notes.evaluate((field) => field.scrollHeight - field.clientHeight - field.scrollTop);

  await notes.evaluate((field: HTMLTextAreaElement) => {
    field.scrollTop = 0;
    field.setSelectionRange(field.value.length, field.value.length);
  });
  await notes.pressSequentially('Typed.');
  expect(await hiddenBelow()).toBeLessThan(10);

  await page.getByRole('button', { name: 'Dictate' }).click();
  await expect(page.getByText('0:02')).toBeVisible();
  await notes.evaluate((field) => { field.scrollTop = 0; });
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await expect(notes).toHaveValue(/Mock transcription/);
  expect(await hiddenBelow()).toBeLessThan(10);
});

test('keeps recording through a lost connection and transcribes once it returns', async ({ page, context }) => {
  await signInNewUser(page, { label: 'dictate-offline' });
  await startDictating(page);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await expect(page.getByText(/Keep this page open/)).toBeVisible();
  await expect(page.getByLabel('Session Notes')).toHaveValue('Fictional visit.');

  await context.setOffline(false);
  await expect(page.getByLabel('Session Notes')).toHaveValue(/Mock transcription/);
});

test('holds the audio when the session ends, and sends it after the same user signs in again', async ({ page, context }) => {
  const user = await signInNewUser(page, { label: 'dictate-expired' });
  await startDictating(page);
  await context.clearCookies({ name: 'session_id' });
  await page.getByRole('button', { name: 'Stop dictation' }).click();
  await expect(page.getByText(/You’re signed out/)).toBeVisible();

  const tab = await context.newPage();
  await tab.goto('/login');
  await fill(tab.getByLabel('Email address'), user.email);
  await fill(tab.getByLabel('Password'), user.password);
  await tab.getByRole('button', { name: 'Sign in' }).click();
  await tab.waitForURL('/dashboard');

  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByLabel('Session Notes')).toHaveValue(/Mock transcription/);
});

/** The last state of the microphone, in a cookie so that it outlives the page that recorded. */
async function recordMicrophoneState(page: Page) {
  await page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await open(constraints);
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); document.cookie = `microphone=${track.readyState}`; };
      }
      return stream;
    };
  });
}

for (const [event, arrives, leave] of [
  ['signing out in another tab', /\/login/, async (tab: Page) => {
    await tab.goto('/dashboard');
    await tab.getByRole('button', { name: 'Sign out' }).click();
  }],
  ['someone else signing in', /\/dashboard$/, async (tab: Page) => {
    await tab.context().clearCookies({ name: 'session_id' });
    await signInNewUser(tab, { label: 'dictate-second' });
  }],
] as const) {
  test(`${event} turns the microphone off and sends nothing`, async ({ page, context }) => {
    await signInNewUser(page, { label: 'dictate-first' });
    await recordMicrophoneState(page);
    await startDictating(page);
    const uploads: string[] = [];
    page.on('request', (request) => { if (request.url().includes('/api/transcriptions')) uploads.push(request.url()); });

    await leave(await context.newPage());
    await expect(page).toHaveURL(arrives);
    expect((await context.cookies()).find(({ name }) => name === 'microphone')?.value).toBe('ended');
    expect(uploads).toEqual([]);
  });
}
