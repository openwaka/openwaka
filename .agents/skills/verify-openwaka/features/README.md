# OpenWaka Verification Map

This directory is the maintained source for verifying the core user-facing behavior of OpenWaka. Read this index before driving the app, then follow the matching feature file as the recipe.

## Baseline preconditions

- Launch an isolated local stack in your Git worktree with `node .agents/skills/verify-openwaka/scripts/verify.mjs launch` (creates a disposable `waka_e2e_verify_<id>_<rand>` database, local blob store, in-process fake services, and a loopback `next dev` server).
- Run `node .agents/skills/verify-openwaka/scripts/verify.mjs doctor` and confirm `ok: true` (matching Git commit, loopback URL, `/login` and `/api/auth/get-session` healthy, migrated DB, and non-Chrome browser driver available).
- Before running any `pnpm e2e <spec>` command in the same worktree, run `node .agents/skills/verify-openwaka/scripts/verify.mjs stop` first (or use a separate Git worktree); both share `apps/web/.next-e2e` and the local Eve dev server.
- Never drive a developer's `pnpm dev:all` database, live production user account, or shared browser profile.

## Driving conventions

- Start every recipe from a clean account/team state unless its `Preconditions:` specify seeded data.
- Prefer ARIA roles, accessible names, and explicit route paths over CSS classes or pixel coordinates.
- Use headless Playwright (`chromium-headless-shell` or `WAKA_E2E_BROWSER=firefox`) against the local disposable stack, or `ego-browser` (isolated Task Space) for authenticated remote/staging flows. Never launch Google Chrome.
- Wait on observable UI text, ARIA states (`aria-pressed`, `aria-busy="false"`), URL changes, or network responses — never arbitrary fixed sleeps.
- Always run `verify.mjs stop` (and `task.finish({ keep: [] })` if using `ego-browser`) at the end of a run, whether it passed or failed. Cleanup removes scratch state, never proof artifacts.

## Proof and skip reporting

- Capture both the user action and the resulting state, not only the final screen.
- UI proof includes screenshots (with page URL/app identity visible) plus a DOM/ARIA snapshot and zero `pageerror` / console errors / local 5xx responses under `.e2e/verify-<runId>/artifacts/<feature>/`.
- API/CLI proof includes the exact command or request, status/exit code, and parsed response summary.
- Mutation proof includes a read-only second check confirming persistence (a full page reload, reopening from the list, or a read-only API/DB check).
- Record the feature ID and entry point used with every artifact.
- Report any unreachable path as `verified-unreachable` with the attempted step and unmet precondition; never claim a skipped entry point was verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior, followed by exactly four H2 sections in this order:

1. `Sub-features` — short IDs with one line per observable behavior.
2. `How to get to it (user POV)` — every user entry point.
3. `Driving it with verify-openwaka` — starts with `Preconditions:` and pairs each user action with an exact command/step and observable result.
4. `Gotchas` — traps that can waste or invalidate a run.

Keep implementation internals out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Sign-in and team onboarding](./auth-onboarding.md) covers email-code registration/sign-in, wrong-code validation, resend cooldown, naming a team, landing on setup, and invite/join links.
- [Web chat and tool approvals](./web-chat.md) covers opening `/chat`, sending messages, streaming replies, approving or denying tool cards, permanent approval, and stopping or reloading a conversation.
- [Connected apps and per-tool permissions](./integrations-policy.md) covers connecting an app account, switching team vs. private access, and configuring per-tool `Auto` / `Ask` / `Off` permissions and reset.
- [Automations (schedules and event triggers)](./automations.md) covers the unified `/reminders` list, trigger/status/search filters, creating a schedule or webhook event trigger, and pause/resume/redirect/delete actions.
- [Docs viewing, search, PDF export, and sharing](./docs-sharing.md) covers `/pages` search, opening a Doc at `/p/<id>`, exporting PDF, and toggling public link sharing with anonymous reader access checks.
