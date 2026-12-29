# FlashNote - Claude Code Instructions

FlashNote helps physical therapists turn shorthand into SOAP notes. The app is in `web/`. This file holds the rules; [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers how it is built and why, and [docs/README.md](docs/README.md) lists the other docs.

## ⚠️ CRITICAL: Healthcare Software Standards

**This is healthcare software. Patient safety and data protection are non-negotiable.** The current pilot uses fictional cases only, but every line is written to the standard real patient data needs.

- **HIPAA compliance is mandatory.** Violations carry civil and criminal penalties.
- **MVP-quality code is NOT acceptable.** All code must be production-ready, thoroughly tested, and security-hardened.
- **Protect patient data at all costs.** Exposing PHI (Protected Health Information) is catastrophic for patients and the business.
- **When in doubt, be more secure.** Fail closed: deny access by default, and never expose data in an error state.
- **No shortcuts on validation or sanitization.** Treat every input as malicious.
- **Audit everything security-relevant.** If it touches auth, PHI, or access control, it gets logged.

## Working Relationship

- Be matter-of-fact, straightforward, and concise. No filler, no hand-waving.
- Challenge my assumptions. I am sometimes wrong — say so directly, with evidence cited as `file_path:line_number`.
- When there's a tradeoff, present the options with pros/cons and let me decide. Don't silently pick the easier path.
- Don't provide timeline estimates for any work.

## Code Discipline

- **Read the code before changing it.** Never assume: don't trust comments, names, plans, summaries, or memory. Re-read the files you'll modify at the start of each session.
- **Fix bugs when you find them** in code you're working on, and raise every known issue. Don't defer them or call them out of scope, unless the fix needs genuinely unrelated infrastructure changes.
- **Take the correct approach, not the easy one.** "Acceptable for now" is not acceptable.
- **Only change what's needed.** Don't refactor adjacent code or add docstrings to functions you didn't touch.
- **Don't over-engineer.** No premature abstractions, single-use feature flags, or one-off helpers.
- **Don't add dead code**: commented-out alternatives, unused imports, or shims for code just written.
- **Verify after you act.** Run the relevant tests and re-read your diff before calling work done.
- **Work in phases** that can each be tested and committed. Finish one before starting the next.

## Architecture Decisions

These are deliberate. Don't re-litigate them without new information. Reasons are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#decisions).

- One Next.js 16 app (App Router), with no separate API server.
- Google Cloud for real patient data, so that one BAA covers it: Cloud Run, Cloud SQL, Vertex AI. The fictional-data pilot uses Neon in place of Cloud SQL.
- PostgreSQL through `pg` with raw SQL. No ORM.
- Opaque session tokens in a cookie, with session state in the database. No JWT.
- All data access goes through the DAL ([Rule 5](#rule-5-all-data-access-must-go-through-the-dal)).
- Gemini through Vertex AI is the only LLM provider. Production must never call the direct Gemini API. Local development can set `USE_MOCK_AI=true`.
- Notes reach an EMR by copy and paste only.
- Note versions are append-only. Notes and patients are archived, never deleted.

## Code Conventions

- `server/` is server-only. Modules there import the `server-only` package, so importing one from a Client Component fails the build. Add it to every new one.
- `lib/` is shared by client and server: no database imports, no Node-only APIs.
- `actions/` holds thin Server Actions, one file per domain. They handle cookies, call `server/`, and return results. ESLint rejects importing the database pool or `withTransaction` there.
- Default to Server Components. Add `'use client'` only for browser APIs, event handlers, or client state. Never fetch client-side what the server can fetch.
- Files are `kebab-case.ts`, components `PascalCase.tsx`, tests `*.test.ts(x)`, Playwright specs `*.spec.ts`.
- TypeScript strict mode is mandatory. No `any` without explicit justification. Handle every error and promise rejection.

## HIPAA Compliance (MANDATORY)

**PHI protection:**
- NEVER log PHI (patient names, dates of birth, medical record numbers, note content, diagnosis, treatment details)
- NEVER include PHI in error messages, stack traces, or API responses beyond what's necessary
- NEVER put PHI in a URL. Search terms are PHI and are sent only in a request body
- NEVER store PHI in cookies, client-side state, or browser storage longer than the active session
- NEVER transmit PHI without TLS. All connections MUST use TLS 1.2+
- ALWAYS sanitize data before logging, and assume any user-provided content may contain PHI

**Audit requirements** ([events and write paths](docs/compliance/AUDIT_LOGGING_REQUIREMENTS.md)):
- Log ALL authentication events (login, logout, failed attempts). The sliding refresh that extends an active session is not one
- Log ALL authorization failures (access denied events)
- Log note generation metadata (timestamp, user ID, success or failure) but NEVER content
- Audit logs must be immutable and retained for 6 years. Retention is [not set up yet](docs/LAUNCH_CHECKLIST.md#operations)

Enforce least privilege on all data access.

## Security Requirements

- All data access requires a valid session, except public pages and auth flows.
- Passwords: bcrypt with at least 12 rounds.
- Password policy: 8 to 72 characters with an uppercase letter, a lowercase letter, and a number. The source of truth is `passwordSchema` in `web/src/lib/schemas/auth.ts`. When it changes, update the hints in `web/src/app/signup/SignupForm.tsx` and `web/src/app/reset-password/page.tsx`.
- Sessions: 24-hour idle timeout with sliding refresh, 7-day absolute maximum (`web/src/server/db/config.ts`), checked against the database on every request.
- Session cookie: `httpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` in production (local development uses HTTP). It holds ONLY an opaque random token. The database stores its hash. Never put PHI or user data in any cookie.
- Logout must delete both the session row and the cookie.
- Rate limits must be Redis-backed (Upstash), never in memory. Cloud Run can restart or add instances at any time, so no durable or shared state may live in process memory. The limits are in `web/src/server/lib/rate-limit.ts`.
- Login allows 5 attempts per 15 minutes per IP and email, and 30 per IP. Credential limits keyed by IP alone count an IPv6 /64 as one IP.
- Limits that guard a password, token, or code must refuse when Redis can't answer.
- Never take the client IP from the left of `x-forwarded-for`, which callers control. Use `getRequestContext` (`web/src/server/lib/request-context.ts`); see [client IP](docs/ARCHITECTURE.md#client-ip).
- `proxy.ts` must not query the database, and it is never a security boundary.
- Sanitize or encode user-provided content before rendering it.

## Mandatory Engineering Rules

These are requirements, not guidelines. Code and docs cite them by number, so never renumber them.

### Rule 1: Multi-Step Security Operations MUST Use Database Transactions

Writes that must succeed or fail together MUST run in `withTransaction` (`web/src/server/db/transaction.ts`), using the `client` it passes in. Sequential `pool.query()` calls guarantee nothing. Any throw rolls back and is rethrown. For an expected refusal, throw the service’s [typed TransactionAbort subclass](#error-codes) when available. Otherwise throw `new TransactionAbort('error_code')`.

This covers any multi-table write, including sign-in, registration, and password reset, which must update the password, delete every session, and reset the lockout together. Two paths keep their own transaction on one client: `withBillingTransaction` (`web/src/server/dal/users.ts`) and the pilot generation reservation (`web/src/server/dal/pilot-generation.ts`).

### Rule 2: Never Display Server Error Messages to Users

User-facing errors MUST be curated client-side strings mapped from error codes. Never put `err.message` from a server response into UI state. This covers every `catch` in a Client Component and every Server Action error.

### Rule 3: Always Validate Data from External Sources at Runtime

Parse with Zod before use: form data, URL parameters, webhook payloads (after verifying the signature), cookie values, and anything read from browser storage. Never cast external data with `as SomeType`. The session token is the one exception: hashing it and finding its row is the check.

### Rule 4: Clear PHI from Client State on Logout

On logout, ALL of these must happen:
- **Server**: delete the session row and clear the session cookie.
- **Client**: clear generated notes and input fields (quick notes, patient context), clear the clipboard, and abort in-flight requests.

Set state to empty explicitly. Components that hold PHI must use `usePhiCleanup` (`web/src/hooks/use-phi-cleanup.ts`).

### Rule 5: All Data Access MUST Go Through the DAL

`web/src/server/dal/` is the single point of authorization enforcement: may this user see this record, not just is someone signed in.

- Pages, components, actions, and Route Handlers must never import the pool or contain SQL. All SQL lives in the DAL.
- Every DAL function that returns a user's data must take a `userId` or a `QueryScope` and filter on it. No "trust the caller". Only lookups that come before there is a user, by email, token hash, or invite code, are exempt.

### Rule 6: Tests Must Exercise Real Security Mechanisms

Never mock the mechanism under test. Specifically:
- **Rate limit tests** must show that requests are blocked after the limit
- **Webhook tests** must show that invalid signatures are rejected (don't mock `constructEvent` to succeed)
- **Auth tests** must show that invalid and expired sessions are rejected
- **DAL tests** must show that user A cannot reach user B's data

Security-critical paths (auth, authorization, data handling) must have tests. See the [testing strategy](docs/compliance/TESTING_STRATEGY.md).

### Rule 7: Error Messages MUST Be Generic in All Environments

Never return a raw `err.message` or a stack trace from the server, even in development or staging, where test data may be realistic. Details belong in server logs.

### Rule 8: Server-Side Authorization Is Mandatory (Never Client-Only)

The redirect in `proxy.ts` is a UX check. The real gates are the session lookup in every page and action, then the DAL's check on each record.

- Every page under `/dashboard` must call `getDashboardSession()` (`web/src/server/lib/dashboard-session.ts`) itself, not rely on the layout. Other protected pages must call `getSession()` and redirect if it is null. Both throw when the lookup fails; let that reach `error.tsx`, and never redirect to `/login` for it.
- Server Actions must validate the session before doing anything for a signed-in user.
- Subscription-gated features must check the subscription on the server.
- Client-side auth state is for display only, never for security decisions.

### Rule 9: Audit Logs Must Be in the Same Transaction as the Action

Write the audit row with `auditService.logWithClient` in the transaction it documents. Where that isn't possible, `auditService.log` must be used, which logs a failed write at `error` level so it surfaces in Cloud Error Reporting.

### Rule 10: Database Query Results Must Be Defensively Checked

Never use `result.rows[0]!`. Check that a row exists first, including after `INSERT ... RETURNING` and `UPDATE ... RETURNING`. Always use parameterized queries, and never concatenate user input into SQL.

### Rule 11: Every Interactive Element Must Have an Accessible Name

Icon-only buttons need `aria-label`, with `aria-hidden="true"` on the icon. Inputs need a `<label>` with `htmlFor`. Links need descriptive text, not "click here".

### Rule 12: Color Contrast Must Meet WCAG AA

4.5:1 for normal text; 3:1 for UI components and large text (24px+, or bold from 18.66px). No gradient text on light backgrounds. Verify with a contrast checker before shipping.

### Rule 13: Dynamic Content Must Use aria-live Regions

Loading, error, success, and copy feedback must be announced: `aria-live="polite"` normally, `"assertive"` for errors. The live region must already be in the DOM when its content changes, so render the content conditionally, never the region.

### Rule 14: Pages Must Have Semantic Landmarks and Sequential Headings

Every page must have one `<main id="main-content">` (the skip link's target) and exactly one `<h1>`. Never skip heading levels. Use `<nav>` for navigation and `<header>` for page headers. Decorative SVGs must have `aria-hidden="true"`.

## Logging

Silent failures are unacceptable. Use `logger` (`web/src/server/lib/logger.ts`) on the server and `web/src/lib/telemetry.ts` in the browser. ESLint bans `console.*`. The logger's PHI redaction is a backstop, not permission to log PHI.

- If you catch an error and don't rethrow it, log it at `error` level with context. Failures in billing, audit logging, auth, note generation, security controls, and external services are always `error`.
- Use `warn` or lower for expected refusals (invalid input, missing auth, a user reaching a rate limit) and for background work that retries itself.
- Every entry has a `source` and, for errors, an `errorType`, both in `snake_case`: `{ err: error, source: 'action_save_note', errorType: 'save_note_failed', userId }`. The source names the module, in new code with its kind first: `dal_`, `service_`, `action_`, `route_`, or `client_`, such as `dal_usage`.
- Safe to log: UUIDs (`userId`, `sessionId`, resource IDs), status codes, durations, counts.
- **NEVER log:** patient names, note content, diagnosis or treatment; email addresses (use `userId`); request or response bodies; search terms; URLs with their query string; error text built from user input.

## Commands

```bash
# From the repository root
pnpm check          # The web check below, then the edge Worker check
pnpm check:edge     # Type-check and test the edge Worker alone

cd web
pnpm dev            # Development server
pnpm check          # Lint, type check, unit tests with coverage thresholds
pnpm build          # Production build
pnpm test:db        # Integration tests; needs DATABASE_URL_TEST, a local database ending in _test
pnpm test:e2e       # Playwright: recreates flashnote_e2e, starts its own server on :3100
pnpm db:migrate     # Run migrations
pnpm db:reset       # Erase local flashnote_dev and refill it with fictional records
pnpm check:ai <gcp-project>  # Sends a fictional case to the real model (billed); run before deploying prompt or model changes
```

The pilot deploys by hand. See [how each part deploys](docs/LAUNCH_CHECKLIST.md#how-each-part-deploys).

## Work and Documentation

- Follow the [work tracking instructions in AGENTS.md](./AGENTS.md#work-tracking). Prioritize the fictional-data pilot.
- Follow the [rules for docs](docs/README.md#rules-for-these-docs), and update a doc in the change that makes it wrong.
- This repository is public. Never commit secrets, patient data, or business, financial, or personal planning.
- Use Context7 MCP for library and API documentation, setup, and configuration steps without being asked. If unavailable, use local or official documentation matching the resolved version. Report anything you cannot verify.

## Task details

Read each applicable section before changing a UI mutation, Server Action, Route Handler, ID schema, or error code.

### Server Actions

All mutations from the UI use Server Actions, except audio uploads and signing out, which use Route Handlers.

- Note, patient, and style-preference actions must call `guardAction` (`web/src/server/lib/action-guard.ts`) before any data access and return its refusal unchanged. Other signed-in actions use `requireSession` from the same file.
- Validate input with Zod before any database access that uses it.
- Return `{ success: true, data }` or `{ success: false, error }`, where `error` is a code and never a raw message (Rule 2).
- Never `throw` for an expected error such as failed validation or auth. Throw only for unexpected ones, which reach `error.tsx`.
- Next.js protects Server Actions against CSRF, so they need no extra handling.

### Route Handlers

Use `app/api/.../route.ts` only for what can't be a Server Action, such as webhooks. Audio uploads are one, because Next.js runs a page's actions one at a time and an upload would hold up the rest. Server Action CSRF protection does not apply to them:

- A handler that changes data must verify a signature or secret, or implement CSRF protection.
- A new one that must stay open and accepts input must be rate limited, validate that input with Zod, and return no user data. `/api/telemetry` is the example to follow.

### ID schemas

ID fields use `z.guid()`, never `z.uuid()`. The seeded SOAP template and section IDs (`00000000-0000-0000-0000-0000000000NN`) are not RFC 9562 UUIDs, so `z.uuid()` rejects them.

### Error codes

Reuse an existing code before adding one. Declare action codes in `web/src/lib/types/actions.ts`.

For notes and patients, use `NoteActionResult` or `PatientActionResult`. Throw `NoteTransactionAbort` or `PatientTransactionAbort` for expected transaction refusals in those services. Note and patient codes get their user-facing text in `web/src/components/notes/error-messages.ts` and `web/src/components/patients/error-messages.ts`. The generation form overrides some note messages and owns the pilot generation codes.

Auth and billing actions use `ActionResult<Data, ErrorCode>` with a union per action. Their pages map codes locally. In a fallback branch, use `result.error satisfies ...` to list the codes intentionally given generic handling. This makes new codes a type error while keeping a safe runtime fallback.

Common ones: `unauthenticated`, `email_not_verified`, `invalid_credentials`, `trial_expired`, `subscription_required`, `rate_limit_exceeded`, and `service_unavailable` (the session or a rate limit could not be checked, so the request was refused). `session_expired` is the `?reason=` a page sends to `/login`, not a code that actions return.
