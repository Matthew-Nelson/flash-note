# Bug Backlog

Open bugs and suspected bugs. This is the only bug list in the repo. Feature work lives in [ROADMAP.md](./ROADMAP.md). Two bugs are tracked as GitHub issues instead: #124 (notes list not announced to screen readers) and #125 (dev-only Dependabot alerts).

Entries here are short on purpose. **Before fixing one, reproduce it with a failing test**, then fix it or delete the entry. When something is fixed, remove the line; the commit is the record.

Paths are relative to `web/src/`. Everything below was re-verified against the code on 2026-11-07. That check read the code; it did not run failing tests.

## Note generation

| Location | Problem |
|---|---|
| `server/prompts/`, hallucination detector | Generated notes can state things the shorthand does not support. The live daily note of 2026-12-26 added progress toward goals, a prognosis, a likely diagnosis, and a treatment the shorthand did not mention (neuromuscular re-education). The detector looks for numbers and reported 0 issues. |
| `components/notes/NoteGenerationForm.tsx` | The editor explains when saved patient context takes precedence. For an unlinked note, Additional Context is still temporary and is omitted from the saved note. Decide whether to keep it, merge it into session shorthand, or remove it. |

## Accessibility

| Location | Problem |
|---|---|
| `components/TopBar.tsx:66` + six pages | The notes, notes/new, notes/[id], patients, patients/new, and patients/[id] pages each render two `<h1>`: TopBar's and the page's own (Rule 14). Page tests mock TopBar, so the "exactly one h1" assertions pass. |
| `app/dashboard/notes/page.tsx` | Previous and Next pagination links nest a button inside an anchor. |
| `components/Sidebar.tsx` | The closed mobile drawer is inert. The open drawer still lacks dialog semantics and does not move focus in on open or return it on close. |

## Error handling and observability

| Location | Problem |
|---|---|
| `server/services/llm/gemini-provider.ts:170` | `getADCToken` runs before the timeout and outside the `try`, using a raw `fetch` with no timeout. A network failure surfaces as `internal_error` rather than `ai_unavailable`. A hang waits on Node's default timeouts rather than `GEMINI_TIMEOUT_MS`. |
| `server/services/llm/{gemini,claude}-provider.ts` | Both providers call `response.json()` before checking `response.ok`. A non-JSON 429/5xx body becomes `NetworkError` (`ai_unavailable`), not `RateLimitError`, and `Retry-After` is lost. |
| `server/dal/pilot-access.ts` | `disable`, `enable` and `revoke` report no change, rather than an error, when nothing matches, and the operator CLI still exits 0. A mistyped user ID or email looks like access that was already in the requested state. |
| `components/auth/LogoutButton.tsx:24` | The clipboard clear on logout fails silently into an empty catch: no telemetry, and the user isn't warned that PHI may still be on the clipboard (Rule 4). |
| `server/services/auth.ts`, `server/services/lockout.ts` | A login against a locked account is audited as `LOGIN_FAILED`, never `LOGIN_BLOCKED_LOCKED`. With a wrong password the audit row has no lockout reason. Also, 6 org `AuditAction` members plus `AUTH_FAILED`, `CSRF_FAILED`, and `EMAIL_VERIFICATION_SENT` are never emitted (see [compliance/AUDIT_LOGGING_REQUIREMENTS.md](./compliance/AUDIT_LOGGING_REQUIREMENTS.md)). |
| `server/dal/users.ts:272`, `server/services/lockout.ts:16,47` | Lockout thresholds exist in three copies. The DAL SQL sets `locked_until`; the service's table drives the audit metadata and the returned status. They agree today, and no test would catch them drifting apart. |
| `server/services/auth.ts:93,105,120,314` | These log `source: 'dal_auth'` from a service module. The same file also uses `service_auth` and `registration`. CLAUDE.md's source-naming table has no pattern for services. |

## Testing

| Location | Problem |
|---|---|
| `test/db-harness.ts` | The database suites reset the same schema. Run them with `pnpm test:db`, which points both URLs at the disposable database and disables Vitest file parallelism. Running the suites directly in parallel can still race. |

## Low priority

| Location | Problem |
|---|---|
| `actions/notes.ts:503` | `updateNoteSectionsAction` reads the note with `findClinicalNoteById(scope, …)` outside its transaction; the DAL function takes no client. No wrong result follows: the UPDATE matches only when `updated_at` equals the client's `expectedUpdatedAt`, so a concurrent edit returns `conflict`. |
| `actions/auth.ts` | On `validation_error`, auth actions return unsanitized Zod `fieldErrors`, unlike notes, patients, and templates, which use `sanitizeFieldErrors`. No auth UI renders them, and they expose schema limits only. |
| `actions/*.ts` | For an unverified-email session, the 8 notes/patients/templates actions return `unauthenticated`, while `generateNoteAction` and the billing actions return `email_not_verified`. The dashboard layout redirect keeps the UI from hitting this. |
| `server/db/config.ts:68` | The default `ANTHROPIC_MODEL` `claude-sonnet-4-20250514` was retired on 2026-06-15, so the dev-only Claude provider fails on defaults. The replacement is `claude-sonnet-5-5`. Production rejects `LLM_PROVIDER=claude`. |
| `components/notes/HallucinationFlag.tsx:4` | A Client Component type-imports `HallucinationIssue` from a `server-only` module. It works, but it breaks the `lib/` vs `server/` layering, and no lint rule enforces the boundary. |
