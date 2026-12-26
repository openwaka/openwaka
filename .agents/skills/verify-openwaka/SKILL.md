---
name: verify-openwaka
description: "Launch, health-check, drive, capture proof for, and clean up OpenWaka (Next.js web console, Eve agent, and connected apps/automations/docs). Use when verifying OpenWaka user journeys, validating a UI or backend PR, reproducing a bug before/after a fix, or running Feature Map checks against a disposable local stack or staging/production."
---

# Verify OpenWaka

Scripted, repeatable verification harness for OpenWaka. Drive the real app from the user's perspective, capture durable proof artifacts, and tear down all scratch state without touching developer databases or live accounts.

Read [features/README.md](features/README.md) for baseline conventions and the full Feature Map before driving any journey.

## Environment Guardrails

- **Browser priority:**
  - **Local disposable stack (default):** Use **headless Playwright** via Playwright's cached `chromium-headless-shell` (`pnpm exec playwright-core install chromium-headless-shell`) or Firefox (`WAKA_E2E_BROWSER=firefox`). Do **not** launch Google Chrome or pass `--headed`.
  - **Authenticated staging / production / real-account verification:** Use **`ego-browser` (Ego Lite)** inside a fresh isolated Task Space (`createTaskSpace("verify-openwaka-<runId>")`). Run `ego-browser skill` first for the installed CLI syntax.
- **Isolation:** One local verification stack per Git worktree (each worktree shares `apps/web/.next-e2e` and the project's Eve dev server). Run concurrent verifications in separate worktrees; each gets its own free loopback port and `waka_e2e_verify_<id>_<rand>` database (a random suffix is always appended even when `--run-id` is passed). **Always run `verify.mjs stop` before running `pnpm e2e` in the same worktree** (or run `pnpm e2e` in a separate worktree). Never point verification scripts at a non-loopback database or production secrets.
- **Safety:** Never bypass CAPTCHAs or anti-bot gates (hand off to a human if encountered). Never print, commit, or hardcode real credentials.

---

## 1. Launch

### Prerequisites

- Node 26, `pnpm` (`pnpm install --frozen-lockfile` in the current worktree).
- Local PostgreSQL reachable at `DATABASE_URL` from root `.env` or the default `postgresql://waka:waka@localhost:5432/waka`.
- Headless browser driver installed (`chromium-headless-shell` or `firefox` in Playwright's cache, or `ego-browser` for remote targets).

### Start an isolated local verification stack

```bash
node .agents/skills/verify-openwaka/scripts/verify.mjs launch
```

Optional flags: `--run-id <id>`, `--billing`, `--stripe`, `--one-time-top-ups`.

What `launch` does:
1. Refuses to start if another verification stack is already active in the same worktree (`.e2e/verify-active.json`).
2. Creates and migrates a disposable UTC PostgreSQL database `waka_e2e_verify_<runId>` via `scripts/local-db.mjs`.
3. Builds the Docs runtime (`apps/web/scripts/build-docs-runtime.mjs`) and starts `next dev` (`@waka/web`, which also mounts the Eve agent at `/eve/v1/*`) on a free loopback port with `WAKA_NEXT_DIST_DIR=.next-e2e` and local blob storage at `.e2e/verify-<runId>/blobs`.
4. Starts in-process loopback fakes for Resend email, OOMOL connectors (`e2e_shop`), custom MCP, GitHub archives, OTLP, Dub, and PostHog (all external env vars are blanked; non-loopback URLs are rejected).
5. Waits until `next dev` prints ready **and** both `GET /login` and `GET /api/auth/get-session` answer `200`, then writes `.e2e/verify-<runId>/state.json` and prints it as JSON.

### Pre-built end-to-end specs (alternative for full-journey regression)

When a feature already has a scripted Playwright spec under `scripts/e2e/specs/` (including fake AI Gateway / Eve chat turns), **stop any running `verify.mjs` stack in this worktree first** (`verify.mjs stop`), or use a separate worktree — both share `apps/web/.next-e2e` and the local Eve dev server, so running `pnpm e2e` while `verify.mjs` is up will fail with `Another next dev server is already running`. Then run:

```bash
node .agents/skills/verify-openwaka/scripts/verify.mjs stop   # if a local verify stack is running here
pnpm e2e <spec-name> --report
# Or with Firefox:
WAKA_E2E_BROWSER=firefox pnpm e2e <spec-name> --report
```

`pnpm e2e` manages its own disposable `waka_e2e_<run>` database, stack startup, screenshots/videos under `.e2e/<run>/`, and automatic teardown.

---

## 2. Doctor

Run the read-only health check before driving any feature and immediately after any unexpected failure:

```bash
# Check the active local verification stack
node .agents/skills/verify-openwaka/scripts/verify.mjs doctor

# Or check a specific state file
node .agents/skills/verify-openwaka/scripts/verify.mjs doctor --state .e2e/verify-<runId>/state.json

# Or check a staging/production URL (read-only)
node .agents/skills/verify-openwaka/scripts/verify.mjs doctor --url https://openwaka.com
```

`doctor` exits `0` only when all of the following pass:
- Daemon PID is alive (`process.ok`).
- Running commit matches `git rev-parse --short HEAD` (`commit.ok`).
- Web URL is loopback and control server `/health` matches `runId` (`loopback.ok`, `control.ok`).
- `GET /login` returns `200` and `GET /api/auth/get-session` returns `200` (`login.ok`, `authSession.ok`).
- Disposable database `waka_e2e_verify_<runId>` exists (`database.ok`).
- At least one non-Chrome browser driver (`chromium-headless-shell`, `firefox`, or `ego-browser`) is available (`browsers.ok`).

---

## 3. Drive

Follow the recipes in [features/](features/README.md). Key stable routes and ARIA handles across the OpenWaka web console:

| Area | Route | Primary ARIA handles |
| --- | --- | --- |
| Sign-in | `/login` | Label `"Work email"`, button `"Continue with email"`, label `"Code from your email"`, button `"Change"`, button `"Continue"` |
| Onboarding | `/onboarding/org` → `/setup` | Label `"Team name"`, button `"Create and continue"`, heading `"Get Waka working for your team"` |
| Web chat | `/chat` | Heading `"Chat"`, textbox `"Message Waka"`, button `"Send"`, assistant turns `.is-assistant`, approval buttons `"Approve"` / `"Deny"` / `"Always approve this tool"` |
| Integrations | `/connector`, `/connector/<provider>/<id>?tab=tools` | Button `"Add account"`, radio `"Only me"` / `"Whole team"`, tab `"Tools"`, searchbox, group `"<Tool name>"` with pressed buttons `"Auto"` / `"Ask"` / `"Off"`, button `"Reset to defaults"` |
| Automations | `/reminders` | List `"Automations"`, combobox `"Filter by trigger"`, searchbox `"Search automations"`, button `"New automation"`, dialog tabs `"On a schedule"` / `"When something happens"`, button `"Create automation"` |
| Docs | `/pages`, `/p/<id>` | Searchbox `"Search docs"`, iframe `iframe[title="<Doc title>"]`, button `"Share"`, radio `"Team members"` / `"Public link"`, button `"Download"` → menuitem `"Export as PDF"` |
| Members / Invites | `/members`, `/invite/<id>`, `/join/<token>` | Button `"Invite people"`, label `"Emails"`, button `"Send invitation"`, button `"Join team"` / `"Decline"` |

### Reading email sign-in OTP codes on the local stack

Do **not** bypass `/login` when verifying sign-in or onboarding. Trigger the real email code flow in the browser, then fetch the 6-digit OTP from the local fake inbox:

```bash
node .agents/skills/verify-openwaka/scripts/verify.mjs mail --to <email> --wait 15000
```

### Driving authenticated remote instances with Ego Lite (`ego-browser`)

When verifying staging or production with a real test account:
1. Run `ego-browser skill` to load the current CLI guide.
2. Create a dedicated Task Space (`createTaskSpace("verify-openwaka-<runId>")`).
3. Navigate, take accessibility snapshots (`page.snapshot()`) and screenshots (`page.screenshot({ path })`), and assert observable states.
4. Always close the Task Space during cleanup (`await task.finish({ keep: [] })`).

---

## 4. Evidence

Store proof artifacts under `.e2e/verify-<runId>/artifacts/<feature-id>/` (or `.e2e/<run>/` when running `pnpm e2e --report`).

Minimum proof per verified feature:
- **Action + resulting state:** Capture before/during/after screenshots (full page or targeted container) with app identity visible, not just an end screen.
- **Structured DOM/ARIA proof:** Save a JSON or text accessibility/DOM snapshot alongside screenshots (e.g., `aria-snapshot.json` or `summary.json` recording the feature ID, entry point, URL, HTTP statuses, and console/page errors — must be `[]`).
- **Persistence / side-effect check:** For mutations (creating a team, saving tool permissions, creating/pausing an automation, toggling public Doc sharing), verify persistence via a full page reload or a second view/API read (and record the observed DB/API state).
- **Real path only:** Never mutate internal React state or call private test hooks to simulate user actions. Mock only across boundaries already isolated in `scripts/e2e/stack.mjs` (Resend, OOMOL, Stripe, AI Gateway).

---

## 5. Cleanup

Tear down only the run you launched:

```bash
node .agents/skills/verify-openwaka/scripts/verify.mjs stop
# Or with an explicit state file:
node .agents/skills/verify-openwaka/scripts/verify.mjs stop --state .e2e/verify-<runId>/state.json
```

`stop` verifies and prints JSON confirming:
- `pidAlive: false` and `webStillUp: false` (only the daemon and its `next dev` process group are stopped; never runs blanket `pkill`).
- `databaseStillExists: false` (`waka_e2e_verify_<runId>` dropped).
- Scratch `.e2e/verify-<runId>/blobs/` removed and `.e2e/verify-active.json` cleared.
- `artifactsPreserved: true` with `artifactCount` and `artifactFiles` listing every saved proof file.

If an `ego-browser` Task Space was opened for the run, finish it with `await task.finish({ keep: [] })` and confirm via `listTaskSpaces()` that it is gone.

If a run crashed with `kill -9` and left a `waka_e2e_verify_*` database behind, drop only that specific database (`DROP DATABASE IF EXISTS "waka_e2e_verify_<id>" WITH (FORCE)`) and remove `.e2e/verify-active.json`.

---

## 6. Helpers

| Helper | Path | Usage |
| --- | --- | --- |
| Lifecycle & health CLI | `.agents/skills/verify-openwaka/scripts/verify.mjs` | `node .agents/skills/verify-openwaka/scripts/verify.mjs <launch\|doctor\|mail\|stop> [flags]` |
| E2E spec runner | `scripts/e2e/run.mjs` | `pnpm e2e [spec…] [--grep <text>] [--report] [--video]` |
| Standalone HTML report | `scripts/e2e/report.mjs` | `node scripts/e2e/report.mjs .e2e/<run> [--story <file.md>]` |
