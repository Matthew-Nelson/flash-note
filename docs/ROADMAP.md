# FlashNote Roadmap

**Last updated:** 2026-12-29

[GitHub Issues](https://github.com/Matthew-Nelson/flash-note/issues) tracks actionable work. The [pilot milestone](https://github.com/Matthew-Nelson/flash-note/milestone/1) lists work required for the fictional-data evaluation. The [launch checklist](./LAUNCH_CHECKLIST.md) records operator procedures and release verification.

FlashNote is a portfolio project. The current milestone is an invite-only evaluation with one or two physical therapists and time-limited recruiter demos, using fictional cases. Public registration, payments, and use with real patient data are deferred.

---

## Where things stand

What is built in this branch:

- **Auth.** Email/password signup with invite-code gating, email verification, password reset, opaque-token cookie sessions (24h idle, 7-day absolute), progressive lockout, and Upstash rate limiting.
- **Note generation.** Gemini via the existing provider; production config enforces Vertex AI with ADC. Template-driven prompts with explicit Gemini safety settings. A check for degrees, strength grades, minutes and percentages missing from the input, listed on the review screen. Patient context injected into generation. SOAP cards with inline editing and per-section copy. Only SOAP notes can be generated for now: a template with any other section is refused before the model is called. A custom template builder stays under [Ideas](#ideas-not-scheduled).
- **PHI storage.** Patients (create, edit, archive, persistent context). Clinical notes with append-only versions. Note templates. Per-user style preferences. Notes list with literal text search over note content (#118). A generated note is reviewed in place of the form and saved, then opens on its own page.
- **Pilot mode.** Email-bound invites, seven-day grants with revocation, per-user and shared generation limits with an operator pause, an operator CLI, and a manual Cloud Run deploy workflow. First deployed to Cloud Run and Neon on 2026-12-26 and last updated on 2026-12-28, with a few checks still open ([checklist](./LAUNCH_CHECKLIST.md#fictional-data-pilot)). No outside testers have been invited. New recruiter accounts start with two fictional visits (#178), which has not been checked on the pilot yet.
- **Billing.** Stripe checkout, customer portal, and webhooks with idempotency and retry-safe rollback. Trial expiry enforced.
- **Logging.** Pino with the GCP config, PHI redaction paths, and a client telemetry endpoint (`/api/telemetry`). Sentry has been removed.
- **UI.** Sidebar dashboard layout and redesigned auth and marketing pages. Signed-in pages use a compact layout. Polish pass done: 44px targets on touch devices, print stylesheet, reduced motion, 375px layouts.
- **Testing.** Vitest with 95% coverage thresholds and global mock isolation. Playwright and PostgreSQL integration tests run on relevant pull requests and before a deploy. See [compliance/TESTING_STRATEGY.md](./compliance/TESTING_STRATEGY.md).
- **Infrastructure as code.** None. The [Terraform](https://github.com/Matthew-Nelson/flash-note/tree/3f1778940d728b07b19b1fa7ce4455c2edaa762e/infra) and [Deploy workflow](https://github.com/Matthew-Nelson/flash-note/blob/3f1778940d728b07b19b1fa7ce4455c2edaa762e/.github/workflows/deploy.yml) for a Cloud SQL and load balancer deployment were never applied and have been removed.

---

## Next up

The invite-only, fictional-data pilot is FlashNote's only planned deployment. Prioritize a reliable invite, generate, and save flow at the pilot address. The [pilot milestone](https://github.com/Matthew-Nelson/flash-note/milestone/1) tracks remaining engineering work, and the [pilot checklist](./LAUNCH_CHECKLIST.md#fictional-data-pilot) records what to verify before inviting testers.

### Private evaluation

Use named, expiring accounts in the synthetic-only Cloud Run environment. Before inviting a PT, finish the [remaining checks](./LAUNCH_CHECKLIST.md#before-inviting-a-physical-therapist). Learn [note accuracy](https://github.com/Matthew-Nelson/flash-note/issues/158) from the PT's feedback while they use the pilot, with few, easy requests. The AI can misread very terse shorthand, such as a number with no unit, so PTs are told to check every number and unit. Before giving recruiters their own accounts, confirm the seeded cases on the deployed pilot ([checklist](./LAUNCH_CHECKLIST.md#before-recruiter-demos)). Use invite redemption, quota hits, and repeat note completion to evaluate the pilot. Keep usage reporting and logs free of note content.

### Recruiter access and spend decisions

**Recruiter policy.** Bind a single-use invitation to a verified email address. Let the unredeemed invite expire after one week. Give the account a separate one-week window after redemption, with early revocation. Signup seeds one fictional patient with an initial visit and a follow-up (`web/src/server/services/recruiter-cases.ts`). Allow five live generation attempts. Keep the seeded review available when the allowance is exhausted. Extend access by request. A walkthrough with pre-generated drafts is the lower-cost option if account setup or live generation gets in the way.

**Initial generation limits.** Allow up to 50 attempts per PT tester and 5 per recruiter within a shared limit of 100 across the pilot, including operator smoke tests. Count retries that reach Vertex AI against both limits. Reset the allowances manually after reviewing actual usage.

**How to choose the budget.** Target near-zero fixed spend. Check the billing account’s available Cloud Run and supporting service allowances, database quotas, and email and rate-limiting tiers. Run representative fictional drafts on the candidate model and use measured provider units to estimate cost per attempt. Size PT allowances from the evaluation exercises and expected repeat use. Set a shared ceiling across both groups and reserve part of it for PTs if recruiter activity could consume their allowance. Approve the monthly budget from baseline costs, expected variable use, and headroom before provisioning. Review billed totals and quota hits before raising limits. [Google Cloud Pricing Calculator](https://cloud.google.com/products/calculator) · [Model pricing](https://cloud.google.com/model-garden/pricing) · [Cloud Billing budgets](https://docs.cloud.google.com/billing/docs/how-to/budgets)

**Near-zero-cost estimate, December 2026.** At occasional demo traffic, expect roughly $0 in monthly hosting and database charges within available free-tier quotas, with possible small usage charges for image storage, secret versions, traffic, or logging. Neon Free suspends its compute when idle and has usage limits. Accept cold starts and a possible service pause if quotas are exhausted. Rehearse wake-up, migrations, verified database TLS, and synthetic backup and restore. Keep routine uptime checks off the database-backed health endpoint so checks do not keep the database awake. [Cloud Run pricing](https://cloud.google.com/run/pricing) · [Neon plans](https://neon.com/docs/introduction/plans) · [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing) · [Secret Manager pricing](https://cloud.google.com/secret-manager/pricing)

The always-on Cloud SQL and load balancer design would add roughly $28 per month before backups and traffic. The pilot uses a Cloudflare Worker (`edge/`) to serve `pilot.flashnote.co` instead, within the Workers free plan. Pilot traffic then passes through Cloudflare, so revisit this before any real patient data. Cloud Run's direct custom domain mapping cannot enforce a TLS 1.2 minimum. [Cloud SQL pricing](https://cloud.google.com/sql/pricing) · [Load balancer pricing](https://cloud.google.com/load-balancing/pricing) · [Cloud Run custom domains](https://docs.cloud.google.com/run/docs/mapping-custom-domains)

For a sizing example, assume 4,000 input and 2,000 billed output tokens including reasoning per attempt. At published standard non-global rates, 100 live attempts cost about $0.68 on Gemini 3.5 Flash-Lite or $2.31 on Gemini 3.8 Flash at January 2027 rates. Measure actual token usage before raising the allowances. [Gemini pricing](https://cloud.google.com/model-garden/pricing)

### After the evaluation

- **Audio capture.** Let clinicians dictate, or record a whole visit, and review the resulting shorthand before a note is generated, in the web app and in the extension's side panel. Order: prove long recordings and accuracy, dictation in the web app, dictation in the extension, then full visits in both. Audio is never written to disk or a database. Dictation stores no separate transcript, and a full visit's transcript is deleted when the note is saved. Testing uses fictional visits only. See the [work plan](./AUDIO_PLAN.md).
- **Browser extension.** The side panel is [built](./ARCHITECTURE.md#browser-extension) but not published or enabled on the pilot. Next are a Chrome Web Store listing and recording from the panel. Google [does not accept](https://developer.chrome.com/docs/webstore/troubleshooting) an extension whose only purpose is to launch a web page, and might read a panel that only frames our site that way.
- **Fill EMR.** A button, shown only in the extension's side panel, that puts a reviewed note into the EMR page. Start with one EMR and fictional patients. It waits on a list of that EMR's real note fields, gathered with a clinic's permission. Until it ships, notes reach an EMR by copy and paste only.
  - **Write only.** The extension finds the fields and checks that they are empty. It never sends chart contents to FlashNote.
  - **Safe filling.** The PT previews and confirms each fill. The extension fills only the tab in view, never replaces existing text, and never saves the chart. The PT is responsible for having the right chart open. A field that has no single match, or whose label is wrong, falls back to copy.
  - **Field map.** The web app serves a versioned map of each EMR's fields, kept under version control, so a renamed field needs a web deploy and not a store release. The map is data only, because Google [does not allow](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) an extension to run logic from a server.
  - **Add my EMR.** The PT picks their EMR from the ones we support, and Chrome asks them to allow that site. The extension lists only those sites, as [optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions), so none is granted at install and adding one later doesn't turn the extension off. A new EMR then needs a store release. Asking for any site would avoid that, but is a much broader request for Google to review. A PT whose EMR is not listed can tell us its name, which helps decide what to support next. Nothing is captured from the page.
  - **When the button shows.** Until an EMR is added, the panel offers "Add my EMR" instead, because Chrome doesn't tell the extension which site is open without that permission. After that, "Fill EMR" works only while the EMR is the tab in view, and otherwise says to open it. Copy is always there.
  - **Later.** Automatic reports that a field was not found, with no page content. Then, if those are not enough, a page scan that the PT starts and reviews, which collects only approved details about fields and never their contents.
- **Follow-up retrieval.** Validate whether one clinician-selected prior visit improves a draft before introducing ranked retrieval or embeddings.
- **Previous visits panel.** A linked patient's earlier notes, shown for reference while writing a new one. Tabled for now.

- **Draft and note management.** Explore section-level fill-in prompts, focused regeneration with review and quota accounting, and billing-code explanations with a licensing check before using official wording. Other candidates include patient and date filters, generated titles, PDF export, and time-saved reporting.
- **Quality.** Candidate investments include automated accessibility checks, browser coverage for copy and rate-limit behavior, and CI secret scanning.
- **Retention and teams.** Consider per-user shorthand macros, edits that create a new saved version, and clinic workflows for usage, membership, shared templates, and seat billing if the pilot supports pursuing them. Earlier design context is in the [historical gating strategy](https://github.com/Matthew-Nelson/flash-note/blob/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/docs/planning/APP_GATING_STRATEGY.md).

---

## Deferred: public access, payments, and real patient data

The [launch checklist](./LAUNCH_CHECKLIST.md) records requirements for any future release beyond the pilot. Public access, payments, and clinical use are outside the current roadmap. A clinical evaluation using real patient data requires its own approval and operating controls before any such data enters the system.

---

## Ideas (not scheduled)

OAuth/social login, treatment-plan generation, a custom template builder UI, conversational or review modes, rating a generated note (a quick score and an optional comment, treated as PHI), and Mermaid diagrams of the database schema and auth flow in the docs. Earlier research for these is in the [historical docs](#history).

API-as-a-service is not planned. Pursuing it would require extracting a standalone API server (see [Decisions](./ARCHITECTURE.md#decisions)).

---

## Project history

| When | Work |
|---|---|
| 2026-12 | The review screen lists degrees, strength grades, minutes, and percentages that are not in the input (#179). Saved notes show their original shorthand (#180). |
| 2026-12 | New recruiter accounts start with a fictional patient and two saved visits (#178, #181). |
| 2026-12 | Bounded the billing-minutes check, which crafted notes could use to stall the server (#177). |
| 2026-12 | Removed the dev-only Claude provider. Gemini is the only provider; local work can use `USE_MOCK_AI`. |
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

The [previous roadmap](https://github.com/Matthew-Nelson/flash-note/blob/d4f87616987eb1e2ef9321b62364ef7e804b7469/docs/ROADMAP.md) preserves the feature tables and early pilot planning details.

On 2026-11-07, the previous roadmap, planning specs, audits, research, and GSD phase plans (`.planning/`) were removed from the working tree. They described completed work or the deleted architecture. Browse them as they were at [commit bac14f6](https://github.com/Matthew-Nelson/flash-note/tree/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/docs) ([`.planning/`](https://github.com/Matthew-Nelson/flash-note/tree/bac14f6460a91f9ad03698ff66ab9ce0460ca7c3/.planning)).
