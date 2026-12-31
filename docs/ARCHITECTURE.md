# Architecture

How FlashNote is built, and why. The rules for changing it are in [CLAUDE.md](../CLAUDE.md).

## Decisions

- **One app.** A single Next.js app with an integrated server, because there is one web client and no plan to offer an API. Offering note generation to other platforms would mean extracting an API server, and would reopen this decision.
- **Google Cloud for real patient data.** Cloud Run, Cloud SQL, and Vertex AI are covered by one BAA. Cloud Run was chosen over Vercel because it runs the app as a long-lived container, so a normal `pg.Pool` works. The original comparison is in the [Next.js migration plan](https://github.com/Matthew-Nelson/flash-note/blob/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/docs/archive/planning/NEXTJS_MIGRATION_PLAN.md) (historical).
- **The pilot differs.** It uses fictional cases only, and runs on Cloud Run and Vertex AI with [Neon](./ROADMAP.md#private-evaluation) as the database, Upstash for rate limits, Resend for email, and a Cloudflare Worker (`edge/`) in front.
- **Opaque session tokens, not JWTs.** Every request already reads the database to check for revoked sessions and ended access, so a JWT would save nothing. The token is a random UUID, and the database stores only its SHA-256 hash.
- **A data access layer (DAL).** All SQL is in `web/src/server/dal/`, so there is one place to audit for who can read what.
- **Gemini through Vertex AI.** Chosen for cost. The model defaults to `gemini-3.5-flash-lite` (`web/src/server/db/config.ts`). Production accepts only a Vertex AI endpoint, which the BAA covers, or a stand-in model server on the same machine.
- **Raw SQL, no ORM.** PostgreSQL through `pg`.
- **Copy and paste into the EMR.** There is no direct EMR integration.
- **The extension frames the app.** The side panel shows the web app in a frame, so there is one UI and one login. The alternative, a UI built into the extension, would need an API and a second generate, review, and save flow. The cost is an exception to the ban on framing, for one extension ID. Reading or filling in EMR pages would reopen this decision.
- **Stored notes.** Patients, notes, and note versions are in PostgreSQL. Versions are immutable: triggers block `UPDATE` and `DELETE`. Notes and patients are archived, not deleted. PHI writes share a transaction with their audit rows.

## Project structure

```
web/src/
  app/                    # Next.js App Router: pages, layouts, error and loading boundaries
    login/ signup/ forgot-password/ reset-password/
    verify-email/ resend-verification/ check-email/   # Auth pages
    confirm-fictional-only/                           # Pilot confirmation for existing accounts
    pricing/ terms/ privacy/ baa/                     # Public pages
    dashboard/            # Signed-in pages: notes, patients, templates, settings
    api/
      webhooks/stripe/    # Stripe webhook
      health/             # Health check; reports whether the database answers
      sign-out/           # Ends the session, without depending on the router
      transcriptions/     # Turns one file of dictated audio into text
      telemetry/          # Client error reports, sent on to the server logger
      session-end/        # Clears the cookie of a session that has ended, then /login
      cleanup/webhook-events/  # Deletes old webhook events; nothing calls it yet
  actions/                # Server Actions: auth, billing, notes, patients, templates
  components/             # React components: ui/ (primitives), auth/, notes/, patients/, layout
  hooks/                  # use-phi-cleanup, use-draft-guard
  lib/                    # Shared by client and server: Zod schemas, types, utilities, telemetry
  server/                 # Server-only
    dal/                  # All SQL, access scoping, row transforms
    services/             # Business logic: auth, billing, notes, patients, email, audit, llm/
    db/                   # Connection pool, transactions, env schema, migrations
    lib/                  # Logger, session, action guard, rate limits, request context
    prompts/              # LLM prompts
  test/                   # Test setup, helpers, factories, integration tests
  proxy.ts                # CSP nonce and optimistic redirects
  instrumentation*.ts     # Server onRequestError logging; client error capture
web/tests/e2e/            # Playwright suite
web/design-system/        # Design tokens and component classes
web/scripts/              # Pilot operator CLI and model check
extension/                # Chrome extension: a side panel that shows the app
edge/                     # Cloudflare Worker that serves the pilot at pilot.flashnote.co
site/                     # Static page for flashnote.co, deployed separately from web/
```

## Feature map

| Feature | Follow the code | Related test |
|---|---|---|
| Recruiter signup | [registerAction](../web/src/actions/auth.ts) → [register](../web/src/server/services/auth.ts) → [seedRecruiterCases](../web/src/server/services/recruiter-cases.ts) | [pilot-access](../web/src/test/integration/pilot-access.test.ts) |
| Patient creation | [createPatientAction](../web/src/actions/patients.ts) → [createPatientRecord](../web/src/server/services/patients.ts) → [createPatient](../web/src/server/dal/patients.ts) | [patients](../web/src/actions/patients.test.ts) |
| Draft generation | [NoteGenerationForm](../web/src/components/notes/NoteGenerationForm.tsx) → [generateNoteAction](../web/src/actions/notes.ts) → [generateDraft](../web/src/server/services/note-generation/generate-draft.ts) → [generateNote](../web/src/server/services/note-generation.ts) | [note-generation](../web/src/server/services/note-generation.test.ts) |
| SOAP instructions | [getSystemPrompt](../web/src/server/prompts/system.ts), [assembleUserPrompt](../web/src/server/prompts/assemble.ts), and stored [`note_template_sections.prompt_instructions`](../web/src/server/db/migrations/008_supported_claims_prompts.sql) | [assemble](../web/src/server/prompts/assemble.test.ts) |
| Pilot attempt limits | [beforeAttempt](../web/src/server/services/note-generation.ts) → [reservePilotAttempt](../web/src/server/dal/pilot-generation.ts) | [pilot-access](../web/src/test/integration/pilot-access.test.ts) (limits), [pilot-reservation-deadline](../web/src/test/integration/pilot-reservation-deadline.test.ts) (timing) |
| Draft saving | [saveNoteAction](../web/src/actions/notes.ts) → [saveNote](../web/src/server/services/notes.ts) | [draft-history](../web/src/test/integration/draft-history.test.ts) |

## Database

Migrations are in `web/src/server/db/migrations/` and run in filename order. `migrate.ts` records them in a `migrations` table.

Accounts, auth, and billing:

- `users`: accounts, subscription, organization, email verification, lockout state
- `sessions`: hashed tokens and expiry, with the IP address and user agent at sign-in
- `email_tokens`: hashed email verification and password reset tokens, with expiry
- `audit_logs`: immutable through triggers. See [audit logging](./compliance/AUDIT_LOGGING_REQUIREMENTS.md)
- `usage`: monthly note and token counts per user
- `organizations`, `organization_members`: clinics with seat limits. Members leave by soft delete
- `invite_codes`: personal or clinic invitations, with expiry
- `legal_acceptances`: consent per document version, including the pilot's fictional-patients confirmation
- `processed_webhook_events`: makes Stripe webhooks idempotent

Fictional-data pilot (`PILOT_MODE`):

- `pilot_access`: one grant per pilot invite, bound to an email, with the tester's role, end date, and disable flag
- `pilot_generation_control`: a single row with the current allowance cycle and the operator pause
- `pilot_generation_attempts`: one row per reserved model attempt, counted against the per-user and shared limits

PHI and notes:

- `patients`: patient records and persistent clinical context (PHI)
- `clinical_notes`: SOAP content, the original quick notes, and the context given to the AI (PHI)
- `note_versions`: append-only history of each section (PHI)
- `note_generations`: one salted fingerprint per generated draft, with the model and app version, and no note text. A save that claims a draft is refused unless its AI text matches
- `note_templates`, `note_template_sections`: the built-in SOAP template is seeded with fixed IDs that are not RFC 9562 UUIDs
- `user_style_preferences`: each user's style per section

Queries on patients, notes, and versions take a `userId` or a `QueryScope` (`web/src/server/dal/scope.ts`). A scope can be a user or an organization, but every page and action passes a user scope today, so clinic members do not see each other's records.

## Requests

### Proxy

`web/src/proxy.ts` runs before pages, on the Node.js runtime. It does not query the database, so that it stays fast. It:

- sets the `Content-Security-Policy` header, with a new nonce for each request. `frame-ancestors` allows the extension in `EXTENSION_ID`, or nobody
- redirects `/dashboard/*` and `/confirm-fictional-only` to `/login` when there is no session cookie, except for a submitted confirmation form
- redirects `/login` and `/signup` to `/api/session-end` when there is one, except for a submitted form. That route looks the session up. If it has ended, the route clears the cookie and goes to `/login`. If it is live or the lookup fails, the route keeps the cookie and goes to `/dashboard`. A page that rejects the session passes `/login` a `?reason=`, which is shown only if the navigation began on one of our own pages (`Sec-Fetch-Site: same-origin`)
- drops `?q=` from old patient and note list links, because search terms are PHI

Every other page passes through. The matcher skips `/api/*`, so Route Handlers get no CSP header from it.

### Browser extension

`extension/` holds no patient data, credentials, or app logic. Its side panel frames `/panel`, which redirects to `/dashboard`, so what the panel opens can change without a store update. Its only site permission is the app's own address. That permission is why Chrome sends the `SameSite=Lax` session cookie to the frame. The panel and ordinary tabs therefore share one session, and the extension never handles the token.

Signing out in one window tells the others through a `BroadcastChannel` (`web/src/lib/sign-out.ts`). `DashboardShell` then replaces the page with a "Signed out" screen at once, waits briefly for a save in progress, and loads `/login`, which says so if that save could not be confirmed. A session that ends by expiry or a password reset sends no such message.

Signing in or up also tells the others (`web/src/lib/sign-in.ts`), with the user's ID. A window on `/login` opens the dashboard, unless it shows a sign-out notice, such as a save that could not be confirmed, which stays until it is dismissed. A window that shows a different user's dashboard clears itself the same way, then opens the new one. The same user's windows are left alone, so that unsaved work is kept.

In the window that signs out, `DashboardShell` hides the page until `/login` loads, and shows it again if signing out fails.

The `key` in `extension/src/manifest.json` is public. It fixes the extension's ID, which must match the server's `EXTENSION_ID`. To try it locally, set `EXTENSION_ID` as in `web/.env.example`, then:

```sh
node extension/build.mjs http://localhost:3000   # without an address, it targets the pilot
```

Load `extension/dist` from `chrome://extensions` with developer mode on.

Closing the panel ends the page in it, with any unsaved note. Stripe checkout and the billing portal don't open in the panel, so they must open in a tab before the extension is used outside the pilot, which hides billing. Dictation is not supported there yet. Chrome does not show a microphone prompt in a side panel, so recording there needs an extension page, opened in a tab, that asks once, plus `microphone` in the frame's `allow` list. Recording that continues after the panel closes needs an offscreen document in the extension.

### Dictation

Off until an operator [turns it on](./LAUNCH_CHECKLIST.md#dictation). The switch is `pilot_generation_control.dictation_enabled`, read for every page and upload, so it needs no deploy. With `USE_MOCK_AI=true` it is always on and returns a labelled mock. The [audio plan](./AUDIO_PLAN.md) has what comes next.

- **Recorder** (`web/src/lib/audio/recorder.ts`): turns the microphone into complete files of about a minute, cut at pauses. It reports a lost, muted or stalled microphone. It stops after 2 minutes of silence or 15 minutes in all.
- **Queue** (`web/src/lib/audio/dictation.ts`): keeps files in memory, sends them in order to `POST /api/transcriptions`, and retries lost connections. If the server refuses, it holds the audio until the clinician tries again. The note form gets the text once all of it is back. Sign-out, another user signing in, and leaving the page discard everything.
- **Bar** (`web/src/components/notes/DictationControl.tsx`): a microphone button in the Session Notes box, which opens into the recording controls. It floats over the text, which fades out behind it. It takes its colors from the sidebar and its size from `--fn-control-h`. `FrameMatrix` draws rows of logo frames that swell with the voice. For people who ask for reduced motion, they only brighten.
- **Route** (`web/src/app/api/transcriptions/route.ts`): checks access, rate limit, type and size, and stores neither the audio nor the text. A required header names the user who started the recording, so audio is refused if someone else has signed in since. The header also stops requests from other sites.
- **Transcription** (`web/src/server/services/transcription.ts`): sends each file once to `gemini-3.5-transcribe` on Vertex AI, through the same client as note generation. The browser does the retrying. A file the model can't decode, blocks, or answers at too great a length is skipped with a warning. Any other rejection holds the audio. Its word list has only names of tests, movements and treatments, because a listed number or everyday word could be written where something else was said.

### Client IP

Rate limits and audit rows need the visitor's real IP. Cloud Run appends the address it saw to `x-forwarded-for` but keeps whatever the caller sent, so only entries counted from the right can be trusted. `getRequestContext` skips `TRUSTED_PROXY_COUNT` entries from the right (default `1`). The right value depends on the path:

- `0` for the pilot's direct `run.app` address, and for local development
- a load balancer in front adds hops. Check the value against a live request, because one that is too high lets callers choose their own IP

Visitors to `pilot.flashnote.co` arrive through the Worker, which sends their address in `x-edge-client-ip`. It is used only when the request also carries a secret listed in `EDGE_SECRETS` (`web/src/server/lib/edge-client-ip.ts`).

## Logging and errors

- **Server:** Pino (`web/src/server/lib/logger.ts`). Production output follows the Cloud Logging format, so `error` entries can group in Cloud Error Reporting. Development uses `pino-pretty`.
- **Browser:** `web/src/lib/telemetry.ts` posts uncaught errors, error boundary reports, and failed action calls to `/api/telemetry`, which logs them through Pino.
- **Next.js:** `onRequestError` in `web/src/instrumentation.ts` logs unhandled errors from pages and actions, without the query string.
