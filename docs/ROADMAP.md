# FlashNote Roadmap

**Last updated:** 2026-12-26

This is the single source of truth for the status of technical work. Two other files track specific things:

- [BUGS.md](./BUGS.md) lists open and suspected bugs.
- [LAUNCH_CHECKLIST.md](./LAUNCH_CHECKLIST.md) lists the gates for broader release.

FlashNote is a portfolio project. The current milestone is an invite-only evaluation with one or two physical therapists and time-limited recruiter demos, using fictional cases. Public registration, payments, and use with real patient data are deferred.

---

## Where things stand

What is built in this branch:

- **Auth.** Email/password signup with invite-code gating, email verification, password reset, opaque-token cookie sessions (24h idle, 7-day absolute), progressive lockout, and Upstash rate limiting.
- **Note generation.** Gemini via the existing provider; production config enforces Vertex AI with ADC, and a Claude provider exists for dev only. Template-driven prompts with explicit Gemini safety settings. A hallucinated-number detector. Patient context injected into generation. SOAP cards with inline editing and per-section copy.
- **PHI storage.** Patients (create, edit, archive, persistent context). Clinical notes with append-only versions. Note templates. Per-user style preferences. Notes list with literal text search over note content (#118). A generated note is reviewed in place of the form and saved, then opens on its own page.
- **Pilot mode.** Email-bound invites, seven-day grants with revocation, per-user and shared generation limits with an operator pause, an operator CLI, and a manual Cloud Run deploy workflow. Deployed to Cloud Run and Neon on 2026-12-26. The first end-to-end rehearsal passed that day, with a few checks still open ([checklist](./LAUNCH_CHECKLIST.md#fictional-data-pilot)). No outside testers have been invited. Fictional cases are not seeded yet.
- **Billing.** Stripe checkout, customer portal, and webhooks with idempotency and retry-safe rollback. Trial expiry enforced.
- **Logging.** Pino with the GCP config, PHI redaction paths, and a client telemetry endpoint (`/api/telemetry`). Sentry has been removed.
- **UI.** Sidebar dashboard layout and redesigned auth and marketing pages. Polish pass done: 44px touch targets, print stylesheet, reduced motion, 375px layouts.
- **Testing.** Vitest with 95% coverage thresholds and global mock isolation. Playwright and PostgreSQL integration tests run on relevant pull requests and on `main`. See [compliance/TESTING_STRATEGY.md](./compliance/TESTING_STRATEGY.md).
- **Infrastructure as code.** Terraform for Cloud Run, Cloud SQL, the global load balancer, Secret Manager, and IAM/WIF, plus a migration job. None of it has been applied. The Deploy workflow is disabled in GitHub.

---

## Next up

The invite-only, fictional-data pilot is FlashNote's only planned deployment. Its subdomain is the address to share with invited physical therapists and portfolio reviewers. Prioritize a reliable invite, generate, and save flow at that address. Staging and production are optional placeholders outside the current roadmap. The feature checklist below remains the product backlog.

### Private evaluation

- **Access.** Keep invite-only signup. Give each therapist and recruiter a named account. Add server-enforced expiration and a reversible disable control with session revocation. Seed fictional cases and give recruiters a smaller generation allowance. Apply the recruiter access policy below.
- **Deployment.** Keep Next.js, PostgreSQL, Cloud Run, and Vertex AI. Use a dedicated synthetic-only environment. Use request-based Cloud Run with zero minimum instances and its default HTTPS URL for the first invites. Use Neon Free once the existing migrations, TLS connection, and sign-in and note flow pass against a database that has gone idle. Keep `demo.<owned-domain>` as the desired address and defer the apex website. Verify runtime auth, secrets, migration and rollback, email, restore, and account isolation. The pilot app targets Gemini 3.5 Flash-Lite. Three direct requests with a basic SOAP schema passed on the global endpoint. Verify the app's full prompt and schema on the configured US Vertex AI endpoint, then smoke-test the deployed service with ADC. [Google model lifecycle](https://docs.cloud.google.com/gemini/platform/models/model-versions).
- **Entitlement and spend.** Pilot access bypasses subscription checks, and pilot mode disables payment paths. The [operator CLI](./LAUNCH_CHECKLIST.md#fictional-data-pilot) can inspect the shared attempt count, pause generation, and reset the allowances. Reconcile the attempt ledger with Cloud Billing for project totals. Record billable units by model and feature before adding speech, since the existing successful-generation counters are best effort.
- **Operations.** Use metadata-only logs and audits. Alert on uptime, database and model failures, metering gaps, and budget anomalies. Keep notes, transcripts, recordings, invite secrets, and sensitive query strings out of application and infrastructure logs. Verify the full invite → generate → save → revoke flow with synthetic test data. Count PT testers who return and complete notes independently of recruiter demos.

### Recruiter access and spend decisions

**Recruiter policy.** Bind a single-use invitation to a verified email address. Let the unredeemed invite expire after one week. Give the account a separate one-week window after redemption, with early revocation. Seed an initial visit and follow-up, and allow five live generation attempts. Keep the seeded review available when the allowance is exhausted. Extend access by request. A walkthrough with pre-generated drafts is the lower-cost option if account setup or live generation gets in the way.

**Initial generation limits.** Allow up to 50 attempts per PT tester and 5 per recruiter within a shared limit of 100 across the pilot, including operator smoke tests. Count retries that reach Vertex AI against both limits. Reset the allowances manually after reviewing actual usage.

**How to choose the budget.** Target near-zero fixed spend. Check the billing account’s available Cloud Run and supporting service allowances, database quotas, and email and rate-limiting tiers. Run representative fictional drafts on the candidate model and use measured provider units to estimate cost per attempt. Size PT allowances from the evaluation exercises and expected repeat use. Set a shared ceiling across both groups and reserve part of it for PTs if recruiter activity could consume their allowance. Approve the monthly budget from baseline costs, expected variable use, and headroom before provisioning. Review billed totals and quota hits before raising limits. [Google Cloud Pricing Calculator](https://cloud.google.com/products/calculator) · [Model pricing](https://cloud.google.com/model-garden/pricing) · [Cloud Billing budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)

**Near-zero-cost estimate, December 2026.** At occasional demo traffic, expect roughly $0 in monthly hosting and database charges within available free-tier quotas, with possible small usage charges for image storage, secret versions, traffic, or logging. Neon Free suspends its compute when idle and has usage limits. Accept cold starts and a possible service pause if quotas are exhausted. Rehearse wake-up, migrations, verified database TLS, and synthetic backup and restore. Keep routine uptime checks off the database-backed health endpoint so checks do not keep the database awake. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [Neon plans](https://neon.com/docs/introduction/plans) · [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing) · [Secret Manager pricing](https://cloud.google.com/secret-manager/pricing)

The always-on Cloud SQL and load balancer design would add roughly $28 per month before backups and traffic. Use the default Cloud Run HTTPS URL for the initial evaluation. Before using the demo subdomain, verify a low-cost front door that preserves session cookies and meets the project's TLS requirements. Cloud Run's direct custom domain mapping cannot enforce a TLS 1.2 minimum. [Cloud SQL pricing](https://cloud.google.com/sql/pricing) · [Load balancer pricing](https://cloud.google.com/load-balancing/pricing) · [Cloud Run custom domains](https://docs.cloud.google.com/run/docs/mapping-custom-domains)

For a sizing example, assume 4,000 input and 2,000 billed output tokens including reasoning per attempt. At published standard non-global rates, 100 live attempts cost about $0.68 on Gemini 3.5 Flash-Lite or $2.31 on Gemini 3.8 Flash at January 2027 rates. Measure actual token usage before raising the allowances. [Gemini pricing](https://cloud.google.com/model-garden/pricing)

### Note accuracy follow-up

The prompt redesign (#151) still misreads very terse shorthand, mostly numbers with no unit ([BUGS.md](./BUGS.md)). The test cases so far were written by the developer, so how often this happens in practice is unknown. Do this before a PT relies on generated notes, even with fictional cases:

1. Get 5–10 invented visits from a PT in their normal shorthand, with the finished note they would want for one or two.
2. Run them on Gemini 3.5 Flash-Lite and Gemini 3.8 Flash, and have the PT mark what is wrong or missing.
3. Choose the model, and decide whether the app should ask about a number with no unit before generating.

### After the evaluation

- **Voice dictation.** Compare OS dictation with web push-to-talk and short cloud transcription. Require review in the shorthand editor and meter audio separately. Defer ambient recording and raw-audio persistence.
- **Browser extension.** Start with a Manifest V3 launcher that opens the authenticated web editor. Use PT feedback to decide whether a side panel or one explicitly supported synthetic EMR workflow warrants new permissions, API surface, and distribution work. Keep server authorization and quotas in the same Next.js application. A richer client would need a scoped API and revocable auth. EMR insertion would also need explicit preview and confirmation, narrowly scoped browser permissions, and wrong-patient and wrong-field tests. Use private trusted-tester distribution if packaging is needed.
- **Follow-up retrieval.** Validate whether one clinician-selected prior visit improves a draft before introducing ranked retrieval or embeddings.

### 1. Close the generate → save loop

A generated note now replaces the form for review, and Save note stores it and opens its page. Unsaved generations never reach the database.

| Task | Status |
|---|---|
| Wire save into the generation flow (`saveNoteAction`) | ✅ |
| Move the generated note out from under the form (BUG-UI-12): review in place of the form, then save and open the note | ✅ |
| Add a "New note" link from the patient detail page, prefilled with the patient | ✅ |
| E2E: generate → save → appears in patient history | ✅ |

The editor can link or create a patient after the draft starts. The remaining Additional Context decision is tracked in [BUGS.md](./BUGS.md).

### 2. Triage the bug backlog

Work through [BUGS.md](./BUGS.md). The backlog was re-verified against the code on 2026-11-07, and the three security and data-integrity bugs it found are fixed. Next by severity: the accessibility section, then error handling.

### 3. Note management features

| Task | Status |
|---|---|
| Per-section copy | ✅ |
| Literal text search over note content | ✅ (#118) |
| Fill-in-the-gap prompts: show each alert inside the section it belongs to, with choices the therapist picks (for example goal met, progressing, or not met, and why). The app inserts the sentence. No extra AI call. Alerts would need to name their section and gap | ❌ |
| Regenerate one section of a draft from the therapist's correction. Treat the correction as part of the notes, show old and new before replacing, warn when other sections may now disagree, and count it against generation limits. Magic Edit (section 5) is the saved-note counterpart | ❌ |
| Billing code details on hover, focus, or tap: a plain-language summary of each code, a link to CMS guidance, and what in the notes it came from. Check AMA licensing before using official CPT wording | ❌ |
| Search by patient name and date range | ❌ |
| Auto-generated note titles (the `title` field exists; nothing generates a title) | ❌ |
| PDF export (patient, provider, date, SOAP sections) | ❌ |
| Time-saved tracking on the dashboard (per note and cumulative) | ❌ |
| Rate a generated note: a quick score and an optional comment, so testers can flag problems in the app. Treat the comment as PHI | ❌ |

### 4. Quality

| Task | Status |
|---|---|
| Run real PostgreSQL integration tests in the E2E workflow | ✅ |
| `vitest-axe` assertions in component tests | ❌ |
| `@axe-core/playwright` audits in e2e | ❌ |
| `@axe-core/react` dev overlay | ❌ |
| E2E: copy edge cases | ❌ |
| E2E: rate-limit UX | ❌ |
| Secret scanning (GitLeaks) in CI | ❌ |

### 5. Retention features

| Task | Status |
|---|---|
| Shorthand macros (e.g. `mtjm` expands to full text), stored per user | ❌ |
| Magic Edit: a free-text instruction re-edits a saved note and creates a new version | ❌ |
| Failed-payment email (the `invoice.payment_failed` handler currently sends none) | ❌ |

### 6. Clinic features

The org tables and DAL (`organizations`, `organization_members`, `invite_codes`) already exist. Nothing in the UI uses them yet.

| Task | Status |
|---|---|
| Team dashboard (`/dashboard/team`) with per-therapist usage | ❌ |
| Org management actions: invite, remove, seat utilization | ❌ |
| Shared templates and macros across a clinic | ❌ |
| Clinic plan with seat-based Stripe billing, plus pricing page | ❌ |
| Leave an org and transfer ownership | ❌ |

The original design spec is [APP_GATING_STRATEGY.md](https://github.com/Matthew-Nelson/flash-note/blob/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/docs/planning/APP_GATING_STRATEGY.md), a historical copy that also describes the removed extension.

---

## Deferred: public access, payments, and real patient data

The [launch checklist](./LAUNCH_CHECKLIST.md) records requirements for any future release beyond the pilot. Public access, payments, and clinical use are outside the current roadmap. A clinical evaluation using real patient data requires its own approval and operating controls before any such data enters the system.

---

## Ideas (not scheduled)

OAuth/social login, treatment-plan generation, a custom template builder UI, conversational or review modes, and Mermaid diagrams of the database schema and auth flow in the docs. Earlier research for these is in the [historical docs](#history).

API-as-a-service is not planned. Pursuing it would require extracting a standalone API server (see the ADR in CLAUDE.md).

---

## Recently completed

| When | Work |
|---|---|
| 2026-12 | Generating a note now shows a skeleton of it in place of the disabled form. A dropped generate or save request no longer loses the shorthand or the draft. Fixed the shimmer on loading placeholders, which had no visible highlight. |
| 2026-12 | Rehearsed the live pilot from invite to revocation. Fixed two problems it found: a sleeping Neon database failing the first request (#141) and Vertex AI rejecting every generation (#143). |
| 2026-12 | First pilot deployment. The release image can now run its own migrations, and CI checks that (#139). |
| 2026-12 | Fictional-data pilot: invite-only access, generation limits, operator CLI, and the Deploy Pilot workflow (#137). CI now builds the release container. |
| 2026-12 | Redesigned the clinical workspace. Added Recent Work, in-editor patient linking and creation, a separate visit date, and navigation warnings for unsaved edits. |
| 2026-11 | Generate → save loop: a generated note is reviewed in place of the form, saved, and opened on its own page; patients link to a new note for them. |
| 2026-11 | Bug backlog re-verified against the code. Fixed: forms that sent credentials or PHI as a GET before hydration, generation and save accepting any user's template, patient updates that couldn't clear optional fields, and an unvalidated `?patientId=` on the new-note page. |
| 2026-11 | #127 Playwright suite rewritten for cookie sessions, running on `main` after merge. #128 `next build` no longer needs runtime secrets. #129 ignore local artifacts. |
| 2026-11 | #126 Security tests made able to fail; global Vitest mock isolation. #121 Closed PHI leaks and a TLS bypass found in the test audit. #120 Restored 95% branch coverage and fixed delimiter-tag reassembly. |
| 2026-11 | #118 Full-text search on the notes list. #117 Cataloged BUG-UI-12. #122, #123 Dependency advisories and the Zod 4 migration. |
| 2026-08 – 10 | Relicensed MIT with a not-for-clinical-use disclaimer. Dependency advisory patches (#119). |
| 2026-04 | PHI storage: patients, clinical notes with versioning, templates, style preferences, prompt assembly, safety settings, hallucination detector. |
| 2026-03 | UI polish pass. Pino logging, client telemetry, Sentry removal. Terraform, deploy pipeline with a migration job, deep health check. |
| 2026-02 – 03 | Next.js migration: Express backend and Chrome extension removed. UI redesign phases A–D. |

---

## History

On 2026-11-07, the previous roadmap, planning specs, audits, research, and GSD phase plans (`.planning/`) were removed from the working tree. They described completed work or the deleted architecture. Browse them as they were at [commit bac14f6](https://github.com/Matthew-Nelson/flash-note/tree/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/docs) ([`.planning/`](https://github.com/Matthew-Nelson/flash-note/tree/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/.planning)).
