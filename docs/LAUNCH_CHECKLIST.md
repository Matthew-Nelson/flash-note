# Launch Checklist

Engineering and operations gates for broader release, payments, and real patient data. The invite-only evaluation with fictional cases has its own scope in the [roadmap](./ROADMAP.md#private-evaluation).

Business formation, insurance, tax, and marketing tasks are not tracked in this repo.

## Fictional-data pilot

- [ ] Set up the GitHub `pilot` environment with a required reviewer and a main-only deployment rule. Configure the `PILOT_*` variables used by [Deploy Pilot](../.github/workflows/deploy-pilot.yml). Restrict Google Workload Identity Federation to this repository and the pilot environment.
- [ ] Provision the pilot Artifact Registry repository, migration and runtime identities, and Secret Manager values. Use a direct Neon URL for the migration identity and a pooled Neon URL for the runtime identity. Require certificate verification on both connections.
- [ ] Verify payment paths are disabled and generation limits are enforced in the pilot. Set `PILOT_DEPLOY_ENABLED=true` only after approving the deployment cost. On dispatch, the workflow checks both CI runs for the release commit before building or uploading an image. A docs-only commit at the tip of `main` has neither run, so dispatch the CI and E2E workflows on `main` first.
- [ ] Rehearse invite, email verification, sign-in, generation, save, and revocation using fictional cases. Check that email verification links use the Cloud Run service URL.
- [ ] Send a request to the deployed pilot with a made-up `X-Forwarded-For` value and confirm the audit log records your real address. `TRUSTED_PROXY_COUNT=0` rests on reported Cloud Run behaviour that Google does not document.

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
```

`revoke` cancels unredeemed invites for an email address. Use `disable` once the invite has been redeemed. Use `recruiter` in place of `pt` for a recruiter account. Migration 007 assigns existing pilot grants the recruiter allowance. Use a named pilot account for operator smoke tests so its attempts count toward the shared allowance.

The same CLI accepts `status`, `pause <operator-id>`, `resume <operator-id>`, and `reset <operator-id>`. Review the current-cycle count alongside actual Vertex AI usage before resetting. Reservations consume an allowance even if delivery to Vertex AI is uncertain. Reset starts a fresh cycle for all accounts and preserves the previous attempt history and pause state. A pause blocks new reservations. Requests that already hold a reservation may finish.

## Infrastructure (Terraform in `infra/`)

The Terraform is written. Nothing in the repo shows it has been applied (both tfvars files still contain placeholders), and the app has not been deployed.

- [ ] Replace `OWNER_PLACEHOLDER` / `OWNER_ID_PLACEHOLDER` in `infra/staging.tfvars` and `infra/production.tfvars`
- [ ] Replace the `gemini-2.5-flash` pins (recorded as retired by Google in December 2026) in `infra/cloudrun-service.tf` and `.github/workflows/deploy.yml` (staging and production). They override the app default of `gemini-3.5-flash-lite`. Move `GEMINI_API_URL` to the US endpoint used by `.github/workflows/deploy-pilot.yml` at the same time.
- [ ] Confirm `TRUSTED_PROXY_COUNT=2` for the load balancer path by sending a made-up `X-Forwarded-For` value and checking the recorded address. A value that is too high lets callers choose their own IP and avoid rate limits.
- [ ] Apply staging Terraform, then production
- [ ] Populate Secret Manager values (secret names in `infra/secrets.tf`)
- [ ] Set `cloudrun_min_instances = 1` in `infra/production.tfvars` before real traffic (currently `0`)
- [ ] Re-enable the Deploy workflow in GitHub (currently `disabled_manually`). `.github/workflows/deploy.yml` deploys on every green CI run on `main`.
- [ ] Point DNS at the load balancer (`manage_dns = false` by default; DNS is managed outside Terraform)
- [ ] Test a Cloud SQL backup restore (backups are configured in `infra/database.tf`: 30 retained)

## Verification in staging

- [ ] Pino logs appear in Cloud Logging and errors group in Cloud Error Reporting
- [ ] Note generation works through Vertex AI with ADC (not an API key)
- [ ] Register → verify email → log in → generate → save → log out
- [ ] Stripe checkout (test mode) → webhook → subscription active → generation unlocked
- [ ] TLS 1.2+ only at the load balancer (check with SSL Labs)
- [ ] OWASP ZAP baseline scan against staging
- [ ] No PHI in logs: generate a note with synthetic patient data and search the logs for it

## Operations

- [ ] Cloud Logging sink exporting audit entries to Cloud Storage with 6-year locked retention
- [ ] Alert policies: error spikes, auth failures, webhook failures
- [ ] External uptime monitor
- [ ] Schedule `/api/cleanup/webhook-events` (Cloud Scheduler; `CLEANUP_SECRET` is already wired). Nothing calls it today.
- [ ] Decide on session and email-token cleanup: `cleanupExpiredSessions` (`web/src/server/dal/sessions.ts`) and `cleanupExpiredTokens` (`web/src/server/services/token.ts`) exist, but nothing calls them

## Payments

- [ ] Stripe live mode: products/prices, customer portal, production webhook endpoint `https://<domain>/api/webhooks/stripe`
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
