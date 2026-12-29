import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test as base, chromium, expect, type BrowserContext, type Page } from '@playwright/test';

import { fill, loginViaUI } from './fixtures/web';
import { createUser } from './helpers/db';
import { E2E_BASE_URL, EXTENSION_ID } from './setup/env';

/**
 * The browser extension's panel page around the real app, with the real login.
 *
 * Playwright can't drive Chrome's side panel, so these open the same page in a tab.
 * The extension's ID, permissions and frame are the same either way.
 */

const test = base.extend<{ context: BrowserContext }>({
  context: async ({}, use, testInfo) => {
    const extension = testInfo.outputPath('extension');
    const build = path.join(__dirname, '../../../extension/build.mjs');
    execFileSync(process.execPath, [build, E2E_BASE_URL, '--out', extension]);
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      baseURL: E2E_BASE_URL,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    await use(context);
    await context.close();
  },
});

async function signInToPanel(context: BrowserContext) {
  const user = await createUser();
  const panel = await openPanel(context);
  await fill(panel.app.getByLabel('Email address'), user.email);
  await fill(panel.app.getByLabel('Password'), user.password);
  await panel.app.getByRole('button', { name: 'Sign in' }).click();
  await expect(dashboard(panel.app)).toBeVisible();
  return panel;
}

async function openPanel(context: BrowserContext) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`chrome-extension://${EXTENSION_ID}/panel.html`);
  return { page, app: page.frameLocator('#app') };
}

const dashboard = (view: Page | ReturnType<Page['frameLocator']>) =>
  view.getByRole('heading', { name: 'Dashboard', level: 1 });

test('signs in inside the panel, and tabs share the session', async ({ context, page }) => {
  await signInToPanel(context);
  await page.goto('/dashboard');
  await expect(dashboard(page)).toBeVisible();
});

test('the panel address can be pointed elsewhere by a deploy alone', async ({ page }) => {
  const response = await page.request.get('/panel', { maxRedirects: 0 });
  // Browsers cache a permanent redirect, and would keep following it after a change
  expect(response.status()).toBe(307);
  expect(response.headers()['location']).toBe('/dashboard');
});

test('opens signed in after a login in a tab, and a sign-out there clears unsaved notes', async ({ context, page }) => {
  await loginViaUI(page, await createUser());
  const { page: panel, app } = await openPanel(context);
  await expect(dashboard(app)).toBeVisible();

  await app.getByRole('link', { name: 'Generate Professional Note' }).click();
  await fill(app.getByLabel(/session notes/i), 'Fictional shorthand: R shoulder, flexion 120');
  const prompts: string[] = [];
  panel.on('dialog', (dialog) => { prompts.push(dialog.type()); void dialog.accept(); });

  await page.bringToFront();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);

  await expect(app.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(prompts).toEqual([]);
});

async function generateNote(app: ReturnType<Page['frameLocator']>) {
  await app.getByRole('link', { name: 'Generate Professional Note' }).click();
  await fill(app.getByLabel(/session notes/i), 'Fictional shorthand: R shoulder, flexion 120');
  await app.getByRole('button', { name: /generate/i }).click();
  await expect(app.getByRole('button', { name: 'Save note' })).toBeVisible();
}

test('a sign-in in a tab moves a panel that is already on the login page', async ({ context, page }) => {
  const { app } = await openPanel(context);
  await expect(app.getByRole('button', { name: 'Sign in' })).toBeVisible();

  await loginViaUI(page, await createUser());

  await expect(dashboard(app)).toBeVisible();
});

test('a sign-in in the panel moves a tab that is already on the login page', async ({ context, page }) => {
  await page.goto('/login');
  await signInToPanel(context);
  await expect(dashboard(page)).toBeVisible();
});

test('generates a note in the panel and copies it', async ({ context }) => {
  const { page: panel, app } = await signInToPanel(context);
  await generateNote(app);
  await app.getByRole('button', { name: /^copy/i }).first().click();
  await expect(app.getByText(/copied/i).first()).toBeVisible();
  expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('a sign-out in a tab during a save says the note may not be saved', async ({ context, page }) => {
  const { page: panel, app } = await signInToPanel(context);
  await generateNote(app);
  const saveStarted = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  await panel.route('**/dashboard/notes/new', async (route) => {
    if (route.request().method() === 'POST') {
      saveStarted.resolve();
      await held.promise;
    }
    await route.continue();
  });
  await app.getByRole('button', { name: 'Save note' }).click();
  await saveStarted.promise;

  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  // Well before the panel stops waiting for the save, which would load the login page
  await expect(app.getByRole('heading', { name: 'Signed out' })).toBeVisible({ timeout: 2_000 });
  await expect(app.getByRole('button', { name: 'Save note' })).toHaveCount(0);
  held.resolve();

  const warning = app.getByText(/couldn’t confirm that your last change was saved/);
  await expect(warning).toBeVisible();

  // The warning is shown nowhere else, so a sign-in in the tab must not take it away
  await loginViaUI(page, await createUser());
  await expect(dashboard(page)).toBeVisible();
  await expect(warning).toBeVisible();
  await app.getByRole('button', { name: 'Dismiss' }).click();
  await expect(dashboard(app)).toBeVisible();
});

test('explains what to do when Chrome withholds access to the site', async ({ context }) => {
  const settings = await context.newPage();
  await settings.goto('chrome://extensions');
  const setAccess = (hostAccess: string) => settings.evaluate(
    ([extensionId, access]) => (window as unknown as {
      chrome: { developerPrivate: { updateExtensionConfiguration(update: object): Promise<void> } };
    }).chrome.developerPrivate.updateExtensionConfiguration({ extensionId, hostAccess: access }),
    [EXTENSION_ID, hostAccess],
  );
  await setAccess('ON_CLICK');
  const { page, app } = await openPanel(context);
  await expect(page.getByRole('heading', { name: 'FlashNote needs access to its site' })).toBeVisible();
  await expect(page.locator('#app')).toBeHidden();

  await setAccess('ON_ALL_SITES');
  await expect(app.getByRole('button', { name: 'Sign in' })).toBeVisible();

  await setAccess('ON_CLICK');
  await expect(page.getByRole('heading', { name: 'FlashNote needs access to its site' })).toBeVisible();
  await expect(page.locator('#app')).toBeHidden();
});

test('no other page can frame the app', async ({ page }) => {
  // A real server: Chrome treats a page answered by `page.route` as public and stops
  // it from reaching this machine at all, which would hide a missing rule.
  const other = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<iframe src="${E2E_BASE_URL}/login"></iframe>`);
  });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  try {
    const refused = page.waitForEvent('console', (message) => message.text().includes('frame-ancestors'));
    await page.goto(`http://127.0.0.1:${(other.address() as AddressInfo).port}/`);
    expect((await refused).text()).toContain(`"frame-ancestors chrome-extension://${EXTENSION_ID}"`);
  } finally {
    other.close();
  }
});
