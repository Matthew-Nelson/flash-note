# Launch Checklist

Engineering and operations gates for broader release, payments, and real patient data. The invite-only evaluation with fictional cases has its own scope in the [roadmap](./ROADMAP.md#private-evaluation).

Business formation, insurance, tax, and marketing tasks are not tracked in this repo.

## Fictional-data pilot

### How each part deploys

| Part | How it deploys |
|------|----------------|
| `web/` (the app) | By hand: run CI and E2E on `main` ([commands](#release-checks)), then run [Deploy Pilot](../.github/workflows/deploy-pilot.yml) from `main` and approve it. |
| `site/` (`flashnote.co`) | Automatically, when a change under `site/` reaches `main`. Cloudflare Workers Builds runs it. The trigger is set in Cloudflare, on the `flashnote-site` Worker, not in this repo. It needs the Cloudflare Workers & Pages GitHub app to have access to this repository. |
| `edge/` (`pilot.flashnote.co`) | By hand, after merging. See below. |
| `extension/` | By hand, through the Chrome Web Store. Not published yet. See [Browser extension](#browser-extension). |

To deploy a change to `edge/`, log in to Wrangler and run this from an up-to-date `main`:

```sh
cd edge
npx wrangler@4.177.0 deploy
```

The Worker keeps its secret between deploys. First-time setup, replacing the secret, and going back to `run.app` are under [Pilot address](#pilot-address).

### Setup and first deploy

- [x] GitHub `pilot` environment requires a reviewer and deploys only from `main`. The `PILOT_*` variables used by [Deploy Pilot](../.github/workflows/deploy-pilot.yml) are set.
- [x] Google Workload Identity Federation accepts only a manual Deploy Pilot run from `main` of this repository, in the `pilot` environment (2026-12-26).
- [x] Artifact Registry repository, migration and runtime identities, and Secret Manager values work in a deploy.
- [x] Cloud Resource Manager API is enabled on the pilot project. The deploy step uses it to look up the project number.
- [x] The migration job reads the direct Neon URL secret and the service reads the pooled one (2026-12-26).
- [x] Both URLs verify certificates (`sslmode=verify-full`, 2026-12-26).
- [x] Cloud Run serves the release commit (`DEPLOY_VERSION`) on 100% of traffic, using the same image as the migration job (2026-12-28).
- [x] Migrations 001 to 010 are applied (010 on 2026-12-28), and `/api/health` reports the database connected with the 30s statement timeout (2026-12-26).

### Release checks

Deploy Pilot refuses a commit unless CI and E2E have both passed for it on `main`. Merging does not start them, so run both and wait for them to pass before each deploy:

```sh
gh workflow run ci.yml --ref main
gh workflow run e2e.yml --ref main
```

This can be the first time the latest merged pull requests are tested together. If `main` moves before the deploy, run them again.

### Access checks on the live pilot

- [x] A request with a made-up `X-Forwarded-For` value is recorded in the audit log under the real address (2026-12-26). `TRUSTED_PROXY_COUNT=0` rests on Cloud Run behaviour that Google does not document, so repeat this if the hosting path changes.
- [x] The sixth failed login for one email in 15 minutes is refused, even with a different made-up `X-Forwarded-For` value each time (2026-12-26).
- [x] Dashboard pages without a session, and the patients page with made-up session cookies, redirect to login (2026-12-26).
- [x] The Stripe webhook and cleanup routes return 404 in pilot mode (2026-12-26).

### Pilot address

`pilot.flashnote.co` is a Cloudflare Worker (`edge/`) that forwards to Cloud Run. The Worker and the app share a secret, which is how the app knows it can trust the visitor IP the Worker reports. Do these in order, because Deploy Pilot fails until the secret exists and sends email links to the new address:

- [x] (2026-12-26) Generate one secret (`openssl rand -hex 32`). Store it as `edge-secrets` in Secret Manager, readable by the runtime account, and as `EDGE_SECRET` on the Worker (`npx wrangler secret put EDGE_SECRET` from `edge/`). Never print it or commit it.
- [x] (2026-12-26) Deploy the Worker with `npx wrangler deploy` from `edge/`. It does not deploy on merge.
- [x] (2026-12-26) Run Deploy Pilot.
- [x] (2026-12-26) `curl -I http://pilot.flashnote.co/login` redirects to `https`. This relies on Always Use HTTPS, a Cloudflare setting for the whole domain.
- [x] (2026-12-26) `curl https://pilot.flashnote.co/api/health` prints readable JSON with the database connected. Wrangler's local server returns gzip even to clients that did not ask for it, so confirm the live one does not.
- [x] (2026-12-26) Through `pilot.flashnote.co`: sign in, generate a fictional note, and complete a password reset from its email link.
- [x] (2026-12-26) Save a note through `pilot.flashnote.co` and reopen it. The address bar stays on `pilot.flashnote.co`.
- [x] (2026-12-26) Visitors are identified by their real IP. Five failed sign-ins through the Worker, each with a different made-up `x-edge-client-ip` and `X-Forwarded-For`, counted with a sixth on `run.app`, which was refused. The limit is per IP and email.
- [x] (2026-12-26) The `LOGIN` row in `audit_logs` shows your own address, including when you send made-up `x-edge-client-ip` and `X-Forwarded-For` values. A Cloudflare address means the secrets do not match. The logs then show `edge_secret_mismatch`.
- [x] (2026-12-26) `flashnote.co` requires TLS 1.2 or later in Cloudflare, and a TLS 1.1 request to the pilot is refused.
- [x] (2026-12-26) Cloudflare Web Analytics is off for `flashnote.co`, so nothing is added to the app's pages.
- [x] (2026-12-26) Links on `flashnote.co` (`site/public/index.html`) point to the new address.

Sessions do not carry over from the `run.app` address, so testers sign in again. That address keeps working.

To replace the secret, set `edge-secrets` to `old,new` and run Deploy Pilot, change the Worker's `EDGE_SECRET` to the new one, then set `edge-secrets` to the new one alone and deploy again. If the secrets stop matching at any point, visitors arriving through the Worker share a few IP buckets, so the login limits can block all of them.

To go back to `run.app`, set `web_url` in the workflow to the service URL and run Deploy Pilot, then point the links in `site/public/index.html` back to it. The Worker keeps forwarding until you delete it in Cloudflare. Deleting it stops pilot traffic through Cloudflare, and breaks links in emails already sent with the new address.

### Browser extension

The extension only frames the app, so most changes to the panel are a web deploy. A store release is needed when `extension/src/` or `extension/build.mjs` changes. The extension holds no secrets, and its ID is public.

The pilot refuses to be framed unless the `PILOT_EXTENSION_ID` variable is set in the GitHub `pilot` environment and the app has been deployed since. To see which extension the live pilot allows, where `'none'` means no extension:

```sh
curl -sI https://pilot.flashnote.co/login | grep -io "frame-ancestors [^;]*"
```

To package it, run this from an up-to-date `main`. The build targets the pilot when it is given no address, and Google requires `manifest.json` at the top of the ZIP file. An old ZIP file is deleted first, because `zip` would add to it:

```sh
node extension/build.mjs
rm -f extension/flashnote-extension.zip
(cd extension/dist && zip -r ../flashnote-extension.zip .)
```

#### First release

Do these in order. Google's reviewer opens the live pilot, so it must already allow the extension when you submit.

- [ ] Add icons to `extension/src` and list them in `manifest.json`. There are none yet.
- [ ] Package the extension and upload it to the [developer dashboard](https://chrome.google.com/webstore/devconsole) as a draft, without submitting it. This gives it its permanent ID. We have not uploaded one yet, so if the dashboard refuses the manifest's `key`, remove it from the uploaded copy only.
- [ ] Copy the public key from the dashboard's Package tab into `key` in `extension/src/manifest.json`, so that local copies have [the same ID](https://developer.chrome.com/docs/extensions/reference/manifest/key). Change the ID in `web/.env.example` to match. The e2e tests work it out from `key`.
- [ ] Set the variable with `gh variable set PILOT_EXTENSION_ID --env pilot --body <id>`, then run the [release checks](#release-checks) and Deploy Pilot. The command above shows the new ID.
- [ ] Load the packaged build unpacked. Against the live pilot, sign in, generate and copy a fictional note, and sign out in a tab while the panel is open.
- [ ] Fill in the listing. Describe writing notes beside the EMR, because Google rejects an extension whose only purpose is to open a web page. Justify `sidePanel` and the site permission. The privacy policy link needs a finished policy, and the live page is [a placeholder](#legal-and-compliance).
- [ ] Give the reviewer a pilot account in the Test instructions tab. Never put its password in this repository. Check that the account won't expire during the review.
- [ ] Set visibility to Unlisted, so that only people with the link can install it. [The review is the same](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution) for every setting.
- [ ] Submit with automatic publishing off. An approved version must be published [within 30 days](https://developer.chrome.com/docs/webstore/publish), or it has to be reviewed again.
- [ ] Publish, install it from the store link, and repeat the check above.

#### Later releases

1. Raise `version` in `extension/src/manifest.json`. The store accepts only a higher number.
2. Deploy the web app first if both changed. Installed copies update later, so the app must keep working with the version before.
3. Package, upload, and submit. If the update asks for more permissions, Chrome turns the extension off for each person [until they accept](https://developer.chrome.com/docs/webstore/update).

#### Undoing a release

- **A bad extension version:** [roll back](https://developer.chrome.com/docs/webstore/rollback) in the dashboard. It needs a new version number but no review.
- **Turn the panel off for everyone:** run `gh variable delete PILOT_EXTENSION_ID --env pilot`, then Deploy Pilot. Ordinary tabs keep working.

### Rehearsal with a fictional case

Setup:

- [x] Operator account created and a `pt` invite issued (2026-12-26).

The first run was on 2026-12-26 and used three live generation attempts. Rely on the integration tests for running out of attempts.

Signup and sign-in:

- [x] Signup works with the invited email. It is refused with an unused code and a different email, and with a code that was already used (2026-12-26).
- [x] Signup is refused with no code and with a code that never existed (2026-12-26).
- [x] Before verifying, the dashboard is refused. The E2E suite covers this (`email-verification.spec.ts`); it was not confirmed on the live pilot.
- [x] The verification email arrives and its link works (2026-12-26).
- [x] Sign out, sign back in, and complete a password reset (2026-12-26).

Notes:

- [x] The first database request after Neon has gone idle works (2026-12-26). Before #141 it could fail, because the app stopped waiting after 2s.
- [x] Generate a note from fictional shorthand on the US Vertex AI endpoint (2026-12-26). The first two attempts failed until #143.
- [x] Edit and save it, then reopen it after signing back in and check its version history (2026-12-26).
- [x] The CLI `status` command counts the attempts (2026-12-26).
- [x] `pause` blocks generation with a clear message, keeps the shorthand, and does not use an attempt (2026-12-26).
- [x] Saved notes stay readable during a pause, and generation works again after `resume` (2026-12-26).

Ending access:

- [x] `disable` ends the open session, and the next sign-in shows the access-ended message. `enable` allows a fresh sign-in (2026-12-26).
- [x] `revoke` on a second, unused invite makes its code stop working (2026-12-26).

Records:

- [x] The audit log has a row for signup, sign-in, generation, save, disable, and revoke (2026-12-26).
- [x] A search of the service's logs found no note text or email address from the rehearsal (2026-12-26).
- [x] The same search with a fictional patient linked to the note did not find the patient's name (2026-12-26).

### Release check, 2026-12-28

Commit `978275c`, checked in Chrome through `pilot.flashnote.co` with one live generation attempt:

- [x] `pnpm check:ai` passed before the deploy.
- [x] A session and a note from before the deploy still work.
- [x] A generated note matches its fictional shorthand. After an edit on the review screen, its history keeps the AI's text as version 1, and the saved note shows the context given to the AI.
- [x] Editing a saved note, search and settings work, and an unknown note ID shows the not-found page.
- [x] Signing out right after saving an edit keeps the edit, and the dashboard then asks for sign-in.
- [x] The audit log has rows for the sign-ins, three failed sign-ins, a password reset, the sign-out, the new patient and their edit, the generated, saved, edited and viewed notes, and the unknown note ID that was refused. The service's logs have no errors, note text or patient name.

A password reset page opened nine seconds before the new version took over could not be submitted until it was reloaded. This is the open-tab problem described below.

### Before inviting a physical therapist

- [x] The [fictional-patients-only acknowledgement and reminders](https://github.com/Matthew-Nelson/flash-note/issues/182), the number warnings ([#179](https://github.com/Matthew-Nelson/flash-note/pull/179)) and the shorthand on saved notes ([#180](https://github.com/Matthew-Nelson/flash-note/pull/180)) are deployed.
- [x] The operator CLI can extend access by seven days (`extend`).
- [x] In Safari, sign in, open a note, and sign out (2026-12-31).
- [ ] Avoid deploying while a tester is working. An open tab keeps the old version, a submit from it may fail, and refreshing loses unsaved shorthand.
- [x] `pnpm check:ai` sends the app's real prompt to Vertex AI (see the operator reference). The mocked tests did not catch #143.
- [x] A sending domain is verified in Resend, and mail reaches an address outside the Resend account (2026-12-26).
- [x] Test messages to `support@flashnote.co`, `privacy@flashnote.co`, and `legal@flashnote.co` arrive (2026-12-31). Replies come from the operator's own address, which is accepted for the pilot.
- [x] Redeeming an invite emails the operator (2026-12-26). Deploys fail without the `PILOT_ALERT_EMAIL` secret in the GitHub `pilot` environment.
- [x] The operator CLI exits with an error when an ID or email matches nothing.
- [x] Google Cloud budgets exist for the pilot project: $2 total, $1 for Cloud Run, and $1 for Vertex AI, with alerts at 50%, 80%, and 100% (2026-12-26). They send alerts and do not stop spending; the generation limits and the operator `pause` do that.
- [x] The leftover `example.com` test account stays. It has no pilot grant, so it cannot sign in.

[Note accuracy](https://github.com/Matthew-Nelson/flash-note/issues/158) does not hold up an invite. It is learned from the PT's feedback during [onboarding](#onboard-a-physical-therapist). The AI can still misread very terse shorthand, such as a number with no unit, so testers must check every number and unit.

### Before recruiter demos

- [ ] Confirm a new recruiter account can open the [seeded fictional initial visit and follow-up](https://github.com/Matthew-Nelson/flash-note/issues/159) and the shorthand saved with each.
- [ ] A recruiter account stops at five generation attempts, and its seeded cases stay readable.

### Demo to a recruiter

**Live walkthrough (works today).** Use your own `pt` account and share your screen.

1. A day before, run `status`. It shows whether generation is paused and how many of the shared 100 attempts all accounts have used this cycle. It does not show your own use, which stops at 50, or when your access ends. Check both with the [per-account query](#per-account-usage). `extend` adds time, not attempts.
2. Save one or two fictional notes in advance, so there is something to show if generation fails.
3. A few minutes before, open the app. The first request after an idle period is slow.
4. Suggested path: patient page → paste shorthand → generate → point out the alerts, billing, and what the note leaves out → save → version history. Also show any numbers the review screen lists to check, and open "Original session notes" on the saved note.

**Their own account.** Finish the [checks above](#before-recruiter-demos) first. A new account with the `recruiter` role starts with one fictional patient, an initial visit and a follow-up. Follow the onboarding steps below with the `recruiter` role, which allows 5 attempts per cycle. Retries count, so that can be fewer than 5 notes.

### Onboard a physical therapist

1. Check that [Before inviting a physical therapist](#before-inviting-a-physical-therapist) is done.
2. Run `issue` with the `pt` role and their email address. The code works only with that address and expires in 7 days. The app does not send it.
3. Send them the signup link and the code yourself, with these ground rules:
   - We’re still in pilot, so please use fictional patients and visits only. If you enter real details by mistake, stop and tell me.
   - Check every number and unit against your shorthand. The note is a draft.
   - Access lasts 7 days from signup and can be extended. It allows 50 attempts at generating a note. Automatic retries count as attempts, so expect somewhat fewer than 50 notes.
   - The review screen lists degrees, strength grades out of 5, minutes, and percentages that are in the draft but not in the shorthand or patient context. It does not check other numbers, such as pain scores, reps, or distances, or whether a number is used correctly: "15 reps" in the shorthand hides a wrong "15°". An empty list does not mean the note is right.
   - When a note gets something wrong, leaves something out, or adds something, send the fictional shorthand and a line saying what. A quick message is enough.
4. When they sign up you get an alert with their user ID. Keep it: `extend`, `disable`, and `enable` need it. If you did not expect the alert, run `disable`.
5. During the week, run `status` to watch the shared total: all accounts together get 100 attempts per cycle, so a tester can be stopped before reaching 50. Use the [per-account query](#per-account-usage) to see one tester's use. Do not deploy while they are working.
6. Check in twice at most, in passing: after their first few notes, ask whether anything was wrong, missing, or added; near the end of the week, ask what they had to fix most often. Record what you learn in [#158](https://github.com/Matthew-Nelson/flash-note/issues/158), which is public: fictional shorthand only, and nothing that identifies the tester.
7. At the end, run `extend` or let the access expire. Use `disable` to end it early. Delete the invite file.

### Operator reference

Before deploying a change to the prompts, the response schema, or the Gemini provider, run `pnpm check:ai <gcp-project> [gcloud-account]` from `web`. It sends one fictional case to the pilot's Vertex AI endpoint, with up to three retries, and fails on an error or an empty section. On a Mac it then sends a few seconds of computer speech for transcription and looks for a few key words and numbers. Compare the transcript it prints with `SPOKEN` in `web/scripts/check-ai.ts`, because it can pass with a wrong measurement. Run it before deploying a change to transcription too. Supply `DATABASE_URL` for a local database migrated from the same checkout, because the section instructions come from there. The call is billed but does not count toward the pilot allowance.

Before deploying, set a server-side statement timeout on the Neon login role used by the pilot runtime. When connected directly as that role to the pilot database, run `ALTER ROLE CURRENT_USER IN DATABASE neondb SET statement_timeout = '30s';`. Confirm `SHOW statement_timeout;` returns `30s` through the pooled URL once its existing server connections have expired. A shared login role also gets this setting on new direct connections to the same database.

On a fresh, migrated pilot database, create a CLI audit actor with this one-time SQL procedure using an authorized direct connection. It creates a placeholder address and an unknown password. The CLI uses database credentials.

```sql
WITH operator AS (
  INSERT INTO users (email, password_hash)
  VALUES ('pilot-operator@example.invalid', crypt(encode(gen_random_bytes(32), 'hex'), gen_salt('bf', 12)))
  RETURNING id
)
INSERT INTO audit_logs (user_id, action, status)
SELECT id, 'PILOT_OPERATOR_BOOTSTRAPPED', 'SUCCESS' FROM operator
RETURNING user_id AS id;
```

An operator with database access can issue and manage pilot invites from `web` using the commands below. Supply `DATABASE_URL` through the operator process environment and use the audit actor's existing user ID. The invite code is written to a new private file outside the repository. Both the unused invite and the redeemed account have separate seven-day windows. Re-enabling access preserves the original expiry and requires a fresh sign-in.

```sh
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts issue "$PILOT_OPERATOR_ID" pt "$PILOT_INVITEE_EMAIL" "$PILOT_INVITE_FILE"
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts revoke "$PILOT_OPERATOR_ID" "$PILOT_INVITEE_EMAIL"
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts disable "$PILOT_OPERATOR_ID" "$PILOT_USER_ID"
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts enable "$PILOT_OPERATOR_ID" "$PILOT_USER_ID"
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts extend "$PILOT_OPERATOR_ID" "$PILOT_USER_ID"
```

`revoke` cancels unredeemed invites for an email address. Use `disable` once the invite has been redeemed. `extend` adds seven days from today or the current end date, whichever is later. It does not re-enable a disabled account or reset its generation attempts. Use `recruiter` in place of `pt` for a recruiter account. Migration 007 assigns existing pilot grants the recruiter allowance. Use a named pilot account for operator smoke tests so its attempts count toward the shared allowance.

The same CLI accepts `status`, `pause <operator-id>`, `resume <operator-id>`, and `reset <operator-id>`, plus the [dictation switch](#dictation). Review the current-cycle count alongside actual Vertex AI usage before resetting. Reservations consume an allowance even if delivery to Vertex AI is uncertain. Reset starts a fresh cycle for all accounts and preserves the previous attempt history and pause state. A pause blocks new reservations. Requests that already hold a reservation may finish.

#### Dictation

Dictation stays off until someone turns it on, and later deploys don't change the choice. It applies to every account.

```sh
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts dictation-on "$PILOT_OPERATOR_ID"
NODE_ENV=development USE_MOCK_AI=true pnpm exec tsx --conditions=react-server scripts/pilot-access.ts dictation-off "$PILOT_OPERATOR_ID"
```

`dictation-off` hides the microphone on the next page load and refuses uploads at once. The last check comes once a file has fully arrived, so one that has passed it may still be sent to Google in the next few seconds. A page that is already recording keeps its audio and says dictation isn't available. Typing and note generation carry on. `pause` stops both.

Turn it on in this order, and turn it off if a step fails:

- [ ] Deploy with it off. Check that no microphone shows and that typed notes still work.
- [ ] Turn it on with no tester active. Dictate a fictional visit through `pilot.flashnote.co` in Chrome and in Safari, on a computer, an iPhone, and an iPad.
- [ ] Check that the audit log has an `AUDIO_TRANSCRIBED` row for each file, and that the service's logs hold none of the words.
- [ ] Before a tester uses it, [numbers, sides, and abduction or adduction are highlighted](./AUDIO_PLAN.md#1-dictation-in-the-web-app) for checking.
- [ ] Tell testers to dictate only made-up visits, away from patients. A microphone can record a real person nearby, which typing can't.

Transcription doesn't count toward the note attempts. Each user can send 60 files a minute, and the Google Cloud budgets only send alerts. To see use:

```sql
SELECT user_id, created_at::date AS day, status, COUNT(*) AS files,
       SUM((metadata->>'inputTokens')::int) AS input_tokens,
       SUM((metadata->>'outputTokens')::int) AS output_tokens
FROM audit_logs WHERE action = 'AUDIO_TRANSCRIBED'
GROUP BY 1, 2, 3 ORDER BY 2 DESC, 1;
```

#### Per-account usage

No CLI command shows one account's attempts or end date. With a read-only connection to the pilot database, run:

```sql
SELECT p.user_id, p.tester_role, p.expires_at, p.disabled_at IS NOT NULL AS disabled,
       COUNT(a.id) AS attempts_this_cycle
FROM pilot_access p
CROSS JOIN pilot_generation_control c
LEFT JOIN pilot_generation_attempts a ON a.user_id = p.user_id AND a.cycle = c.cycle
WHERE p.user_id IS NOT NULL
GROUP BY p.user_id, p.tester_role, p.expires_at, p.disabled_at;
```

The limits are 50 attempts for `pt` and 5 for `recruiter`. Each attempt is counted before it is sent to Vertex AI, including automatic retries and attempts that fail. `reset` is the only way to give an account more, and it resets every account.

### If real patient data is entered

The pilot is not approved for real patient information. Signup and the in-app reminders ask for fictional patients, but nothing stops someone typing real details. These steps limit the exposure. They are not legal advice and do not make the pilot HIPAA compliant.

1. Tell the tester to stop, close the app, and not send you the details, a screenshot, or a copy of the note.
2. Run [`disable`](#operator-reference) with their user ID. It ends their sessions and blocks sign-in, and deletes nothing. If other testers may be affected, `pause` generation too.
3. Do not open, copy, paste, export, or screenshot the data. Do not put it in a GitHub issue, an email, a chat, or an AI tool.
4. Write down only facts that identify no patient: when you were told, the tester's user ID, the IDs of the notes and patients involved, roughly when it was entered, whether a note was generated or saved, and what you have done since. Keep this outside the public repo.
5. Do not delete anything, including Neon branches and snapshots, and do not run `enable` for that account. Get privacy or legal advice first. It should cover whether anyone must be notified, by when, and what has to be kept.
6. Delete only once that advice says to, and plan for every place below.

**Where the data could be**

| Place | What it could hold |
|-------|--------------------|
| Neon tables | `patients` (name, date of birth, phone, email, context), `clinical_notes` (note text, original shorthand, and the patient or additional context given to the AI), and `note_versions` (the text of every saved section, including AI text the clinician replaced before saving). `note_generations` has a row for every generated draft, saved or not, with a fingerprint instead of its text. Archiving a note or patient only hides it. |
| Neon history, branches, and snapshots | Earlier states of those tables. The repo does not record the history window or whether other branches or snapshots exist, so check the Neon project. |
| Vertex AI | Dictation sends the recorded audio, which can include anyone nearby. Each generation sends the shorthand and patient context to Google, and automatic retries send them again, even if the note was never saved. The app does not control what Google keeps. Check Google's current data governance terms for Vertex AI, including caching and abuse monitoring. |
| Cloudflare | Traffic to `pilot.flashnote.co` passes through the Worker in `edge/`. It is set not to cache or log requests. Check Cloudflare's own terms for what it keeps. |
| Cloud Run logs | The app avoids logging patient data and redacts known fields (`web/src/server/lib/logger.ts`), but that does not prove the logs are clean. Searching for a patient's name puts it in a query, so get advice first. |
| `audit_logs` | Record IDs, times, and IP addresses. It is not meant to hold patient details, and its rows cannot be changed or deleted. |
| The tester's device | An open tab, the clipboard, and anything they copied elsewhere. |

**What removal would involve**

This has not been tested, and there is no script for it. The app cannot do it: it archives instead of deleting, and editing a note adds a version while keeping the old one.

- Triggers from migration 002 reject every update and delete on `note_versions`. Someone with the table owner's credentials would have to disable the delete trigger, remove the rows, and enable it again in one transaction.
- Foreign keys fix the order: `note_versions`, then `clinical_notes`, then `patients` and `note_generations`.
- The rows would still exist in Neon's history until its window passes, and in any branch or snapshot made earlier.
- Text already sent to Vertex AI or written to logs needs its own handling.

Before using it on the pilot, write the procedure down and rehearse it with a fictional note in a disposable database.

## Infrastructure

The repo has no setup for a deployment beyond the pilot, which has its own workflow and project. The [Terraform](https://github.com/Matthew-Nelson/flash-note/tree/3f1778940d728b07b19b1fa7ce4455c2edaa762e/infra) and [Deploy workflow](https://github.com/Matthew-Nelson/flash-note/blob/3f1778940d728b07b19b1fa7ce4455c2edaa762e/.github/workflows/deploy.yml) for one were never applied and have been removed.

Use the US Vertex endpoint set in [Deploy Pilot](../.github/workflows/deploy-pilot.yml). The removed files pin a retired model (`gemini-2.5-flash`) and a regional endpoint, so don't copy either.

- [ ] Define staging and production hosting, database, secrets and deployment
- [ ] Set `TRUSTED_PROXY_COUNT` for the chosen path, then send a made-up `X-Forwarded-For` value and check the recorded address. A value that is too high lets callers choose their own IP and avoid rate limits.
- [ ] Keep at least one instance running before real traffic
- [ ] Test a database backup restore

## Verification in staging

- [ ] Pino logs appear in Cloud Logging and errors group in Cloud Error Reporting
- [ ] Note generation works through Vertex AI with ADC (not an API key)
- [ ] Register → verify email → log in → generate → save → log out
- [ ] Stripe checkout (test mode) → webhook → subscription active → generation unlocked
- [ ] TLS 1.2+ only at the public endpoint (check with SSL Labs)
- [ ] Cloud SQL refuses unencrypted connections (check the instance's SSL mode). The app side is tested in `web/src/test/integration/db-config.test.ts`.
- [ ] OWASP ZAP baseline scan against staging
- [ ] No PHI in logs: generate a note with synthetic patient data and search the logs for it

## Operations

- [ ] Cloud Logging sink exporting audit entries to Cloud Storage with 6-year locked retention
- [ ] Alert policies: error spikes, auth failures, webhook failures
- [ ] External uptime monitor
- [ ] Schedule `/api/cleanup/webhook-events` with `CLEANUP_SECRET`. Nothing calls it today.
- [ ] Decide on session and email-token cleanup: `cleanupExpiredSessions` (`web/src/server/dal/sessions.ts`) and `cleanupExpiredTokens` (`web/src/server/services/token.ts`) exist, but nothing calls them

## Payments

- [ ] Stripe live mode: products/prices, customer portal, production webhook endpoint `https://<domain>/api/webhooks/stripe`
- [ ] Before enabling billing, check for users whose status did not come from a stored subscription. Webhooks match on `subscription_id`, so they cannot cancel or update these users. Expect no rows from:
  `SELECT id, subscription_status FROM users WHERE subscription_id IS NULL AND subscription_status IS DISTINCT FROM 'trialing' AND NOT is_deleted;`
  Also check for subscription and customer IDs left over from Stripe test mode. Live mode does not know them, so checkout or the customer portal fails for these users. Look up every ID from this query in live mode, clear the ones it does not have before switching the key, then run the query above again:
  `SELECT id, stripe_customer_id, subscription_id, subscription_status FROM users WHERE stripe_customer_id IS NOT NULL OR subscription_id IS NOT NULL;`
- [ ] Show when a canceled subscription ends. Stripe keeps the status `active` until the period ends, and the app reads neither `cancel_at_period_end` nor `cancel_at`, so the dashboard still says active.
- [ ] Failed-payment email to the customer (the `invoice.payment_failed` handler currently sends none)
- [ ] One real $1 charge, verified end to end, then refunded

## Legal and compliance

- [ ] Attorney review of `docs/legal/` drafts (Terms, Privacy, BAA). They still contain `[DATE]`-style placeholders.
- [ ] Replace the "PENDING LEGAL REVIEW" stubs at `/terms`, `/privacy`, and `/baa` with the final text
- [ ] Update the legal drafts for stored PHI. They were written for the earlier pass-through model.
- [ ] Legal document re-acceptance flow when a document version changes (not built)
- [ ] Google Cloud BAA in place, covering Cloud Run, Cloud SQL, and Vertex AI. It was recorded as signed in Feb 2026; that can't be verified from the repo.
- [ ] Review [compliance/INCIDENT_RESPONSE_PLAN.md](./compliance/INCIDENT_RESPONSE_PLAN.md) against the deployed system

## Launch gate

- [ ] Production stable for 48 hours with no unexplained errors
- [ ] Support email working
