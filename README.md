# FlashNote

AI-powered SOAP note generation for Physical Therapists. Built as a portfolio project with a Next.js app designed to run on Google Cloud Run.

> **Not for clinical use.** This is a personal engineering project. It has not been
> assessed for HIPAA compliance by a third party, or cleared for use with
> real protected health information. All data in this repository — seeds, fixtures,
> and tests — is synthetic. Do not use it to document real patient care.

## What It Is

FlashNote helps physical therapists turn shorthand into structured SOAP drafts for review. The next milestone is an invite-only evaluation with physical therapists and time-limited recruiter demos, using fictional cases. See the [roadmap](./docs/ROADMAP.md#private-evaluation).

Single Next.js 16 application with an integrated server-side backend — no separate API server. A small Chrome extension (`extension/`) shows the same app in a side panel.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 16 (App Router, Server Components, Server Actions) |
| Language | TypeScript (strict mode) |
| Database | PostgreSQL (Neon for the pilot) |
| Auth | Cookie-based sessions (opaque tokens, bcryptjs) |
| Validation | Zod |
| Rate Limiting | Upstash Redis (`@upstash/ratelimit`) |
| LLM | Google Gemini via Vertex AI (model update planned before the evaluation) |
| Payments | Stripe |
| Styling | Tailwind CSS |
| Logging | Pino (structured, GCP Cloud Logging format) |
| Deployment | Google Cloud Run (invite-only pilot with fictional cases) |

## Getting Started

### Prerequisites

- Node.js 26 (`.nvmrc`)
- PostgreSQL 15+
- pnpm

### Setup

```bash
git clone git@github.com:Matthew-Nelson/flash-note.git
cd flash-note/web
pnpm install
cp .env.example .env.local   # Edit with your values
pnpm db:migrate
pnpm dev
```

### Commands

From the repository root, `pnpm check` runs web lint, type checking, and unit tests with coverage, then type-checks and tests the pilot edge Worker. Run `pnpm check:edge` for the Worker alone.

```bash
cd web
pnpm dev          # Start dev server
pnpm build        # Production build
pnpm test         # Run unit tests
pnpm typecheck    # Check TypeScript without running tests
pnpm check        # Lint, type check, and test with coverage
pnpm test:e2e     # Playwright e2e (uses its own flashnote_e2e database)
pnpm db:migrate   # Run database migrations
pnpm db:reset     # Erase local flashnote_dev and refill it with fictional records
```

### Local database and browser tests

Use Node from `.nvmrc` and start PostgreSQL locally (Postgres.app on macOS). Run these commands from `web/`.

```bash
pg_isready -h localhost -p 5432
createdb -h localhost flashnote_test  # Once, for a disposable test database
DATABASE_URL_TEST=postgres://localhost:5432/flashnote_test pnpm test:db
pnpm exec playwright install chromium webkit  # Once per Playwright browser version
pnpm test:e2e --workers=2
```

`test:db` resets the schema between suites and applies the deployment migrations. It requires a loopback PostgreSQL URL to a dedicated database ending in `_test`. Playwright resets a separate database ending in `_e2e` and starts its own server with mock AI. Use fictional records in both suites.

If Google Chrome is already installed, run `E2E_USE_CHROME=1 pnpm test:e2e --workers=2`. Use `E2E_DATABASE_URL` and `E2E_PORT` to select a different local database or server port. Failure traces and screenshots are under `web/test-results/` or accessible from the Playwright report.

## Project Structure

```
web/src/
  app/              # Next.js App Router (pages, layouts, API routes)
  components/       # React components (ui/, auth/, notes/, patients/)
  hooks/            # Client hooks
  lib/              # Shared utilities, Zod schemas, types (client + server safe)
  server/           # Server-only code (DAL, services, DB, prompts)
  actions/          # Server Actions (auth, billing, notes, patients, templates)
  test/             # Test setup, helpers, factories, integration tests
web/tests/e2e/      # Playwright suite
```

## Documentation

- [Roadmap](./docs/ROADMAP.md) for project direction and pilot priorities
- [GitHub Issues](https://github.com/Matthew-Nelson/flash-note/issues) for actionable work
- [docs/README.md](./docs/README.md): index of the remaining docs

## Engineering Guide

- [CLAUDE.md](./CLAUDE.md): engineering rules, HIPAA and security requirements, and code conventions
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md): decisions and their reasons, project structure, and database tables

## License

MIT — see [LICENSE](./LICENSE).

The MIT license permits reuse, but note the disclaimer at the top of this file:
the software is provided as-is, with no warranty, and it is not fit for clinical
use as written.
