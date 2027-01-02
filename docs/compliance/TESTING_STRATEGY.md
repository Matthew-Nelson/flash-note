# FlashNote Testing Strategy

Describes testing in the repository as it exists now. The app is a single Next.js application in `web/`. Run commands from `web/` unless a different directory is specified.

For security-test requirements, see [Rule 6 in CLAUDE.md](../../CLAUDE.md). This document does not restate them in full.

## Test Layers

| Layer | Location | Tooling | Runs via |
|-------|----------|---------|----------|
| Unit and component | Colocated `*.test.ts` / `*.test.tsx` under `web/src/` | Vitest, React Testing Library, jsdom | `pnpm test` |
| Integration | `web/src/test/integration/` | Vitest | `pnpm test:db` for the full suite. Without `DATABASE_URL_TEST`, `pnpm test` skips database-backed cases. |
| End-to-end | `web/tests/e2e/` | Playwright (Chromium, and the main journeys in WebKit) | `pnpm test:e2e` |
| Production smoke | `web/tests/smoke/` | Playwright (Chromium only) | `pnpm test:smoke` |

Vitest picks up `src/**/*.test.{ts,tsx}` (`web/vitest.config.ts`). `tests/e2e/**` is excluded from Vitest.

### Scripts (`web/package.json`)

- `pnpm test`: `vitest --run`
- `pnpm test:watch`: `vitest`
- `pnpm test:coverage`: `vitest --run --coverage`
- `pnpm test:ci`: `vitest --run --coverage --reporter=verbose`
- `pnpm test:e2e`: `pnpm exec playwright test` (also `:ui`, `:headed`, `:debug`, `:codegen` variants)
- `pnpm test:smoke`: `playwright test --config playwright.smoke.config.ts`
- `pnpm lint`: `eslint src`

### Unit and component tests

- Run all note action suites with `pnpm test src/actions/notes.` or just generation with `pnpm test src/actions/notes.generate.test.ts`. Vitest defaults to Node for `src/server/` tests and jsdom for the remaining tests. See `web/vitest.config.ts`.
- Global setup is `web/src/test/setup.ts`. It loads jest-dom matchers, mocks `server-only` and `next/navigation`, installs a spy-able `sessionStorage`, and runs RTL `cleanup()` after each test (required for React 19).
- Shared helpers in `web/src/test/`: `dal-helpers.ts` (mock `db.query` / pool client, row builders), `form-data.ts` (`toFormData`), `factories/` (session, patient, clinical note, template, version, style preference), `db-harness.ts` (real-Postgres harness, see below).
- DAL unit tests use the mocked query helpers in `dal-helpers.ts`.

### Global Vitest isolation

`web/vitest.config.ts` sets `mockReset`, `restoreMocks`, `unstubEnvs` and `unstubGlobals` to `true`, and `LOG_LEVEL=silent`.

Consequence: mock implementations are cleared before every test. A module-level `const m = vi.fn().mockResolvedValue(x)` loses `x` after the first test. Either arm the mock in `beforeEach`, or pass the implementation to the constructor (`vi.fn(impl)`), which `mockReset` restores. Tests that assert on logging must mock the logger, since the real logger is silenced.

For mocks referenced inside `vi.mock` factories, use `vi.hoisted(() => vi.fn())`.

## Integration Tests (`web/src/test/integration/`)

| Example file | Needs a database | Behavior |
|------|------------------|----------|
| `auth-lifecycle.test.ts` | No | Real auth, lockout and token services and DAL against a mocked DB driver. Email and audit are mocked. `BCRYPT_ROUNDS` is mocked to 1 for speed. |
| `account-lockout.test.ts` | Yes | Real login, lockout and audit code: progressive steps, guesses during a lock, the 24-hour cap, expiry and parallel guesses. |
| `note-generation-access.test.ts` | No | Real `checkSubscriptionAccess` behind `generateNoteAction`. Session, org DAL, LLM, usage, audit, request context and rate limiter are mocked. |
| `db-config.test.ts` | No | Pool TLS configuration across `NODE_ENV` / `DATABASE_URL` values. |
| `phi-lifecycle.test.ts` | Yes | `describe.skipIf(!hasTestDb)`, gated on `DATABASE_URL_TEST`. |
| `phi-migration.test.ts` | Yes | `describe.skipIf(!process.env.DATABASE_URL_TEST)`. Exercises triggers, constraints and foreign keys of `002_phi_storage`. |

Database-backed suites use `src/test/db-harness.ts` and run serially via `pnpm test:db`. The harness requires a dedicated loopback PostgreSQL database ending in `_test`, resets its public schema, and runs the same migration command as deployment. Two advisory locks protect that database. A Vitest global setup holds one from before the first test file until the run ends, so a second run against the same database stops before any of its files run. The harness holds another until each file's cleanup, so files started in parallel within one run fail instead of resetting each other. PostgreSQL frees both if a run is killed. Neither lock stops anything other than these tests, such as `psql` or the dev server, from using the database.

No integration test reads Upstash credentials. The rate limiter is mocked where it appears.

## End-to-End Tests (`web/tests/e2e/`)

Spec files: `auth`, `authorization`, `dashboard`, `email-verification`, `form-fields`, `landing`, `list-pagination`, `navigation`, `notes`, `outage`, `password-reset`, `patients`, `pre-hydration-submit`, `pricing`, `settings`, plus `auth.setup.ts`.

### Isolation

`web/playwright.config.ts` starts its own server through `webServer.command`:

1. `tests/e2e/setup/prepare-db.ts` drops and recreates the e2e database, then runs `src/server/db/migrate.ts` against it.
2. `next dev --port 3100` starts against that database. With `E2E_BUILT=1`, as in CI, it is `next start` on the build already in `.next`. That is faster for the whole suite, but run `pnpm build` first, because nothing checks that the build is up to date.

Details:

- Database: `E2E_DATABASE_URL`, default `postgres://localhost:5432/flashnote_e2e` (`tests/e2e/setup/env.ts`). `prepare-db.ts` requires a loopback PostgreSQL URL without query parameters and a database name matching `^[a-z0-9_]+_e2e$`.
- Port: `E2E_PORT`, default 3100, so the suite never reuses a developer's `pnpm dev` server on 3000. `reuseExistingServer` is `false`.
- Build directory: `NEXT_DIST_DIR=.next-e2e`, so it can run alongside a developer's dev server. With `E2E_BUILT=1` it is `.next`.
- Server env: `NODE_ENV=test`, `USE_MOCK_AI=true`, `REGISTRATION_MODE=open`, `TRUSTED_PROXY_COUNT=0`, `LOG_LEVEL=warn`. Next skips `.env.local` when `NODE_ENV=test`, so keys kept there do not reach the e2e server; `.env`, `.env.test` and `.env.test.local` are still loaded and must hold no real third-party keys.
- Mock AI: `USE_MOCK_AI=true` is read in `src/server/db/config.ts`; no Gemini call is made.

### Users and sessions

- `auth.setup.ts` (Playwright project `setup`) creates a shared verified user, logs in through the real `/login` form, and saves cookies to `tests/e2e/.auth/shared-user.json` (git-ignored). The `chromium` and `webkit` projects depend on `setup`.
- `outage.spec.ts` renames the `sessions` table, which breaks sign-in for every test on the server, so it has its own project that starts after `chromium` and `webkit` finish. Alone: `pnpm exec playwright test --project=outage --no-deps`.
- Read-only specs opt in with `test.use({ storageState: SHARED_USER_STATE })`.
- Specs that log out or assert on per-account data create their own user (`createUser`, `signInNewUser`) because logout deletes the session row and would sign out every test sharing the state.
- `tests/e2e/helpers/db.ts` is for arrangement only (users, email tokens, patients, notes); assertions go through the UI.
- The `fill` helper in `fixtures/web.ts` waits for React hydration before filling, because under `next dev` input events sent before hydration are lost.
- `extension.spec.ts` loads the real extension around the real app. Playwright can't drive Chrome's side panel, so it opens the panel page in a tab.
- `demo-emr.spec.ts` starts `extension/demo-emr/server.mjs` on a free port and checks that each form on that fictional page reports what it would submit. It doesn't load the extension.
- `dictation.spec.ts` records from Chromium's built-in fake microphone. The transcription is a mock, so it shows that audio arrives, not that words are right. Real microphones, iPhones and iPads are checked by hand.

### Runner settings

`fullyParallel: true`; in CI (`process.env.CI`) 2 retries and 4 workers, `forbidOnly`; 60 s test timeout; trace on first retry; screenshot on failure; video on first retry.

## Production Smoke Test (`web/tests/smoke/`)

The e2e suite runs with `NODE_ENV=test`, even on a built app. `web/playwright.smoke.config.ts` runs `next build` (skipped with `E2E_BUILT=1`) and `next start` with `NODE_ENV=production` instead, and one test signs in, generates a note, saves it and opens it from the notes list. It has no retries, and it fails on:

- any content security policy violation the browser reports
- any page served without an enforced policy
- any uncaught page error

The app has no test mode for this. Each production check is met by the environment the config sets:

| Check | How the run meets it |
|-------|----------------------|
| `USE_MOCK_AI` is refused, and so is the direct Gemini API | The real Gemini provider calls a stand-in on `127.0.0.1` with a dummy key |
| Upstash credentials are required, and sign-in is refused when Redis does not answer | The real Upstash client and limiters call the same stand-in, which counts with `src/test/fake-redis.ts` |
| PostgreSQL needs TLS unless it is on the same machine | The database is on `localhost` |
| The session cookie is `Secure` | Chromium accepts `Secure` cookies over HTTP on `localhost` |
| Stripe and cleanup secrets are required | Dummy values. The test opens no page that uses them |

`tests/smoke/stand-ins.ts` answers only those two calls and returns 404 for anything else. The run uses the e2e suite's port, database and safety checks (`E2E_PORT`, `E2E_DATABASE_URL`), and `E2E_PORT` + 1 for the stand-in. In production mode Next also loads a developer's local env file, so the config sets every key that could reach a real service. It builds into `.next`, replacing any build already there.

## Coverage

Provider: v8. Measured scope: `src/lib/**`, `src/components/**`, `src/server/**`, `src/actions/**`, `src/hooks/**` and `src/proxy.ts`. Excluded: tests, `src/test/**`, `src/app/**` (covered by e2e instead), type-only files, `src/server/db/migrate.ts`, and barrel `index.ts` files (full list in `vitest.config.ts`).

Thresholds (lines, functions, branches, statements): **95 / 95 / 95 / 95**. Vitest exits non-zero when any is below threshold.

Local `pnpm test:coverage` prints coverage totals. Open `coverage/index.html` for file details. CI and `pnpm test:ci` also print the file table.

Enforcement points:

- CI runs `pnpm test:ci`, which includes `--coverage`, so thresholds fail the job.
- `.git/hooks/pre-push`, if installed locally, runs `pnpm lint --quiet`, `npx tsc --noEmit`, then `pnpm test:coverage`. It can be bypassed with `--no-verify`. Git hooks are not versioned, so this is not a guarantee for every clone.

## CI

`.github/workflows/ci.yml` runs on every pull request to `main` and on `workflow_dispatch`. Neither it nor the E2E workflow runs on a push to `main`, so pull requests that pass separately but break together are caught only by a later pull request or by the [release checks](../LAUNCH_CHECKLIST.md#release-checks).

The `CI Success` job runs these steps in order. It starts with `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test:ci`, `pnpm check:edge` (from the root), `pnpm build`, a build of the release container, a migration run from that container against a disposable PostgreSQL 18, a coverage summary written to the step summary, and `pnpm audit --audit-level=high` (`continue-on-error: true`, advisory only).

`.github/workflows/e2e.yml` runs on every pull request and `workflow_dispatch`. On a pull request its test jobs are skipped unless `web/`, `extension/`, a root package file or the workflow itself changed. Its `E2E Success` job fails if the tests fail or were wrongly skipped. When the tests run, two jobs start side by side, each with its own `postgres:15` service container. `Database Tests` runs `pnpm test:db` against `flashnote_test`. `Web E2E` installs Chromium and WebKit, builds the app once, and runs Playwright on that build against `flashnote_e2e`, then the production smoke test. Playwright report and test results are uploaded as artifacts (7-day retention).

## Known Gaps

- `ci.yml` runs tests without PostgreSQL. The separate E2E workflow runs `pnpm test:db` and Playwright against dedicated PostgreSQL databases on relevant PRs and before a deploy, and reports `E2E Success`.
- No automated accessibility assertions: `axe-core`, `vitest-axe` and `jest-axe` are not in `web/package.json`. Rules 11 to 14 in CLAUDE.md are checked only by `eslint-plugin-jsx-a11y` (`web/eslint.config.mjs`) and manual review.
- No DAST and no secret scanning in `.github/workflows/`. The only security scan is `pnpm audit`, which is advisory.
- E2E clipboard coverage is two tests (`notes.spec.ts`: copy, then sign out clears the clipboard; `extension.spec.ts`: copy in the extension panel). Other copy paths are not covered in e2e.
- No e2e spec exercises rate-limit behavior or its user-facing message. Rate limiting is mocked in the integration test above.
- Only e2e tests tagged `@webkit` also run in WebKit, Safari's engine. Playwright's build is not Safari itself, and CI runs it on Linux, where date fields have no editor, so check a release that changes forms or dialogs in Safari too. Firefox is not tested.
- The production smoke test does not cover service-account sign-in to Vertex AI, a TLS connection to PostgreSQL, real Upstash or pilot mode. It runs `next start`, while the release container runs `web/server.js` from the standalone build.
