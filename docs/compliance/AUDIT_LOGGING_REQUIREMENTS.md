# HIPAA Audit Logging Requirements

**Created:** January 2026
**Last Updated:** 2026-12-28
**Deployment status:** Invite-only pilot with fictional cases; no real PHI (see the "Not for clinical use" notice in `README.md`).
**Purpose:** Document HIPAA audit logging requirements and FlashNote's compliance status
**Regulatory Reference:** 45 CFR § 164.312 (Technical Safeguards), 45 CFR § 164.308 (Administrative Safeguards)

---

## Overview

HIPAA's Security Rule mandates audit controls as part of the Technical Safeguards. This document outlines the specific requirements and FlashNote's current compliance status.

---

## Retention Requirements

### Requirement: 6-Year Minimum Retention

**Regulatory Basis:** 45 CFR § 164.530(j) requires all documentation related to security policies, including audit logs, to be retained for **6 years from the date of creation or the date when it was last in effect**.

**Current Status:** Not Enforced

**Cloud Logging sink:** The 6-year Cloud Logging log sink / locked-retention bucket is not configured. Nothing in the repo defines a log sink or log bucket. Retention of the `audit_logs` table itself is not enforced by any job or policy.

**Gap:** No retention enforcement mechanism exists. We need:
- Documented retention policy
- Automated archival process (optional but recommended)
- Backup strategy for audit logs
- Optional cleanup job for logs exceeding retention period

---

## Required Events to Log

| Event Type | HIPAA Basis | FlashNote Status | Implementation |
|------------|-------------|------------------|----------------|
| Login/logout | § 164.312(b) | Implemented | `LOGIN`, `LOGOUT` |
| Failed authentication | § 164.312(b) | Implemented | `LOGIN_FAILED`; `AUTH_RATE_LIMITED` when a rate limit is reached (`AUTH_FAILED` is reserved) |
| Access to PHI | § 164.312(b) | Implemented | `NOTE_GENERATED`, `PATIENT_*`, `NOTE_*` (see PHI audit pattern below) |
| Authorization failures | § 164.312(b) | Implemented | `ACCESS_DENIED` |
| User/account changes | § 164.308(a)(4) | Implemented | `REGISTER`, `SUBSCRIPTION_*`, `LEGAL_CONSENT_ACCEPTED`, `USER_PREFERENCES_UPDATED` |
| Security incidents | § 164.308(a)(6) | Partial | `WEBHOOK_PROCESSING_FAILED` is written; `CSRF_FAILED` is reserved (see "Reserved values") |
| Account lockout | § 164.312(b) | Implemented | `ACCOUNT_LOCKED` when a lock starts; `LOGIN_FAILED` with reason `account_locked` for each attempt during it |
| Email verification | § 164.308(a)(4) | Implemented | `EMAIL_VERIFICATION_SENT/RESENT/SUCCESS/FAILED` |
| Password reset | § 164.308(a)(4) | Implemented | `PASSWORD_RESET_*` |
| Session management | § 164.312(d) | Partial | `SESSION_LIMIT_EXCEEDED` is written; `SESSION_DEVICE_CHANGE` is not (see "Reserved values"). The sliding refresh of an active session writes no row |
| Webhook failures | § 164.308(a)(6) | Implemented | `WEBHOOK_PROCESSING_FAILED` |

### Full AuditAction Enum Reference

All audit actions are defined in the `AuditAction` enum in `web/src/server/types.ts`. The string values must not be changed or removed; a comment in the enum notes external audit log queries depend on them.

| Group | Actions |
|-------|---------|
| Authentication | `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `AUTH_RATE_LIMITED`, `AUTH_FAILED` |
| Account / access | `REGISTER`, `ACCESS_DENIED`, `LEGAL_CONSENT_ACCEPTED`, `USER_PREFERENCES_UPDATED` |
| Account lockout | `ACCOUNT_LOCKED`, `ACCOUNT_UNLOCKED`, `LOGIN_BLOCKED_LOCKED` |
| Email verification | `EMAIL_VERIFICATION_SENT`, `EMAIL_VERIFICATION_SUCCESS`, `EMAIL_VERIFICATION_FAILED`, `EMAIL_VERIFICATION_RESENT` |
| Password reset | `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET_SUCCESS`, `PASSWORD_RESET_FAILED`, `PASSWORD_RESET_TOKEN_INVALID` |
| Session management | `SESSION_DEVICE_CHANGE`, `SESSION_LIMIT_EXCEEDED` |
| Note generation | `NOTE_GENERATED`, `AUDIO_TRANSCRIBED` |
| Patients (PHI) | `PATIENT_CREATED`, `PATIENT_UPDATED`, `PATIENT_ARCHIVED`, `PATIENT_VIEWED` |
| Clinical notes (PHI) | `NOTE_SAVED`, `NOTE_UPDATED`, `NOTE_ARCHIVED`, `NOTE_VIEWED`, `NOTE_HISTORY_VIEWED` |
| Subscription / billing | `SUBSCRIPTION_CREATED`, `SUBSCRIPTION_CANCELLED`, `SUBSCRIPTION_RENEWED`, `PAYMENT_FAILED` |
| Organizations | `ORG_CREATED`, `ORG_SUBSCRIPTION_CHANGED`, `ORG_MEMBER_JOINED`, `ORG_MEMBER_REMOVED`, `ORG_MEMBER_LEFT`, `ORG_MEMBER_ROLE_CHANGED`, `ORG_OWNERSHIP_TRANSFERRED` |
| Invite codes | `INVITE_CODE_REDEEMED`, `INVITE_CODE_VALIDATED`, `INVITE_CODE_VALIDATION_FAILED`, `INVITE_CODE_GENERATED`, `INVITE_CODE_REVOKED` |
| Pilot operations | `PILOT_ACCESS_DISABLED`, `PILOT_ACCESS_ENABLED`, `PILOT_ACCESS_EXTENDED`, `PILOT_GENERATION_CHANGED`. `PILOT_OPERATOR_BOOTSTRAPPED` is written by the one-time SQL in [LAUNCH_CHECKLIST.md](../LAUNCH_CHECKLIST.md#fictional-data-pilot), not by the app |
| Security events | `CSRF_FAILED`, `WEBHOOK_PROCESSING_FAILED` |

### Reserved values

Nothing in the app writes these values today. They stay in the enum because its values are never removed, and they are not evidence of an implemented control.

No code refers to them:

- `ACCOUNT_UNLOCKED`
- `AUTH_FAILED`
- `CSRF_FAILED`
- `LOGIN_BLOCKED_LOCKED`: an attempt during a lock is a `LOGIN_FAILED` row with reason `account_locked`, so each refused login has exactly one row
- `ORG_CREATED`, `ORG_SUBSCRIPTION_CHANGED`, `ORG_MEMBER_REMOVED`, `ORG_MEMBER_LEFT`, `ORG_MEMBER_ROLE_CHANGED`, `ORG_OWNERSHIP_TRANSFERRED`
- `SESSION_DEVICE_CHANGE`

A function writes them, but nothing calls it:

- `INVITE_CODE_VALIDATED`: `validateInviteCodeAction` in `web/src/actions/auth.ts`

### Audit write paths

This section cites files and functions, not line numbers, so that it stays right when code moves. Paths are relative to `web/src/`.

`auditService` (`server/services/audit.ts`) exposes two methods:

- `logWithClient(client, entry)`: writes through a caller-supplied `PoolClient` and lets errors propagate, so the audit row commits or rolls back with the action it documents (Rule 9).
- `log(entry)`: fire-and-forget. A failed insert is caught and logged at `error` level (`errorType: 'audit_write_failed'`) and does not fail the caller.

**In the same transaction as the action** (`logWithClient`):

| Actions | Written by |
|---------|------------|
| `REGISTER`, `INVITE_CODE_REDEEMED`, `ORG_MEMBER_JOINED` | `server/services/auth.ts`: `register` |
| `LEGAL_CONSENT_ACCEPTED` | `server/services/auth.ts`: `register`, `confirmFictionalOnly` |
| `EMAIL_VERIFICATION_SUCCESS` | `server/services/auth.ts`: `verifyEmail` |
| `PASSWORD_RESET_SUCCESS` | `server/services/auth.ts`: `completePasswordReset` |
| `SESSION_LIMIT_EXCEEDED` | `server/dal/sessions.ts`: `enforceSessionLimit` |
| `LOGOUT`, when a sign-in or signup replaces the browser's session | `server/dal/sessions.ts`: `endReplacedSession` |
| `PATIENT_CREATED` | `server/services/patients.ts`: `createPatientRecord`; `server/services/recruiter-cases.ts`: `seedRecruiterCases` |
| `PATIENT_UPDATED`, `PATIENT_ARCHIVED` | `server/services/patients.ts`: `updatePatientRecord`, `archivePatientRecord` |
| `NOTE_SAVED` | `server/services/notes.ts`: `saveNote`; `server/services/recruiter-cases.ts`: `seedRecruiterCases` |
| `NOTE_UPDATED`, `NOTE_ARCHIVED` | `server/services/notes.ts`: `updateNoteSections`, `archiveNote`; `saveDraftAgain` writes `NOTE_UPDATED` when a repeated save adds edits to the first note |
| `INVITE_CODE_GENERATED`, `INVITE_CODE_REVOKED` | `server/dal/pilot-access.ts`: `issuePilotInvite`, `revokePilotInvites` |
| `PILOT_ACCESS_DISABLED`, `PILOT_ACCESS_ENABLED`, `PILOT_ACCESS_EXTENDED` | `server/dal/pilot-access.ts`: `setPilotAccessDisabled`, `extendPilotAccess` |
| `PILOT_GENERATION_CHANGED` | `server/dal/pilot-generation.ts`: `updatePilotGeneration` |

If the audit row for a password reset or an email verification cannot be written, the change rolls back and the emailed link still works.

`seedRecruiterCases` runs inside the registration transaction for a recruiter pilot invite and writes one `PATIENT_CREATED` and two `NOTE_SAVED` rows. Nobody performed these actions, so `user_id` is null; `metadata` holds the account in `targetUserId` and `source: 'recruiter_demo_seed'`. A query for an account's PHI writes must check both `user_id` and `targetUserId`.

**Not transactional** (`log`):

| Actions | Written by |
|---------|------------|
| `LOGIN` | `actions/auth.ts`: `loginAction` |
| `LOGOUT` | `app/api/sign-out/route.ts` |
| `LOGIN_FAILED` | `server/services/auth.ts`: `login` |
| `AUTH_RATE_LIMITED` | `actions/auth.ts`: `rateLimitRefusal`, for every rate-limited sign-in, signup, email verification, password reset and invite code action |
| `ACCOUNT_LOCKED` | `server/services/lockout.ts`: `recordFailedAttempt` |
| `EMAIL_VERIFICATION_SENT` | `server/services/auth.ts`: `register`, after the signup email |
| `EMAIL_VERIFICATION_RESENT`, `EMAIL_VERIFICATION_FAILED` | `actions/auth.ts`: `resendVerificationAction`, `verifyEmailAction` |
| `PASSWORD_RESET_REQUESTED` | `actions/auth.ts`: `requestPasswordResetAction` |
| `PASSWORD_RESET_FAILED`, `PASSWORD_RESET_TOKEN_INVALID` | `actions/auth.ts`: `resetPasswordAction` |
| `INVITE_CODE_VALIDATION_FAILED` | `actions/auth.ts`: `registerAction` (and `validateInviteCodeAction`, which nothing calls); `server/services/auth.ts`: `register` |
| `ACCESS_DENIED` | `server/lib/audit-access-denied.ts`: `auditAccessDenied`; `actions/patients.ts`: `loadNotePatient` |
| `NOTE_GENERATED` | `server/services/note-generation/generate-draft.ts`: `generateDraft`, on success and on failure |
| `AUDIO_TRANSCRIBED` | `app/api/transcriptions/route.ts`, one row for each file, on success and on failure |
| `PATIENT_VIEWED` | `app/dashboard/patients/[id]/page.tsx`; `app/dashboard/notes/new/page.tsx`; `actions/patients.ts`: `searchNotePatients`, `loadNotePatient`; `actions/notes.ts`: `loadRecentWork` |
| `NOTE_VIEWED` | `app/dashboard/notes/[id]/page.tsx`; `actions/notes.ts`: `loadRecentWork` |
| `NOTE_HISTORY_VIEWED` | `app/dashboard/notes/[id]/page.tsx` |
| `USER_PREFERENCES_UPDATED` | `actions/templates.ts`: `updateSectionStyleAction` |
| `SUBSCRIPTION_*`, `PAYMENT_FAILED`, `WEBHOOK_PROCESSING_FAILED` | `server/services/billing.ts`: the Stripe webhook handlers |

### Event details

- **Failed logins.** Each login that fails after its password is checked has a single `LOGIN_FAILED` row, whether it was refused or stopped on a server error. `metadata.reason` is `session_error` when the password was right but an error occurred while creating the session, `lockout_check_failed` when the lock could not be checked, and `account_locked` for any attempt during a lock, whether or not the password was right. The attempt that starts a lock has no reason, and an `ACCOUNT_LOCKED` row goes with it.
- **Replaced sessions.** A sign-in or signup from a browser that still has an open session ends that session and writes a `LOGOUT` row with `metadata.reason` `replaced_by_new_session`. Its `user_id` is the owner of the ended session, who may not be the account that signed in. An expired or unknown session writes no row. A `LOGOUT` row without a reason is a sign-out the user asked for.
- **Rate-limited requests.** A request refused by an auth rate limit is never checked, so it writes no `LOGIN_FAILED` or similar row. `AUTH_RATE_LIMITED` is written instead, once per window for each limiter and IP network (one IPv4 address or one IPv6 /64). `metadata.limiter` names the limiter in `server/lib/rate-limit.ts`; sign-in has two, `login` and `login_ip`. The window is the limiter's own, and windows start at fixed clock times, so attempts that span two of them can write two rows.
  - The row has the IP address and no email, user ID or user agent. It covers every later refusal in the window, so it does not say how many there were or which accounts were tried. Earlier `LOGIN_FAILED` rows hold the user ID when the account exists.
  - A refusal because Redis could not be reached is not recorded here, since no limit was reached; it is logged at `error` level. If only the once-per-window check fails, the request is still refused and the row is skipped. That check comes before the insert, so if the insert fails, the window has no row; the failed write is logged at `error` level.
- **Verification emails.** `EMAIL_VERIFICATION_SENT` (signup) and `EMAIL_VERIFICATION_RESENT` (resend) are `SUCCESS` or `FAILURE` and never hold the address.
- **Refused invite codes.** A signup refused because of its code has one `INVITE_CODE_VALIDATION_FAILED` row with a reason and the invite's ID when the code exists, never the submitted code. A signup that sends no code, or that is refused because the clinic has no free seat, has no such row. The signup rate limit is checked first, so it also bounds these rows.
- **Renewals.** `SUBSCRIPTION_RENEWED` is written once for each paid renewal invoice, with only the subscription and invoice IDs in `metadata`. The first payment of a subscription is not a renewal. [STRIPE.md](../STRIPE.md#renewal-records) lists the paid renewals that get no row.
- **Records that are not available.** Opening a patient page, a note page, or a new note for a patient, for a record that does not exist, is archived, or is not available to the user, writes `ACCESS_DENIED` with the requested ID. A malformed ID writes nothing.
- **Limits on rows a user can cause.** `auditAccessDenied` writes at most 100 rows a minute for each user for unavailable records, and another 100 for refused actions. Past that the user is still refused, without another row. Pages whose views are recorded load at most 100 records a minute for each user and fail past it, so no view goes unrecorded. If Redis cannot be reached, these rows are written and these pages load. Note generation is limited separately, to 30 attempts a minute for each user.

---

## Required Data Elements Per Event

| Data Element | HIPAA Guidance | FlashNote Status | Column |
|--------------|----------------|------------------|--------|
| User ID | Required | Implemented | `user_id` |
| Timestamp | Required | Implemented | `created_at` |
| Action performed | Required | Implemented | `action` |
| Success/failure | Required | Implemented | `status` |
| Source (IP/location) | Recommended | Implemented | `ip_address` |
| Additional context | Recommended | Implemented | `metadata` (JSONB) |

---

## Audit Log Review Capability

### Requirement: Ability to Review Audit Logs

**Regulatory Basis:** § 164.308(a)(1)(ii)(D) requires "procedures to regularly review records of information system activity, such as audit logs, access reports, and security incident tracking reports."

**Current Status:** Not Implemented

**Gap:** No audit-log viewing or export capability exists in the application. The only code touching `audit_logs` is the insert-only DAL (`web/src/server/dal/audit-logs.ts`), and there is no admin route or page. The only way to view logs is direct database access.

**Required Implementation:**
- A paginated, filterable (date range, user, action, status) audit-log view restricted to authorized administrators
- Alerting for suspicious patterns (optional)

---

## Audit Log Export Capability

### Requirement: Ability to Export Logs

**Regulatory Basis:** While not explicitly mandated, export capability is necessary to:
- Provide logs to auditors during compliance reviews
- Respond to breach investigations (internal or HHS OCR)
- Fulfill legal discovery requests
- Support incident response procedures

**Current Status:** Not Implemented

**Gap:** No export functionality exists.

**Required Implementation:**
- Export to CSV/JSON format, restricted to authorized administrators
- Support for date range filtering
- Support for filtering by user, action, status

---

## Log Integrity and Immutability

### Requirement: Protection from Unauthorized Modification

**Regulatory Basis:** § 164.312(c)(1) requires mechanisms to protect electronic PHI from improper alteration or destruction. While audit logs don't contain PHI, their integrity is essential for compliance evidence.

**Current Status:** Complete

**What's Implemented:**
- Application code only writes (never updates/deletes)
- Separate `audit_logs` table with no application-level modification
- Database triggers prevent UPDATE, DELETE, and TRUNCATE (defined in `web/src/server/db/migrations/001_initial_schema.sql`; no later migration changes them)
  - `audit_logs_no_update` — raises exception on UPDATE
  - `audit_logs_no_delete` — raises exception on DELETE
  - `audit_logs_no_truncate` — raises exception on TRUNCATE (statement-level trigger)
- No test was found that exercises the `audit_logs` triggers (`web/src/test/integration/phi-migration.test.ts` tests the `note_versions` triggers only). The previously documented `pnpm db:verify:audit` script does not exist (no matching script in `web/package.json`)

**Remaining considerations:**
- No checksums or tamper-detection mechanisms (superusers can disable triggers — acceptable risk for current scale)
- Future: consider Cloud SQL audit logging for additional tamper evidence

---

## Regular Review Process

### Requirement: Periodic Audit Log Review

**Regulatory Basis:** § 164.308(a)(1)(ii)(D) requires "regular review" of audit logs. HHS does not define specific frequency, but industry standard is weekly to monthly.

**Current Status:** Partial

**What's Documented:**
- Nothing. No review procedure is documented in the repository.

**Gap:**
- Without viewing tools, regular review is impractical
- No alerting for anomalies
- No documented review procedure

---

## Compliance Gap Summary

### Implemented

| Requirement | Status | Evidence |
|-------------|--------|----------|
| **Event logging** | Partial | Actions in the `AuditAction` enum, except those under "Reserved values" |
| **Data elements** | ✅ Complete | user_id, action, status, ip_address, user_agent, metadata, created_at |
| **Audit service tests** | ✅ Complete | `web/src/server/services/audit.test.ts` |
| **Application-level immutability** | ✅ Complete | Code only performs INSERT operations |

### Not Implemented (Critical)

| Requirement | Priority | What's Needed |
|-------------|----------|---------------|
| **Log viewing capability** | Critical | Does not exist; needs an admin-restricted view with pagination and filters |
| **Log export capability** | Critical | Does not exist; needs an admin-restricted CSV/JSON export |

### Partial / Needs Enhancement (High Priority)

| Requirement | Priority | Current State | What's Needed |
|-------------|----------|---------------|---------------|
| **Retention enforcement** | High | No policy enforced; no Cloud Logging sink configured | Documented 6-year policy + sink/archival job |
| **Log integrity protection** | ✅ Complete | Database triggers in `001_initial_schema.sql` prevent UPDATE/DELETE/TRUNCATE | — |
| **Regular review process** | High | Not documented | Review procedure + tooling to make reviews practical |

---

## Implementation Status

Core audit logging is implemented (`web/src/server/services/audit.ts`, tests in `web/src/server/services/audit.test.ts`). Immutability protections are in place (database triggers in `001_initial_schema.sql`). The [launch checklist](../LAUNCH_CHECKLIST.md#operations) records the retention gate. Use [GitHub Issues](https://github.com/Matthew-Nelson/flash-note/issues) to track work on retention, log viewing, or export.

---

## Regulatory References

- **45 CFR § 164.312(b)** - Audit Controls: "Implement hardware, software, and/or procedural mechanisms that record and examine activity in information systems that contain or use electronic protected health information."

- **45 CFR § 164.308(a)(1)(ii)(D)** - Information System Activity Review: "Implement procedures to regularly review records of information system activity, such as audit logs, access reports, and security incident tracking reports."

- **45 CFR § 164.530(j)** - Retention Period: "A covered entity must retain the documentation required by paragraph (j)(1) of this section for 6 years from the date of its creation or the date when it last was in effect, whichever is later."

- **45 CFR § 164.312(c)(1)** - Integrity Controls: "Implement policies and procedures to protect electronic protected health information from improper alteration or destruction."

---

## Version History

| Version | Date | Changes |
|---------|------|---------|
| 1.0 | 2026-01-28 | Initial document |
| 1.1 | 2026-02-01 | Audit update: Added full AuditAction enum (29 types), reorganized gap summary, corrected test coverage status |
| 1.2 | 2026-02-01 | Updated OPERATIONS.md references to MONITORING_SETUP.md (moved to planning folder) |
| 1.3 | 2026-02-22 | Log integrity protection complete — database triggers implemented via migration 012 |
| 1.4 | 2026-11-07 | Updated to current code: enum catalog now matches `AuditAction` (49 values) with a defined-but-not-emitted list; PHI audit write pattern (Rule 9); Cloud Logging sink noted as not configured; removed Express endpoint wording, deleted-doc references, test counts and the nonexistent `db:verify:audit` script; triggers now live in `001_initial_schema.sql` |
| 1.5 | 2026-12-27 | Citations name functions instead of line numbers; every write path listed; unused values marked reserved; added `EMAIL_VERIFICATION_SENT`, refused invite codes at signup, `ACCESS_DENIED` on the patient and note pages, and the lock reason on wrong passwords |
| 1.6 | 2026-12-27 | Added `AUTH_RATE_LIMITED` |
| 1.7 | 2026-12-28 | `SUBSCRIPTION_RENEWED` is written once for every paid renewal invoice |

---

**End of Document**
