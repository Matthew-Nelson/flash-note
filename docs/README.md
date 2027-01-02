# FlashNote Documentation

Engineering rules and conventions live in [CLAUDE.md](../CLAUDE.md). The files here cover the rest.

| Document | What it's for |
|---|---|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | How the app is built and why: decisions, project structure, database tables, proxy, client IP, logging. |
| [ROADMAP.md](./ROADMAP.md) | Product direction and pilot priorities. |
| [AUDIO_PLAN.md](./AUDIO_PLAN.md) | Work plan for dictation, full-visit recording, and the Chrome extension. Deleted when the work ships. |
| [EMR_INSERT_PLAN.md](./EMR_INSERT_PLAN.md) | Work plan for inserting a note into an EMR field from the Chrome extension's right-click menu. Deleted when the work ships. |
| [GitHub Issues](https://github.com/Matthew-Nelson/flash-note/issues) | Actionable work and task status. |
| [LAUNCH_CHECKLIST.md](./LAUNCH_CHECKLIST.md) | Gates for broader release, payments, and real patient data. |
| [STRIPE.md](./STRIPE.md) | Billing reference: webhook events, subscription gating, local webhook testing, env vars. |
| [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) | Design tokens and visual rules. The source of truth is `web/design-system/`. |
| [COMPONENT_PATTERNS.md](./COMPONENT_PATTERNS.md) | Markup and accessibility patterns for common components. |
| [compliance/AUDIT_LOGGING_REQUIREMENTS.md](./compliance/AUDIT_LOGGING_REQUIREMENTS.md) | HIPAA audit events, which actions emit them, and the retention gaps. |
| [compliance/INCIDENT_RESPONSE_PLAN.md](./compliance/INCIDENT_RESPONSE_PLAN.md) | Breach and incident response, including a PHI data inventory. |
| [compliance/TESTING_STRATEGY.md](./compliance/TESTING_STRATEGY.md) | Test layers, coverage gates, CI, e2e setup, and known gaps. |
| [legal/](./legal/) | Drafts of the Terms, Privacy Policy, and BAA. They need attorney review; the live pages are placeholders. |

## Rules for these docs

1. Track task status in GitHub Issues and record live release verification in the launch checklist.
2. **Delete, don't archive.** When a plan ships or a doc goes stale, delete it. Git history is the archive; link to an old version with a commit permalink if needed.
3. **Every claim must be checkable.** Cite a file path or a command, and don't put numbers in a doc that you haven't measured.
4. **Prefer editing an existing doc to adding a new one.** A new planning doc is fine while work is in progress. Delete it when the work ships.
5. **Leave out** what is obvious from the code, temporary debugging notes, anything another doc already says, and features nobody has discussed. The repository is public, so also leave out business, financial, and personal planning.
