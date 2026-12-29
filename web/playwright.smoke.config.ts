import { defineConfig, devices } from '@playwright/test';

import { E2E_BASE_URL, E2E_BUILT, E2E_DATABASE_URL, E2E_PORT } from './tests/e2e/setup/env';
import { STAND_IN_KEY, STAND_IN_URL } from './tests/smoke/env';

/**
 * `pnpm test:smoke` builds the app and runs it with `next start`, with every
 * production check in the app left on. E2E_BUILT=1 skips the build.
 *
 * It shares the e2e suite's port and database, so the two can't run at the same
 * time without E2E_PORT and E2E_DATABASE_URL.
 */
export default defineConfig({
  testDir: './tests/smoke',
  forbidOnly: !!process.env.CI,

  // A retry would hide a policy violation that happens only some of the time
  retries: 0,

  // Inside the e2e suite's folders, which that suite empties when it starts, so
  // run this one second to keep both reports
  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never', outputFolder: 'playwright-report/smoke' }]]
    : 'line',
  outputDir: './test-results/smoke',

  use: {
    ...devices['Desktop Chrome'],
    baseURL: E2E_BASE_URL,
    channel: process.env.E2E_USE_CHROME === '1' ? 'chrome' : undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  webServer: [
    {
      name: 'Stand-ins',
      command: 'pnpm exec tsx tests/smoke/stand-ins.ts',
      url: `${STAND_IN_URL}/health`,
      reuseExistingServer: false,
    },
    {
      name: 'App',
      command: `pnpm exec tsx tests/e2e/setup/prepare-db.ts && ${E2E_BUILT ? '' : 'pnpm build && '}pnpm start`,
      url: E2E_BASE_URL,
      reuseExistingServer: false,
      timeout: 300000,
      stdout: 'pipe',
      env: {
        NODE_ENV: 'production',
        PORT: String(E2E_PORT),
        TZ: 'UTC',
        LOG_LEVEL: 'warn',
        // On localhost, which the app accepts without TLS
        DATABASE_URL: E2E_DATABASE_URL,
        WEB_URL: E2E_BASE_URL,
        // No proxy in front of the server
        TRUSTED_PROXY_COUNT: '0',
        UPSTASH_REDIS_REST_URL: STAND_IN_URL,
        UPSTASH_REDIS_REST_TOKEN: STAND_IN_KEY,
        GEMINI_API_URL: STAND_IN_URL,
        GEMINI_API_KEY: STAND_IN_KEY,
        // Required in production. The test never opens a page that uses Stripe.
        STRIPE_SECRET_KEY: 'sk_test_smoke',
        STRIPE_WEBHOOK_SECRET: 'whsec_smoke',
        CLEANUP_SECRET: 'smoke-cleanup-secret-not-a-real-one',
        // In production mode Next also loads .env.local, but never over a value
        // set here. These keep a developer's own keys and modes out of the run.
        RESEND_API_KEY: 're_smoke',
        GEMINI_USE_ADC: 'false',
        USE_MOCK_AI: 'false',
        PILOT_MODE: 'false',
      },
    },
  ],
});
