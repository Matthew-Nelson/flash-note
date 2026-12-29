# FlashNote agent instructions

Read [CLAUDE.md](./CLAUDE.md) through Work and Documentation for every task. Follow any locally generated guidance in `web/AGENTS.md` when working on application code.

## Task index

Read all applicable [task details](./CLAUDE.md#task-details) before making changes.

- UI mutations and [Server Actions](./CLAUDE.md#server-actions)
- API endpoints and webhooks under [Route Handlers](./CLAUDE.md#route-handlers)
- [ID schemas](./CLAUDE.md#id-schemas) and [error codes](./CLAUDE.md#error-codes)

## Work tracking

- Use [GitHub Issues](https://github.com/Matthew-Nelson/flash-note/issues) for actionable work and task status. Read the assigned issue and its comments with `gh issue view <number> --comments`. When selecting work, check the [roadmap](./docs/ROADMAP.md) and the open [pilot milestone](https://github.com/Matthew-Nelson/flash-note/milestone/1). If GitHub is unavailable, use the issue brief supplied with the task and report what you could not verify.
- Before creating an issue, search existing issues and PRs for overlap. Include observed and expected behavior, code references or fictional reproduction steps, and how to verify completion. State when a report still needs verification or an owner decision. Keep patient data, secrets, and sensitive security reports out of public issues.
- Verify bugs with a failing regression test before fixing them. Link a PR that fully resolves an issue with `Closes #N`. Record test results in the PR and update repo docs when their guidance changes.
- Keep product direction in [ROADMAP.md](./docs/ROADMAP.md) and operator procedures and live verification in [LAUNCH_CHECKLIST.md](./docs/LAUNCH_CHECKLIST.md). A merged fix can close its issue before the operator verifies the corresponding gate on the deployed pilot.
