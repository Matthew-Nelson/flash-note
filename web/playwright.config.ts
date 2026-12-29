import { defineConfig, devices } from '@playwright/test';

import { E2E_BASE_URL, E2E_BUILT, E2E_DATABASE_URL, E2E_PORT, EXTENSION_ID } from './tests/e2e/setup/env';

const OUTAGE_SPEC = /outage\.spec\.ts/;

const CHROME = {
  ...devices['Desktop Chrome'],
  channel: process.env.E2E_USE_CHROME === '1' ? 'chrome' : undefined,
};

/**
 * Playwright configuration for FlashNote web E2E tests.
 *
 * `pnpm test:e2e` recreates the flashnote_e2e database, then starts its own
 * server on port 3100 against it: `next dev`, or with E2E_BUILT=1, as in CI,
 * `next start` on an existing build. That is faster for the whole suite, because
 * `next dev` slows down as workers are added.
 */
export default defineConfig({
  testDir: './tests/e2e',

  fullyParallel: true,

  // Fail CI if .only() is left in tests
  forbidOnly: !!process.env.CI,

  retries: process.env.CI ? 2 : 0,

  workers: process.env.CI ? 4 : undefined,

  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'html',

  // The dev server compiles each route on first request, so the first test to
  // hit a route pays for the compile.
  timeout: 60000,

  expect: {
    timeout: 10000,
  },

  use: {
    baseURL: E2E_BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'on-first-retry',
  },

  outputDir: './test-results',

  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: CHROME,
    },
    {
      name: 'chromium',
      testIgnore: OUTAGE_SPEC,
      use: CHROME,
      dependencies: ['setup'],
    },
    {
      // Safari's engine, which iPhones and iPads use too. Only the main journeys:
      // some other tests expect Tab to reach links, which Safari leaves off.
      name: 'webkit',
      grep: /@webkit/,
      use: { ...devices['Desktop Safari'] },
      dependencies: ['setup'],
    },
    {
      // Breaks session lookups for the whole server, so nothing else may be
      // running. Alone: `playwright test --project=outage --no-deps`.
      name: 'outage',
      testMatch: OUTAGE_SPEC,
      use: CHROME,
      dependencies: ['chromium', 'webkit'],
    },
  ],

  webServer: {
    command: `pnpm exec tsx tests/e2e/setup/prepare-db.ts && pnpm exec next ${E2E_BUILT ? 'start' : 'dev'} --port ${E2E_PORT}`,
    url: E2E_BASE_URL,
    // Always start fresh: a reused server would keep the previous run's data
    // and might be a developer's server pointed at the dev database.
    reuseExistingServer: false,
    timeout: 180000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      // Next skips .env.local when NODE_ENV=test, so keys kept there never reach
      // the e2e server. It still loads .env, .env.test and .env.test.local, so
      // those must hold no real Stripe, Upstash, Resend or Gemini keys.
      // A built app needs it too: production mode refuses mock AI, and its Secure
      // cookie would not reach WebKit over HTTP.
      NODE_ENV: 'test',
      TZ: 'UTC',
      // A separate build dir: Next allows one `next dev` per dir, and this lets
      // the suite run while a developer's own dev server is up.
      NEXT_DIST_DIR: E2E_BUILT ? '.next' : '.next-e2e',
      DISABLE_DEV_INDICATORS: 'true',
      DATABASE_URL: E2E_DATABASE_URL,
      E2E_DATABASE_URL,
      WEB_URL: E2E_BASE_URL,
      EXTENSION_ID,
      USE_MOCK_AI: 'true',
      REGISTRATION_MODE: 'open',
      // No proxy in front of the dev server
      TRUSTED_PROXY_COUNT: '0',
      LOG_LEVEL: 'warn',
    },
  },
});
