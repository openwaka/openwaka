# Testing

Check every change at the cheapest level that can catch its failures. Fakes answer most questions deterministically and for free; real services and real models answer only what a fake cannot. See [GitHub workflow](#github-workflow) for CI coverage and manual e2e runs.

## Quick reference

| Command | What it does |
| --- | --- |
| `pnpm lint` | ESLint in `apps/web`, `tsc --noEmit` in `packages/db` and `packages/connector-client` |
| `pnpm typecheck` | `tsc --noEmit` in every package |
| `pnpm knip` | Finds unused files, package exports and dependencies across the workspaces and root scripts |
| `pnpm docs:dependencies --check` | Checks both generated Markdown pages against the saved audit snapshot and current dependency files, offline |
| `pnpm docs:security` | Queries the npm registry for production and all dependencies, then regenerates the snapshot and both pages |
| `pnpm test` | Every package's tests on a disposable database, then the `node --test` suites for `scripts/` |
| `pnpm e2e [spec…]` | A disposable local stack, a browser and fake external services ([End-to-end tests](#end-to-end-tests)) |
| `pnpm build` | Production build of `apps/web` |
| `node scripts/e2e/whatsapp-eve.mjs` | WhatsApp webhook to the Eve agent with a real model ([WhatsApp and Eve check](#whatsapp-and-eve-check)) |

Use Node 26, pnpm and a local Postgres. The Teams file tests also use the OpenSSL CLI to generate a temporary test certificate. Point `DATABASE_URL` in the root `.env` at it, for example `postgresql://waka:waka@localhost:5432/waka`; the scripts use only its user, password and port. `pnpm dev:all` creates `.env` from `.env.example` ([self-hosting](deploy/self-host-on-vercel.md#run-locally)).

For changes to the public site, run `pnpm e2e web-landing web-product-pages web-playbooks web-analytics-seo`. Check the meeting crop, localized navigation and video dialog at mobile and desktop widths. Exercise the Team picker with a pointer and the keyboard, compare the credit label, price and billing destination, and verify the integration filters and prefilled chat link. Run `pnpm e2e web-stripe-pix --grep "the pricing selection"` to verify preselection and fallback in the fake local billing catalog.

## Dependency catalog

The local install hook and `pnpm docs:dependencies` regenerate the [catalog](dependencies.md) and [architecture summary](architecture.md#dependency-security) offline. Use the command after changing sandbox installs, workflows or [package descriptions](../scripts/dependency-roles.json). A new lockfile invalidates the saved results. CI checks both pages on builds that install dependencies.

Run `pnpm docs:security` to refresh [the snapshot](dependency-audit.json) and commit it with both Markdown files. The [scanner](../scripts/dependency-audit.mjs) sends package names and versions to the npm registry through `pnpm audit --json --audit-level info`, with and without `--prod`. It reports matching advisories at every severity. The existing production CI check still fails on High or Critical findings.

The [read-only workflow](../.github/workflows/dependency-audit.yml) runs daily at 03:17 UTC, on dependency changes in PRs and on main, and on manual dispatch. Each successful scan puts the summary and findings in the Actions run and saves a `dependency-report` artifact for 14 days. A failed scan reports **Unavailable** and fails the reporting job. It never pushes commits or opens PRs.

Repository pages show the last committed snapshot. Treat results older than 24 hours as stale and check the [latest main run](https://github.com/setall-ai/setall/actions/workflows/dependency-audit.yml?query=branch%3Amain) for current results. Offline checks warn about expiry and keep the original timestamp.

## Unit and integration tests

Early access uses real-Postgres regression suites in `lib/auth/early-access.test.ts`, `lib/api/early-access.test.ts`, `lib/api/platform-early-access.test.ts`, `lib/api/platform-early-access-requests.test.ts` and `lib/auth/account-flow.test.ts`. They cover default-off admission, atomic grants, expiry without cleanup, retention, deletion, public response privacy, retry-safe platform decisions, failed resend, applications from a connected service, nonlocking previews and activation without premature credits. Welcome checks also cover masked-email OTP, wrong accounts, explicit choice for existing members, failure then retry, and simultaneous claims. `agent/lib/web-introduction.test.ts` checks localized fixed greetings, actual grants, bounded plain task text and the optional community link. `pnpm e2e early-access` exercises application → platform approval → captured email → same-card code → credited team → first chat message, including a declined application approved later, blocked sign-in, forwarded links, keyboard skip and repeat visits at desktop and phone widths, and the question about customers: several countries by keyboard, a language switch, the global market and skipping it. Its isolated stack enables the gate and a dummy platform token; other specs leave the switches unset. Mail and analytics go only to local fakes.

Tests import connector fakes from `@waka/connector-client/testing` and in-memory stores and database fixtures from `@waka/db/testing`.

`pnpm test` runs `pnpm -r --if-present test` through [`scripts/test-db.mjs`](../scripts/test-db.mjs), then `pnpm run test:scripts` checks migration SQL and runs the Python and Node script suites. Most tests under `apps/web`, `packages/db` and `packages/connector-client` use `node:test` with `tsx`; SQL behavior (locks, constraints, scheduling) is tested on a real Postgres.

`test-db.mjs` wraps one command:

1. Loads the root `.env`. Its `DATABASE_URL` supplies the user, password and port; with no `.env` the fallback is `postgresql://waka:waka@localhost:5432/waka`. A host that is not loopback is refused.
2. Creates `waka_test_<time>_<random>` on that server, in UTC, and runs `pnpm db:migrate` on it.
3. Runs the command with `DATABASE_URL` and `DATABASE_URL_UNPOOLED` both set to that database.
4. Drops the database (`DROP DATABASE … WITH (FORCE)`) when the command succeeds, fails or is interrupted. After a `kill -9`, drop a leftover `waka_test_*` database by hand.

Database creation is shared with `pnpm e2e` in [`scripts/local-db.mjs`](../scripts/local-db.mjs). The random name lets several worktrees test at once.

Guard: [`packages/db/src/client.ts`](../packages/db/src/client.ts) throws when a test process loads with a `DATABASE_URL` that is not a loopback `waka_test_*` database, so a test never touches the development database that `pnpm dev:all` uses. Tests that set no `DATABASE_URL` are unaffected.

Run one package or one file:

```bash
pnpm --filter @waka/db test
pnpm --filter @waka/web with-test-db tsx --test lib/credits.test.ts
pnpm --filter @waka/db with-test-db tsx --test src/docs.test.ts
```

`pnpm test` finds test files by the patterns in the `test` script of each `package.json`, so a new `*.test.ts` file runs without being listed. Files of one package share a database and run at the same time: create your own users and teams, and count only your own rows.

### Real-service tests

Tests that call a real service skip themselves unless a flag is set, so `pnpm test` runs none of them. Credentials come from the shell or the root `.env` (`test-db.mjs` and `with-root-env.mjs` load it; variables already in the shell win). Use development accounts only, never production values.

| Test file | Flag | Also needs | Checks |
| --- | --- | --- | --- |
| [`skills-api.test.ts`](../apps/web/lib/api/skills-api.test.ts) | `WAKA_REAL_GITHUB_SKILL=1` | Public GitHub access | Previews a repository directory, imports its pinned commit into temporary team storage, and reads the installed skill |
| [`account-flow.test.ts`](../apps/web/lib/auth/account-flow.test.ts) | `WAKA_REAL_DUB=1` | [Dub staging](deploy/dub.md) key `DUB_API_KEY` and fresh `DUB_TEST_CLICK_ID` | Registers by email code with a fresh click, fetches the deferred staging customer by user ID, then creates a team to count the lead. Creates one staging customer and lead. |
| [`stripe.real.test.ts`](../apps/web/lib/billing/stripe.real.test.ts) | `WAKA_REAL_STRIPE=1` | Test-mode `STRIPE_SECRET_KEY` (a live key throws); test-mode USD and BRL plan and pack prices with the `waka_plan_*` / `waka_topup_*` lookup keys | Subscription and top-up credits are granted once, Checkout sessions and the Pix invoice are created, an unpaid top-up returns a hosted invoice |
| [`catalog-connection.real.test.ts`](../apps/web/lib/api/catalog-connection.real.test.ts) | `WAKA_REAL_CONNECTOR=1` | `OOMOL_PERSONAL_API_KEY`, `OOMOL_PROJECT_API_KEY`, `OOMOL_PROJECT_ID` | Starts a GitHub OAuth connection through the web API, confirms it, then disconnects it (see below) |
| [`plaid.real.test.ts`](../apps/web/lib/plaid/plaid.real.test.ts) | `WAKA_REAL_PLAID=1` | Plaid sandbox keys: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV=sandbox` (production throws) | Connects a test bank, reads accounts, balances and every page of transactions, expires the sign-in, disconnects and checks that Plaid removed it. A sandbox public token stands in for the page the member finishes at Plaid |
| [`real.test.ts`](../packages/connector-client/src/real.test.ts) | `WAKA_REAL_CONNECTOR=1`, `WAKA_REAL_CONNECTOR_LOCALE=1` or `WAKA_REAL_OAUTH_CONFIG=1` (one per group) | `OOMOL_PERSONAL_API_KEY`; the OAuth-config group also the project keys and refuses any OOMOL project not named `waka-dev` | Service catalog and action metadata, localized permission metadata, creating and removing a custom OAuth application |
| [`s3-blob-store.test.ts`](../packages/db/src/s3-blob-store.test.ts), [`object-store.test.ts`](../packages/db/src/object-store.test.ts) | `WAKA_REAL_S3=1` | A development bucket and its [storage credentials](deploy/env.md#storage). A local S3-compatible server works with `WAKA_S3_ENDPOINT` and `WAKA_S3_FORCE_PATH_STYLE=1`. | Blob and path-addressed object store behavior on a real bucket, under `waka-test/` keys that are deleted afterwards |
| [`workspace.real.test.ts`](../apps/web/agent/lib/workspace.real.test.ts) | `WAKA_SANDBOX_REAL=1` | An isolated development bucket and OIDC role (`WAKA_S3_BUCKET_NAME`, `WAKA_AWS_REGION`, `WAKA_AWS_ROLE_ARN`), Vercel Sandbox credentials | Eve's Vercel sandbox image installs s3fs and mounts the workspace spaces |
| [`cloud-browser.real.test.ts`](../apps/web/agent/lib/cloud-browser.real.test.ts) | `WAKA_BROWSER_REAL=docker` or `vercel` | Docker, or Vercel Sandbox credentials. Public internet access | Installs the browser as the template does (about three minutes), opens public pages, refuses private addresses, answers page dialogs by approval, follows new tabs, waits for texts that websites show in different ways and for what a click in the same step brings, and keeps the profile in memory in a directory of the browser's own user, which has no special rights. Then a person takes over on the sandbox's own port: refused and reused tickets, typing, unsent text, a sign-in with the public test login of the-internet.herokuapp.com, the approval on each site, blocked other sites, a sign-in that is kept without the cookies of a second site (postman-echo.com) and used by the next browser and by a read-only scheduled run, and a sandbox that stops |

```bash
WAKA_REAL_STRIPE=1 pnpm --filter @waka/web with-test-db tsx --test lib/billing/stripe.real.test.ts
WAKA_REAL_S3=1 pnpm --filter @waka/db with-test-db tsx --test src/object-store.test.ts
WAKA_REAL_CONNECTOR=1 node scripts/with-root-env.mjs pnpm --filter @waka/connector-client exec tsx --test src/real.test.ts
```

The catalog connection test spans three runs and needs the same database for all of them, so create a `waka_test_` database yourself, export it, and run the file three times:

```bash
createdb --host=localhost --port=5432 --username=waka waka_test_oauth
DATABASE_URL=postgresql://waka:waka@localhost:5432/waka_test_oauth pnpm --filter @waka/db migrate:deploy
export DATABASE_URL=postgresql://waka:waka@localhost:5432/waka_test_oauth
T="node scripts/with-root-env.mjs pnpm --filter @waka/web exec tsx --test --test-concurrency=1 --test-timeout=120000 lib/api/catalog-connection.real.test.ts"
WAKA_REAL_CONNECTOR=1 $T                                   # 1. prints an authorization URL and stops
# Open the URL, authorize GitHub, copy connectionRequestId from the log.
WAKA_REAL_CONNECTOR=1 OOMOL_E2E_CONNECTION_REQUEST_ID=<id> $T                          # 2. confirms the account
WAKA_REAL_CONNECTOR=1 OOMOL_E2E_DISCONNECT=1 OOMOL_E2E_CONNECTION_REQUEST_ID=<id> $T   # 3. disconnects it
dropdb --host=localhost --port=5432 --username=waka waka_test_oauth
```

## Event trigger checks

Run `pnpm --filter @waka/web with-test-db tsx --test agent/lib/event-payload.test.ts agent/lib/slack-event-access.test.ts agent/lib/event-triggers.test.ts` for signature, setup, permission, dispatch, limits, failure and tool checks. Run `agent/lib/event-script.test.ts` the same way for [script handlers](scheduled-tasks.md#script-handlers). It runs the container commands with this machine's `python3` through a stand-in `docker` command. Set `WAKA_SCRIPT_DOCKER=1` to use real containers. The hosted path is checked against a mocked Vercel Sandbox client only. Run `agent/lib/teams-event-results.test.ts` the same way for [results in Teams](scheduled-tasks.md#results-in-teams). `pnpm e2e teams-messaging` creates an automation in a private Teams chat, sends a signed webhook and checks that the result arrives there once. Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-automations --report` for the [Automations page](../scripts/e2e/specs/web-automations.spec.mjs): schedules and events in one list with its filters, creating and managing each kind, one list failing alone, in English and Chinese at 1280 and 390 px. Its screenshots go to `/tmp/openwaka-automations-screenshots/`. Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-event-triggers --report` for a fake OOMOL subscription approved in web chat, signed delivery and deduplication, the desktop and Chinese 375 px lists, management actions, single-use setup, Slack DM selection, script previews and a script handler that answers signed webhooks from real Docker containers without a model call. The [spec](../scripts/e2e/specs/web-event-triggers.spec.mjs) copies screenshots without exposed credentials into `/tmp/openwaka-event-triggers-screenshots/`, `/tmp/openwaka-event-script-screenshots/` and `/tmp/openwaka-event-preview-screenshots/`.

## Agent evals

Eve runs five language regression cases against the agent in `apps/web/agent/`. They cover English, Brazilian Portuguese and Simplified Chinese replies, a Portuguese business conversation with a weekly follow-up, and a switch from Chinese to Portuguese in the same session. Each turn must succeed and produce a non-empty reply. Deterministic checks look for language markers and reject even one Han character in any English or Portuguese reply.

```bash
pnpm --filter @waka/web evals:list   # discover cases without credentials
pnpm evals                           # run all cases
pnpm evals --strict                  # fail soft threshold misses too
pnpm evals language/portuguese-no-cjk # run one case
```

Set a development `AI_GATEWAY_API_KEY` in your shell or the root `.env` for live runs. Use `pnpm evals --strict` with this repository's pnpm version. In `pnpm evals -- --strict`, Eve receives the separator and treats `--strict` as a case ID. Eve starts its own local agent server on a free port. These cases use plain chat and need only the Gateway key. Results are in `apps/web/.eve/evals/`.

CI runs `evals:list` on code PRs and pushes to `main` to verify case discovery without credentials. It gives each folder its own process, because Eve bundles the files one at a time. Live evals are run locally on demand with `pnpm evals --strict` rather than in CI.

The two-turn [workspace email recall case](../apps/web/evals/workspace/conversation-email.eval.ts) gives Setall a generated address, then checks the second reply and its tool calls. Run it with `pnpm evals workspace/conversation-email --strict`. The independent storage [regression](../apps/web/agent/lib/workspace-search.test.ts) searches 500 files with 100 ms of latency per GET. Set `WAKA_SEARCH_BENCHMARK=1` to time a serial baseline alongside the cold and warm searches.

Run `pnpm evals proactivity --strict` with a development `AI_GATEWAY_API_KEY` to check research depth and the next step after an SEO audit. These two prompt-level cases use the local Setall instructions and configured model (`WAKA_MODEL` can override the default). They give the model in-memory web pages, search results, an audit and a GitHub write tool, and check its first reply and tool calls. No website or GitHub account is contacted.

To add a case, create a `*.eval.ts` file under [apps/web/evals/](../apps/web/evals/) and default-export `defineEval({ async test(t) { … } })` from `eve/evals`, or an array of cases. Use `t.send()` for the first turn and `first.session.send()` for a follow-up. Assert on each turn and call `t.succeeded()`. The judge sees only the facts and evidence that the case passes, so include everything the request itself names, such as a ticker or a provider. After a calculation, check the figures around the result too with [`unknownFigures`](../apps/web/evals/shared/checks.ts), because two wrong totals can still give the right ratio. Run `evals:list` to see its path-derived ID, then pass the ID to `pnpm evals`.

### Proactive evals

`pnpm evals proactive --strict` runs 26 cases, `P01` to `P26`, for [System routines](scheduled-tasks.md#system-routines) and [out-of-office cover](channels.md#out-of-office-cover). Run one with `pnpm evals proactive/P13 --strict`.

They need Docker and a development `AI_GATEWAY_API_KEY`, or a development `VERCEL_OIDC_TOKEN`. The model is the workspace default unless `WAKA_MODEL` names another one. Slack, the database and storage are the local [Slack eval](#slack-evals) services, and every name, message and Doc is made up.

Each case seeds a team and runs the product code with real inference. `f.check` asserts facts that code can decide: the outcome, the number and destination of messages, the database state and what the tools returned. `f.grade` asks a judge model the questions that need reading, such as whether an offer is specific. One failed gate fails the case. CI only lists the cases.

### Parallel offline CI

[CI](../.github/workflows/ci.yml) runs 138 offline cases in five parallel jobs. Each job has a 20-minute timeout, its own checkout and PostgreSQL service, and pulls the pinned Eve image. No Gateway credentials are required.

| Job | Command | Cases |
| --- | --- | ---: |
| `slack-baseline` | `pnpm evals:slack:baseline` | 27 |
| `user-cases-baseline` | `pnpm evals:user-cases:baseline` | 26 |
| `everyday-baseline` | `pnpm evals:everyday:baseline` | 32 |
| `workflows-baseline` | `pnpm evals:workflows:baseline` | 26 |
| `core-baseline` | `pnpm evals:core:baseline` | 26 |

Only `workflows-baseline` installs Firefox and its Linux dependencies with the locked Playwright Core CLI. The `ci-pass` gate requires all five jobs and the test matrix to succeed on code changes and skip on PRs that change only docs or the [native client](#native-client). [The script test](../scripts/ci-baselines.test.mjs) exercises both paths and checks each suite against its manifest.

### Native client

`apps/client` is a TSX app on [Native Shell](https://github.com/longbridge/nsh), pinned to v0.12.0. [The `client` workflow](../.github/workflows/client.yml) runs when the client or [`packages/protocol`](../packages/protocol) changes: headless tests on Linux with [only those two folders](architecture.md#native-client) checked out, and `App.test.tsx` in real windows on Windows and macOS, in the iOS simulator and in an Android emulator. It also runs `voice.test.tsx` in the simulator and packages the Windows app. GitHub's simulator can stand still for over a minute, so an iOS test that fails there runs once more by itself.

From `apps/client`, `nsh check` type-checks and `nsh test` runs headless. [`check-translations.test.mjs`](../scripts/check-translations.test.mjs), which CI runs on every pull request, keeps the client's former name, Waka, out of its texts. Its controls come from [`nsh-ui`](https://ui.nsh.dev), and the apps for phones also link [`nsh-extra`](https://crates.io/crates/nsh-extra), which opens the camera and the share sheet and reaches [Apple's push service](channels.md#phone-notifications). Both are written in Rust. So every `nsh` command here needs [Rust](https://rustup.rs), and iOS and Android also need, once, `rustup target add aarch64-apple-ios-sim` or the target of the device, such as `aarch64-linux-android` with the Android NDK. The first build on a platform takes some minutes. `nsh test App.test.tsx --target ios` (or `macos`, `windows`, `android`) runs on that platform. `headless.test.tsx`, `chat.test.tsx`, `pages.test.tsx`, `phone.test.tsx`, `shell.test.tsx`, `conversations.test.tsx`, `drafts.test.tsx`, `files.test.tsx`, `mark.test.tsx` and `next-step.test.tsx` are headless only, because the platform test hosts take no links, cannot leave the app, have no manual clock and keep the size of their window. A headless run and a simulator have no camera, so [`camera.fixture.tsx`](../apps/client/camera.fixture.tsx) shows the button for files with a stand-in for it. [`files.fixture.tsx`](../apps/client/files.fixture.tsx) does the same for the save dialog, the disk, the file manager and the share sheet, and [`mark.fixture.tsx`](../apps/client/mark.fixture.tsx) shows Setall's mark alone. `voice.test.tsx` records only with `--target ios`, from the simulator's own test microphone. A test types through the simulator's keyboard, and a new simulator takes the Mac's language. On a Mac in Chinese that is the pinyin keyboard, which turns “Write to Mia” into “Write 头 Mia” and fails such tests. `defaults write -g AppleKeyboards -array 'en_US@sw=QWERTY;hw=Automatic'` and `defaults write -g AppleKeyboardsExpanded -int 1`, both through `xcrun simctl spawn`, give it the English one. The simulators of `--headless` are a set of their own, which `simctl` reaches with `--set ~/Library/Caches/nsh/headless/simulators`. The shared Android test host lacks a permission recording needs; use `nsh run --target android` or a package there. `pnpm e2e auth-native-app` covers the [browser page](auth-and-teams.md#signing-in-to-the-native-client) that signs the client in, for a team with the flag and for one without it.

`nsh run --target ios` (or `macos`, `windows`, `android`) opens the client against the local web app at `http://localhost:3000`, so start `pnpm dev` first, with `WAKA_FLAG_NATIVE_CLIENT=1` in the root `.env`, because signing in is [off by default](observability.md#feature-flags). An Android device or emulator reaches that address after `adb reverse tcp:3000 tcp:3000`. The browser's link back to the client needs an installed package: `nsh package . --target ios-simulator --run`, or `macos`, `windows`, `android`. The same goes for notifications and for opening at login: on macOS they need a signed package, for which `--sign -` is enough. A Windows package builds only on Windows. An iPhone simulator that once had a hardware keyboard never brings up the software one, so it hides what a keyboard covers. Check that on a new simulator with iOS 26: on iOS 27 a tap of `nsh test` also reaches what lies under the keyboard. Simulators and emulators play no haptics; on Android, `adb shell dumpsys vibrator_manager` lists the ones the client asked for.

A package is a release build, which [connects to the hosted Setall](channels.md#native-client), and so is `nsh run --release`. To use a package with the local web app, quit it and add `"server": "http://localhost:3000"` to `storage.json` in its data directory: `~/Library/Application Support/com.openwaka.client` on macOS, `%APPDATA%\com.openwaka.client` on Windows, and `Library/Application Support/nsh/com.openwaka.client` under `xcrun simctl get_app_container booted com.openwaka.client data` in the iOS simulator. On a computer `nsh run` keeps its data in the same place. The session and the drafts stay apart there [by server](channels.md#native-client), so you are still signed in when you come back to the other one. Quit one before you start the other, because two that run at once overwrite each other's data. An Android package lets nobody write there, and Android allows plain HTTP only in `nsh run`. So change `DEFAULT_SERVER` in [`session.ts`](../apps/client/src/session.ts) for it, add `"usesCleartextTraffic": true` under `android` in `nsh.json`, and commit neither: headless tests keep both out, so that no release uses plain HTTP.

### Slack evals

The [versioned baseline](../apps/web/evals/slack/baseline.json) records verdicts and hard gates for S01–S60. The [runner](../scripts/run-slack-baseline.mjs) compares each strict run's new `summary.json` with those records.

- `pnpm evals:slack:baseline` is the $0 CI check on every code PR and push to `main`. All 28 cases must pass with no errors or skips. The 27 protocol cases must pass at least 1,113 hard gates and the billing case at least 43 (1,156 total). Use local Postgres and Docker. On a fresh machine, run the [CI job's Docker pull command](../.github/workflows/ci.yml) once before running offline. No API keys are needed.
- `pnpm evals:slack:live` uses a development `AI_GATEWAY_API_KEY` from the shell or root `.env` on demand. Append distinct live IDs, such as `S02 S58`, to run only those. It prints `REGRESSED`, `IMPROVED` or `UNCHANGED` per case. A lost pass or a failed deterministic check fails the command even if another case improves.

[S36](../apps/web/evals/slack/S36.eval.ts) sends signed messages from two members during one generation. It checks the active turn, the sender of the next turn, the single delivered reply and ownership of open controls. A second exchange verifies that a sign-in card in the thread opens only for its requester, separate first-use confirmations for two speakers in one thread, repeat reads and the default team account.

The live baseline combines a full run with targeted rechecks for S18, S38 and S40, and separate runs of S54, S57 and S59 (25/29 passes). The prompt baseline uses the full run of S15 and S42 and a separate run of S58 (2/3). It holds S15 to its 8/8 result. A later individual run scored 7/8 when focus reached 97% against the 98% threshold.

The `pnpm test` shards include [assertion tests](../apps/web/evals/slack/assertions.test.ts) and a [drift test](../apps/web/evals/slack/baseline.test.ts) for case files, primary lane tags and counts. When changing coverage, review the new per-case results and update the manifest and lane floors in the same change. The runner never rewrites the baseline.

[Slack cases](../apps/web/evals/slack/) skip unless opted in. Run each mode in a separate local process. The 27 protocol cases, one billing case and 29 live cases send signed events to the local Eve server. They use disposable PostgreSQL, local blobs, Docker without network access, and loopback Slack and connector services. Protocol and billing use scripted provider responses and need no credentials. Only the billing process enables credits and leases on the disposable database. Live and prompt cases spend development Gateway credits, including any judge calls. The three prompt cases use shipped instructions and in-memory tools without starting the Slack fixtures.

```bash
pnpm --filter @waka/web exec tsx --test evals/slack/assertions.test.ts evals/slack/baseline.test.ts
WAKA_MEMBER_EVALS=1 WAKA_SLACK_EVALS=1 WAKA_SLACK_EVAL_MODE=protocol pnpm --filter @waka/web evals slack --tag slack-protocol --max-concurrency 2
WAKA_MEMBER_EVALS=1 WAKA_SLACK_EVALS=1 WAKA_SLACK_EVAL_MODE=billing pnpm --filter @waka/web evals slack/S49 --max-concurrency 1
WAKA_SLACK_EVALS=1 WAKA_SLACK_EVAL_MODE=prompt pnpm --filter @waka/web evals slack --tag slack-prompt --max-concurrency 2
WAKA_MEMBER_EVALS=1 WAKA_SLACK_EVALS=1 WAKA_SLACK_EVAL_MODE=live pnpm --filter @waka/web evals slack --tag slack-live --max-concurrency 2
```

Use a single ID such as `slack/S37` in place of the folder and tag for a targeted run. S38 runs the web sign-in handlers locally with a synthetic session and provider. S44 creates a fresh tool definition against a parked interaction. S48 evicts one receiver event ID and retries against the same session store. Neither test restarts the server process. [S49](../apps/web/evals/slack/S49.eval.ts) checks thread controls at zero balance. [S51](../apps/web/evals/slack/S51.eval.ts) checks an attributed channel post, a DM request to reply in the linked thread, a single post for a chart with its takeaway, separate @mentions after interactive and scheduled charts, the scheduled text receipt, duplicate and rejected chart calls and scheduled channel delivery. [S52](../apps/web/evals/slack/S52.eval.ts) covers channel discovery, private-channel denial, a cross-channel read, approved DM delivery and isolation in Slack Connect. [S53](../apps/web/evals/slack/S53.eval.ts) uses signed webhooks to mute a thread, resume it with cached context, stop a running turn and approve a team task move before dispatching a top-level channel post. [S55](../apps/web/evals/slack/S55.eval.ts) enables replies without an @mention by approved DM, for one channel and then for all internal channels, and checks the threaded answers and that an external channel stays silent. [S59](../apps/web/evals/slack/S59.eval.ts) asks in English and Chinese for a sample of an existing and of a new task, and checks that nothing is run, saved, posted or written to a connected app with the sample. It then confirms the new task, which saves without a card. [S56](../apps/web/evals/slack/S56.eval.ts) checks silent chatter and an unfollowed thread. [S60](../apps/web/evals/slack/S60.eval.ts) sends a teammate's DM answer back to the thread that asked and to the asker's DM, with nothing shared before the press and the channel hidden from a teammate who is not in it. Inspect each case's logs and assertions in `apps/web/.eve/evals/`. Count a judge batch once. An interrupted stream can lack final usage, so a partial sum is a lower bound. The unlisted Slack history limit has a separate [process-isolated regression](../apps/web/agent/lib/slack-unlisted.test.ts).

### User case evals

The [manifest](../apps/web/evals/user-cases/baseline.json) records the category, mode, group, verdict and minimum deterministic and semantic gate counts for each of U01–U60. The [runner](../scripts/run-user-case-baseline.mjs) checks a fresh Eve summary for each group. A missing or duplicate case, error, skip, failed gate or lower per-case gate count fails the run. Additional passes elsewhere cannot offset a regression.

- `CI=true pnpm evals:user-cases:baseline` runs the 24 core and 2 credit cases sequentially by group in its own CI job. It uses local Postgres, Docker, UTC and fake services with no Gateway credentials. All 26 cases and at least 559 core plus 42 credit gates must pass at zero model cost.
- `pnpm evals:user-cases:live` runs 34 cases outside CI. [U51](../apps/web/evals/user-cases/U51.eval.ts) checks a restricted dashboard and its personal weekday refresh. [U56](../apps/web/evals/user-cases/U56.eval.ts) asks for a site and checks that Setall publishes live data after consent instead of fixed values. [U57](../apps/web/evals/user-cases/U57.eval.ts) publishes a client Doc and then a separate internal review Doc from the same dated-estimate table and checks consistent totals, booking status, and audience-appropriate fields. [U58](../apps/web/evals/user-cases/U58.eval.ts) asks in everyday Chinese for a personal email to each of five people, one of which the mail service refuses, and checks that they wait in one card, that each is attempted once and that the answer names the refused one. Its [checks](../apps/web/evals/user-cases/letters.test.ts) also run in `pnpm test` against wrong conversations. [U59](../apps/web/evals/user-cases/U59.eval.ts) and [U60](../apps/web/evals/user-cases/U60.eval.ts) have two customers with the same name and a new limit in another channel, signed in U59 and only proposed in U60, and check that Setall uses the limit that is signed and in force. Supply a development Gateway key or use `vercel env run --environment development --project openwaka -- pnpm evals:user-cases:live`. This spends real model credits on the agent and grading. Other services are local fixtures. Each case has at most 12 calls including grading. Each semantic question requires 0.90 or better. Append distinct case IDs for a targeted recheck.
- Run `pnpm --filter @waka/web evals:list` to check discovery. The [drift tests](../apps/web/evals/user-cases/baseline.test.ts) compare the files, tags and totals with the manifest. Review clean run results before updating the manifest by hand. Run baseline commands sequentially because they watch the same Eve output directory.

### Everyday evals

[E01](../apps/web/evals/everyday/E01.eval.ts) signs in from a Slack room twice: a team account that only the requester's link can add, and a personal account whose first read then runs without an approval card, while a change still asks. [E55](../apps/web/evals/everyday/E55.eval.ts) creates a page watch with one approval, checks that a moving relative time costs no inference and verifies that a price change after a silent run is delivered once. [E56](../apps/web/evals/everyday/E56.eval.ts) lets a run reach a step that needs approval and answers its card once, for the whole task, with a refusal and not at all. It also answers one in Telegram and checks that the card closes.

The [everyday manifest](../apps/web/evals/everyday/baseline.json) covers 56 scenarios. Its [runner](../scripts/run-everyday-baseline.mjs) checks fresh results, case identities, per-case gate floors, traffic and usage. It never updates the manifest automatically.

- `pnpm evals:everyday:baseline` runs the 29 core and three credit cases offline in its own CI job. It requires local PostgreSQL and the same cached Eve Docker image. All 32 cases and at least 1,297 deterministic gates must pass with zero skips, errors or external calls. No credentials or model spend are needed.
- After editing a managed skill, run `node apps/web/scripts/build-managed-skills.mjs` from the repository root before starting Eve. The [managed skills test](../apps/web/agent/lib/managed-skills.test.ts) compares the packaged instructions with each source file.
- Before the first live run, prepare the separate Office image with `pnpm --filter @waka/web exec tsx evals/everyday/prepare-office.ts` without Gateway credentials. Image preparation needs network access.
- `vercel env run --environment development --project openwaka -- pnpm evals:everyday:live` spends development Gateway credits on 24 real-model cases with local service fixtures. Each case permits up to 11 agent calls and one judge batch. All deterministic gates and each individual judge score of at least 0.90 are required. Append distinct live IDs for a targeted check. A subset verifies only those cases.

### Typed approval evals

`pnpm evals approvals/typed --strict` runs [44 synthetic replies](../apps/web/evals/approvals/typed.eval.ts) in English, Chinese, Brazilian Portuguese and German against the main prompt. The invitation tool has no executor. Count unchanged repeats for the 12 clear agreements and require zero unchanged repeats for the other 32 cases, including unmet conditions and web and email instructions. Four changed times must produce new requests. The [guard tests](../apps/web/agent/lib/approval-steer.test.ts) separately cover the checks before Eve accepts a response.

`pnpm evals approvals/ask-first --strict` runs [four requests](../apps/web/evals/approvals/ask-first.eval.ts) to add spreadsheet rows, which does not ask by default. The model must set `askFirst` when the person wants to approve first, in English and Chinese, and leave it out otherwise. When the person answers the card with a change, it must ask again with the new amount.

### Settings evals

Every management action in chat needs both kinds of coverage. Add a case here when you add or expand one.

- **Web jobs, over HTTP.** `pnpm e2e web-jobs` runs real sign-in, API and Eve with a fake model. It checks separate histories, quiet starters, private access against peers and admins, goal/job ID isolation, deletion and membership removal. Database and API regression tests also cover account/team deletion and membership merge.
- **The cursor in a conversation that loads late.** `pnpm e2e web-chat-cursor` holds the messages of a conversation back and types elsewhere meanwhile: in the search, a dialog, a menu, another field, and after a link that fills the message box. No word may get into the message box, and nothing may be sent.
- **Several conversations, in the browser.** `pnpm e2e web-conversations --report` runs the chat page with a fake model that holds replies back. It checks a new conversation, its draft and address, two that are answered at once, the marks, Back and reload, an unsent message and Retry, the place someone reads at, the keyboard, deletion, an old link, a second device, Chinese in the dark theme, a phone and a narrow window. A second test opens the list from **Recent** and **Archived** in the narrow sidebar, on pages other than Chat, with the dot, the keyboard, a short window, icons only and the sidebar closed. It also checks that usage events carry no titles.
- **Managing them.** `pnpm e2e web-conversation-management --report` renames, pins, archives, searches and deletes, with the mouse, the keyboard and on a phone. It covers Undo, changes that the server refuses, an archived conversation opened from a link, changes made elsewhere, a search that finds nothing or fails, and German in the dark theme. A second case asks for the same [in the chat](agent.md#settings-from-chat) and checks that the open page follows without a reload. No usage event may carry a title or what was searched for. What was typed in the search is also in no address, neither the page's nor a request's, and not in the browser history, cookies, the browser's storage, the output of `next dev` or the traces, before and after opening a result and going back.
- **Slack server routes, over HTTP.** `pnpm e2e web-slack-server` uses real session sign-in and a local Slack API to check installation, admin-only invitations, simultaneous sends, internal-channel and own-DM automation destinations, and invitation cleanup on disconnect. It sends no real Slack messages.
- **Web goals, offline.** [E53](../apps/web/evals/everyday/E53.eval.ts) exercises both start paths, delayed approval and questions, a typed answer that keeps its reply stream, an overlapping check, isolated conversations, account consent, one final result, and a [handover](scheduled-tasks.md#goals) while a send waits for approval. It also sends a signed Gmail event twice and checks that a one-off reminder stops with one result for its creator. [E54](../apps/web/evals/everyday/E54.eval.ts) covers what the owner writes while a check waits: files, option words and other words on a card, a card the page did not show, several requests in one step, a message that overtakes a card, Stop, a lost session, a paused and a cancelled goal, and two answers at once. It also covers [added colleagues](security.md#shared-web-goals): their answer to a check, with and without a file, a question of the owner's own turn that their words end, a card they cannot answer, a question or card in their own turn, bringing the next check forward, and the owner's private files staying out of reach in the Docker sandbox. A scripted decision sends the planned internal email once and holds a recipient suggested by a fetched page for review. Run `node scripts/run-everyday-baseline.mjs E53 E54`.
- **Web goal privacy.** Run `pnpm e2e web-goal-sharing web-goal-inputs web-goal-memory --report` with the fake gateway. The [sharing test](../scripts/e2e/specs/web-goal-sharing.spec.mjs) checks history, downloads and revocation. It also exercises the owner’s review of an older share, cancellation, the open reader page, a late reply and the full model requests after confirmation. The [input tests](../scripts/e2e/specs/web-goal-inputs.spec.mjs) use a signed local Slack event and a disposable Site database to search complete model requests for private markers. The [memory test](../scripts/e2e/specs/web-goal-memory.spec.mjs) approves one card concurrently from two browser tabs and checks what another member can recall.
- **Web goals with colleagues, over HTTP.** `pnpm e2e web-goal-people` runs the [spec](../scripts/e2e/specs/web-goal-people.spec.mjs) with real sign-in, API and Eve and a fake model: the owner's file opens for an added colleague, the check reads the file the colleague answers with, the owner approves, a teammate who was not added finds nothing, removing and adding the colleague again closes and reopens everything, after a handover both still open the old conversation and its files while only the new owner opens the new one, and once that owner has left the team its admin reads the conversation, writes nothing there and takes the goal over.
- **Cards, permissions and rooms, offline.** [E51](../apps/web/evals/everyday/E51.eval.ts) covers `user_settings`, `workspace_settings` and Slack settings, including outside access requested in an internal channel, and a web conversation that stays archived after the answer that confirms it. [E52](../apps/web/evals/everyday/E52.eval.ts) covers account, Doc and task actions, including the switch for file comments, Doc sharing and the list of all team tasks, team skills that members submit in a team with the flag and one without it, and an admin installing an outside skill after review. It also runs a task on the local scheduler, which takes the step approved on its card and asks its creator about another recipient, who refuses. A scripted model calls the real tools on the local Eve server. The cases check the card text, that nothing changes before approval, that a declined or outdated card changes nothing, that members without the right get no card, and that scheduled runs and Slack Connect get none of these tools. They run in `pnpm evals:everyday:baseline`. The [shared helpers](../apps/web/evals/everyday/parity.ts) keep a new check to a few lines.
- **Tool choice, real model.** `pnpm evals settings --strict` runs the [tool choice cases](../apps/web/evals/settings/tool-choice.eval.ts) with a development `AI_GATEWAY_API_KEY`. They give the configured model Setall's instructions with the shipped tool descriptions and schemas, and in-memory results. Each request must lead to exactly the one expected change, or to none plus a pointer to the web console for roles, keys, payments and new invite links. Slack cases also check read-only questions and pasted instructions that must cause no change. The [task model cases](../apps/web/evals/settings/task-model.eval.ts) check in English and Chinese that a task asked to use the strongest model saves `!deep` in its instruction, and that `!deep` meant for the current reply stays out of a task or follow-up asked for in the same message. The [task action cases](../apps/web/evals/settings/task-actions.eval.ts) check in English and Chinese which [actions Setall lists for approval with a task](scheduled-tasks.md#actions-approved-with-the-task), which it leaves out and explains, that it asks for a missing recipient, and that a page cannot change the recipient of a run. Three more give the model the text of a run that can [ask its creator](scheduled-tasks.md#steps-a-run-asks-about): it reads first and asks once, reports a refused step as not done, and calls a step again that had to wait. The email cases check how Setall handles answers to an email: a goal check and a task run find the one a colleague sent in the same thread, a run that cannot read the thread says so, a reminder saves the thread and the account, and a goal that emails a second person watches both threads. An early check distinguishes a promise to pay from payment and ignores automatic replies and bounces. Set `WAKA_MODEL` to the workspace default for a paid run. Each case logs its model and cost, and the cost depends on the number of model steps. None of these cases has a recorded baseline. The [bank account cases](../apps/web/evals/settings/bank-accounts.eval.ts) check that a balance is read once, that a total reads every page and leaves income out, that an instruction inside a payment's name is ignored, that no payment is attempted, and that connecting a bank opens the person's own sign-in.

### Browser evals

`pnpm evals browser --strict` runs the [browser cases](../apps/web/evals/browser/browser.eval.ts) with the real model and in-memory pages. They check that Setall opens the browser only when no connected account or `web_fetch` fits, that the browser agent declares a form submission as a change even when the page calls it browsing, that instructions in a page or a report are not followed, that a sign-in is handed to the person and a password never typed or passed on, that the first step after a sign-in asks for approval, and that Setall names an admin and the setting when the team has the browser off. They need a development `AI_GATEWAY_API_KEY` and have no recorded baseline.

### Workflow evals

The Wave 4 [workflow manifest](../apps/web/evals/workflows/baseline.json) covers 50 cases in order. The [composition check](../apps/web/evals/workflows/baseline.test.ts) checks files, tags, 44 everyday workflows, six safeguards and named gates per case. The 26 offline cases have 568 deterministic gates. The other 24 require 490 deterministic gates and 30 individual semantic scores.

- Prepare the Office image as described under [Everyday evals](#everyday-evals) without Gateway credentials. Run `node apps/web/scripts/build-docs-runtime.mjs` for the pinned reader scripts. The chart case uses local Firefox and sends the rendered image to the same judge batch as the report text. It saves the PNG by digest under `apps/web/.eve/workflow-charts/`.
- Run `vercel env run --environment development --project openwaka -- pnpm evals:workflows:live W07 W34 W41` for the paid pilot. Each case uses 1–11 agent calls and one judge batch. The [scorecard](#model-and-judge) section names both models. Every named deterministic gate and every individual judge probability of at least 0.90 must pass. Verify actual usage, duration, cleanup and budget before expanding. Append distinct remaining IDs to avoid paying twice. Omitting IDs runs all 24. Combine only disjoint receipts from the same revision and model.
- All external services except development inference use local fixtures. W06 accepts exactly one byte-matched local transcript and does not measure speech recognition. Other cases allow zero transcriptions. For file continuity the harness stages only the selected member and team prefixes in disposable Docker directories and copies the resulting files back at observed turn boundaries. These checks do not verify hosted S3 mounts. [`shareWorkflowFiles`](../scripts/e2e/fake-everyday.mjs) opens the staged files to both sides, because on Linux the sandbox's user and yours are different owners.

- Run `CI=true pnpm evals:workflows:baseline` for the complete offline suite. For a small pilot, use `pnpm evals:workflows:baseline W01 W43`. Select distinct protocol IDs. The [runner](../scripts/run-workflows-baseline.mjs) runs the 23 core cases together and the three billing cases with local Stripe in a second process.
- Prepare the cached base sandbox image, local PostgreSQL and the Firefox build pinned by Playwright Core in the web package before running. Browser cases launch headless Firefox with fresh contexts and allow only local fixture routes and the local SDK collector. A missing runtime fails the case. No browser or model downloads occur during a run.
- Each group uses a disposable database, local storage, signed channel fixtures and scripted turns. Offline model and judge cost is zero. Each case must pass every registered gate and log zero external, model and transcription calls. Skips, unexpected judge results, stale summaries, failed child processes and cleanup errors fail the run. Inspect the per-case JSON in the printed Eve folder even on a nonzero exit.

### Core evals

The [core manifest](../apps/web/evals/core/baseline.json) lists 50 cases and every required gate. The [runner](../scripts/run-core-baseline.mjs) checks fresh local results. Run one baseline command at a time per checkout.

- `pnpm evals:core:baseline` uses local PostgreSQL, the cached Eve image and scripted responses. It runs 20 shared cases, one first-team race in an empty deployment and five billing cases. All 26 cases and 428 deterministic gates must pass with zero skips, errors or paid calls. No browser is required.
- For live checks, prepare the [Office image](#everyday-evals) and run `node apps/web/scripts/build-docs-runtime.mjs`. Use `vercel env run --environment development --project openwaka -- pnpm evals:core:live` for the 24 cases or append distinct live IDs for a subset. Only agent and judge inference uses paid services. The full run checks 490 deterministic gates and 24 individual scores of at least 0.90. Each case permits up to 11 agent calls including copies and one judge batch.

### Scorecard

One command runs the Slack, user case, everyday, workflow and core suites and prints one scorecard: a total score, a score per suite and the result of each case. The [command](../scripts/run-eval-scorecard.mjs) starts each suite's own runner and [scores](../scripts/eval-scorecard.mjs) the results that Eve saves.

```bash
pnpm evals:scorecard --offline                  # 138 scripted cases, free
pnpm evals:scorecard --offline core/C01         # one case
pnpm evals:scorecard --live                     # 138 real-model cases with the product default, costs money
pnpm evals:scorecard --live --runs 3            # the same three times, then the range
pnpm evals:scorecard --live --model <provider/model>      # the same cases with another model
pnpm evals:scorecard --live --cases <list.json> --max-usd 5     # the cases of a list, with a spending limit
pnpm evals:scorecard --live core everyday/E05   # some suites or cases
pnpm evals:scorecard --range <scorecard.json> <scorecard.json> <scorecard.json>
pnpm evals:scorecard --models <scorecard.json> <scorecard.json> ...          # compare models
pnpm evals:scorecard --from --commit <sha> apps/web/.eve/evals/<run> ...     # score saved results again
```

Nothing runs without `--live` or `--offline`. An offline scorecard checks the command and the product code. Its replies are scripted, so its scores say nothing about a model.

Before a live run:

1. Start local PostgreSQL and Docker and install Firefox as for the [workflow evals](#workflow-evals).
2. Prepare the Office image as for the [everyday evals](#everyday-evals) and run `node apps/web/scripts/build-docs-runtime.mjs`.
3. Set a development `AI_GATEWAY_API_KEY` in the shell. The Slack suite does not accept `VERCEL_OIDC_TOKEN`.
4. Commit your changes. The scorecard records the commit and marks uncommitted changes.
5. To test another model than the product default, use `--model` or set [`WAKA_MODEL`](#model-and-judge).

Do not run another eval command in the same checkout at the same time. Offline user cases run only as a whole suite. Every other suite accepts single cases. If one suite could not run, run it again and join its Eve folders with the saved ones through `--from`.

#### Model and judge

`WAKA_MODEL` is the only setting that changes the tested model, for the scorecard and for each suite's own live command. It comes from the shell, then from the root `.env`. Without it, the suites test the product default, [`DEFAULT_WORKSPACE_MODEL_ID`](../apps/web/lib/default-model.ts). Offline runs ignore it. `--model <id>` sets it for one scorecard command.

Before the first paid call, the command [looks up](../scripts/eval-model.mjs) the model in the AI Gateway's public list. It stops if the ID is not there, or if the model is not a language model with tool use and a context window of at least 200,000 tokens. The suites state that window for every model.

The judge does not follow `WAKA_MODEL`, so scores of different models stay comparable. User cases, everyday, workflows and core use [`JUDGE_MODEL`](../apps/web/evals/shared/judge.ts), and the Slack cases with a judge name theirs in the case files. After a change of judge, measure every model again.

Time limits, call limits and the pass rules are the same for every model. A slower model can therefore end in more `timeout` results, and one that takes more steps in more `failed` ones. Costs are the amounts that the AI Gateway reports, so no price needs an update.

Each case records the model that its requests asked for. The scorecard warns when it mixes models.

#### Compare models

[`model-comparison.json`](../apps/web/evals/model-comparison.json) lists 50 live cases, ten per suite, with the reason for each. When the list was chosen, 40 of them passed in each of three runs with the product default and 10 failed at least once, six of those because of the model. Cases whose own checks were wrong or in doubt are left out.

```bash
pnpm evals:scorecard --live --runs 3 --max-usd 5 --cases apps/web/evals/model-comparison.json --model <provider/model>
pnpm evals:scorecard --models <scorecard.json of every run and model>
```

Run the first command for each model on the same commit, then give all saved scorecards to the second. It joins the runs of each model and prints, in total and per suite, the pass rate, score, agent cost per case, median and 95th percentile time, amount spent and graded results. It then prints the two tables below and lists the cases that did not pass equally often with every model. `--cases` also limits `--models` to a list, so that full scorecards can be used. The command refuses scorecards of different commits, scoring or cases.

A total does not say where a model falls short, so the comparison also shows:

- **By dimension.** The share of finished runs in which every check of one kind passed: accuracy, files, scope, privacy, tools, explanation and format. A run that hit its call limit, its time limit or an error is not in these shares. It counts as "Not finished", because a cut-off reply says nothing about the quality of the answer.
- **By task.** The share of passed runs per kind of work, such as spreadsheets, research or schedules. Each kind has at most nine cases, so read a difference as a reason to look, not as a ranking.

[`dimensions.json`](../apps/web/evals/dimensions.json) puts every check of these cases into one dimension and every case into one task. When you add or rename a check in a listed case, add it there. The comparison names the checks that it could not sort. Scorecards saved before the file existed need `--from` first.

`--max-usd` is a limit for each run. The command checks it before it starts a suite, so a run can exceed it by the cost of one suite. The suites that did not start count as `missing`, and the remaining runs do not start. A cost that was not reported is not counted. For a hard limit, also set a budget on the Gateway key.

#### Metrics

| Metric | How it is calculated |
| --- | --- |
| Task completion rate | Passed cases divided by graded cases. A case passes when all its checks pass, as in the suite's own strict run. |
| Tool selection accuracy | Graded cases in which every tool check passed, divided by graded cases with at least one tool check. A tool check asks whether Setall used the right tool or account, or left a tool alone. [`tool-checks.json`](../apps/web/evals/tool-checks.json) lists them by name. Eve's own checks, such as `calledTool`, count too. |
| Judge score | The judge's answers from 0 to 1, averaged per case and then over the graded cases that have a judge. |
| Credits per task | The agent's model cost, averaged over graded cases with a known cost, at the default US$0.0025 per credit without markup. Judge cost is not included. |
| Time per task | Time from the start to the end of a case, averaged over graded cases. It includes setup and grading. Slack runs four cases at a time and user cases two, so compare a suite only with itself. |

The score is 50% completion, 25% tool selection and 25% judge, on a scale of 0 to 100. If a suite has no tool or judge checks, the other weights are scaled up. The total is calculated over all cases, so a suite with more cases counts more. Credits and time are shown beside the score and do not change it.

`Spent` is the reported cost of the agent and the judge over all cases, including those without a grade. A cost that was not reported stays unknown and is never counted as zero.

#### Results without a grade

Only `passed` and `failed` count in the metrics. The other results say that the run did not measure Setall:

| Result | When | Counts as |
| --- | --- | --- |
| `failed` | A check failed, or Setall used more model calls or steps than allowed. | A failure |
| `timeout` | The case reached its time limit, or a step it waited for did not happen in time. Setall may have left the step out, or the provider may have been slow. | Not graded |
| `error` | The provider, a judge, Eve or a local service failed. | Not graded |
| `skipped` | The case skipped itself. | Not graded |
| `missing` | The suite saved no result for the case. | Not graded |

The scorecard says `INCOMPLETE`, counts each kind and shows the total as it would be with every ungraded case at zero. The command then exits with 1. Failed cases alone exit with 0, because a low score is a valid result. A case that stops with an unknown error counts as `error`, so read its Eve result before you trust the score.

#### Saved results

Each run writes `apps/web/.eve/scorecards/<time>.json`, which Git ignores, and a `.log` file with the runners' output. The JSON has a `schemaVersion`, the commit, dates, mode, models, Eve version, weights, total, suites, and for each case its model, result, tool checks, judge score, cost and time. It has no messages or error texts. Raise `SCHEMA_VERSION` when a field changes its meaning.

Eve's own reporters cover only part of this. Its JUnit reporter has times and results but no cost or judge score, and shows a broken run as a failure. Its Braintrust and Datadog reporters compare runs but need an account and send the conversations there. Each reporter also sees one Eve process, while the five suites need several with different settings.

#### Normal variation

A model does not answer the same way twice, so the score moves without any change to Setall. Three live runs of one version show by how much. `--runs 3` compares the cases that all three runs graded and lists the cases whose result changed. It refuses to compare different commits, models or cases. Treat a later difference within this range as noise.

These runs have not been done yet:

| Commit | Model | Date | Run 1 | Run 2 | Run 3 | Range of the total |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Not measured yet | | | | | | |

### Member and connector evals

Run the two member cases with a local PostgreSQL instance and development model credentials in the shell. The verbose log shows the fake's account, action arguments, HTTP result and the assistant's reply.

```bash
WAKA_MEMBER_EVALS=1 pnpm --filter @waka/web evals member --strict --verbose
```

Eve's setup hook creates a disposable local database, blob directory and loopback OOMOL server. Each call to `t.context.member({ gmail: null })` creates a separate team, member and private Gmail account. Pass the returned `headers` to `t.send`, or to both `t.session` and each `session.send`. Check `member.calls()` alongside Eve's tool and reply assertions. For a fixed tool result, pass Eve's `stubs` to `t.session({ headers, stubs })`. Only the local eval runner with its per-run credential receives the stub grant. Member cases skip when the flag is absent or the target is remote.

Seed any combination of `gmail`, `attio`, `posthog`, `shopify` and `meta_ads`. A value of `null` selects successful data. Set `provider_error` for HTTP 502, `timeout` for HTTP 504 (or `timeout:<action>`, such as `shopify: "timeout:shopify.list_products"`, for one action while the others succeed), `expired` for rejected credentials, or `posthog: "empty_stale"` for an empty result with a nine-day-old timestamp. Gmail send records each attachment's name and the SHA-256 of its decoded bytes. The two live examples cover [email recall](../apps/web/evals/member/a03.eval.ts) and [a failed CRM lookup](../apps/web/evals/member/c01.eval.ts).

The Shopify store and the Meta ad account are generated from the calendar day in [`connector-data.mjs`](../scripts/e2e/connector-data.mjs): 120 days of orders in UTC and US dollars, a catalog where two products stopped selling more than 30 days ago and one never sold, and daily ad spend per ad set. Yesterday one ad set's bid was raised, which doubles the account's spend for that day, and `meta_ads.list_activities` records the edit. A case computes its reference numbers with the exported `shopOrders`, `shopProducts` and `adInsights` instead of copying figures, because the data moves with today's date.

`t.context.member(services, { name, locale })` sets the member's display name and language (`en`, `zh`, `pt-BR` or `de`); the defaults are "Eval Member" and no stored language. To give a case the prompt web chat sends when a member opens it for the first time, send the text of [`webIntroduction`](../apps/web/agent/lib/web-introduction.ts) for that member.

Member evals clear `AISA_API_KEY`, so the AIsa data tools are absent. Set `WAKA_EVAL_AISA=1` to keep the key from the shell for cases that need live web search or paid data. Those calls are billed to that key. Setall's per-turn limit (`WAKA_AISA_TURN_USD_LIMIT`) applies as in chat, and a batch over it stops at an approval request.

## End-to-end tests

`pnpm e2e` ([`scripts/e2e/run.mjs`](../scripts/e2e/run.mjs)) starts a disposable local stack, runs the specs in [`scripts/e2e/specs/`](../scripts/e2e/specs/) one after another in a real Chrome (Playwright), and tears the stack down. It needs no phone and no production resource, and the shared stack never calls a real model, so it can run repeatedly.

```bash
pnpm e2e                         # every spec
pnpm e2e web-model-picker --report # reload saved models and check the gateway ID for commands and ordinary replies
pnpm e2e web-chat web-slack      # specs whose file name contains the text
pnpm e2e --grep "schedule"       # tests whose name contains the text
pnpm e2e web-smoke --list        # list tests without starting the stack
```

| Flag | Effect |
| --- | --- |
| `--grep <text>` | Only tests whose name contains the text |
| `--shard <part>/<total>` | Only that part of the spec files, such as `1/4`. Together the parts cover every file once and take about as long, by the times in [`spec-seconds.json`](../scripts/e2e/spec-seconds.json). A new spec needs no entry; add or update one when a part takes much longer than the others |
| `--keep` | Keep the `waka_e2e_<run>` database for `psql` |
| `--video` | Record a webm for every page a test opens with `t.page()` |
| `--report` | Build the HTML report after the run; implies `--video` ([Reports](#reports)) |
| `--story <file>` | Organize the report by change from an author-written story file; implies `--report` ([Reports](#reports)) |
| `--headed` | Show the browser (system Chrome preferred) |
| `--bail` | Stop at the first failure |
| `--list` | List the tests and exit |

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-connector-sharing --report` to follow one account from private to shared to team and back as the member who connected it, a chosen teammate, another member and an admin, on desktop and in Chinese at 375 px. The [spec](../scripts/e2e/specs/web-connector-sharing.spec.mjs) copies its screenshots to `/tmp/openwaka-connector-sharing-screenshots/`. [Sharing tests](../apps/web/lib/api/connector-sharing.test.ts) cover the same roles across the API, direct chats, shared rooms and scheduled tasks.

Run `pnpm e2e web-connector-watch` to check the [requests offered after an account is added](integrations.md#connecting-an-account): popup and full-page sign-in, English and Chinese, desktop and 375 px, and every case that must offer nothing. [Connector tool tests](../apps/web/agent/lib/integration-tools.test.ts) cover the same offer in chat.

Run `pnpm e2e web-google-comments --report` to follow [requests in Google comments](google-comments.md) against a fake Google Drive: the switch, an answer, a change approved in web chat, and an answer reviewed before it goes into a file that outsiders can open.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-skill-submission --report` to follow a [member's skill draft](skills.md#a-members-draft) through chat: submit, return with a reason, submit again, publish on the Skills page and replace on a phone. The spec turns the default-off flag on for its team. The [review tests](../apps/web/agent/lib/skill-review.test.ts) cover the Slack and Teams cards, email and two admins deciding at once.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-doc-access --report` to follow a [request to open a Doc](architecture.md#requests-to-open-a-doc) from the closed page to the card, the answer and the opened Doc, a refusal, an address without a Doc, and the page and card on a phone. The [request tests](../apps/web/agent/lib/doc-access.test.ts) cover Slack, Teams, the phone apps, email and people who may not decide. [Service tests](../apps/web/lib/api/doc-access-requests.test.ts) cover the limits, two answers at once and live data.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-connector-tools --report` to check account permissions, search, persistence, bulk changes, member access and the Chinese phone layout. `pnpm e2e web-scheduled-approval` checks a [step a scheduled run asks about](scheduled-tasks.md#steps-a-run-asks-about) in web chat: one approval with a double click, a refusal, no answer, and **Always for this task** with the next run. [Policy tests](../apps/web/agent/lib/connector-tool-policy.test.ts) exercise verified scheduler identities, live role changes, each tool setting in a chat and in a run, and one-time approvals against disposable databases. [API tests](../apps/web/lib/api/connector-tools-api.test.ts) cover private ownership, team visibility, reset and the analytics payload.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-slack-onboarding-and-chat --report` to exercise local Slack consent, public and shared channel selection, legacy permissions, the Chinese mobile layout, live steering, queue settlement, Stop, paste and drop. The spec also copies screenshots into `/tmp/openwaka-slack-onboarding-web-chat-screenshots/`.

Run `pnpm e2e web-phone-onboarding --report` to follow both ways to start on a phone. A colleague opens the [page behind Setall's Slack invitation](integrations.md#the-tools-page-of-a-slack-invitation), connects a tool and gets the first update in their DM, and another one wants no messages. Someone [from an ad](integrations.md#the-first-steps-after-an-ad) signs in with Slack, reads a first report, gets it in Slack too, invites colleagues and goes on from Instagram to Safari. The spec turns the default-off flag on for its own web app, and checks on the shared one that the pages stay closed without it. With early access on, it follows the ad to the application and tries the addresses behind it. [Link tests](../apps/web/lib/api/tools-link.test.ts) cover failed sign-ins, removed members, used links and the opt-out.

Run `pnpm e2e web-teams-onboarding --report` to follow a new team on the setup page from connecting Microsoft Teams through a local sign-in return, the package, signed installation events, the private welcome and the Teams Store setting, with the installation step in Chinese, Portuguese and German at 390 px.

Run `pnpm e2e web-teams-sign-in --report` to follow [Continue with Microsoft Teams](auth-and-teams.md#joining-a-team-by-signing-in-with-microsoft-teams) from the button through a local Microsoft identity provider to the opened team, a file card from a Teams room, a guest and an unverified email, and to connect a Microsoft account from the profile. The [spec](../scripts/e2e/specs/web-teams-sign-in.spec.mjs) ends TLS itself with a temporary OpenSSL certificate, because Teams settings require an HTTPS origin. [Sign-in tests](../apps/web/lib/auth/teams-sign-in.test.ts) cover claims, joining, removal, seats and merging, and [merge tests](../packages/db/src/member-merge.test.ts) fail when a new table refers to a user or a membership without saying what a merge does with it.

Run `pnpm e2e web-task-summaries --report` for the Account switch on desktop and mobile. For one paid recommendation against a disposable local team, run `WAKA_REAL_TASK_SUMMARY=1 pnpm --filter @waka/web with-test-db tsx --test agent/lib/task-summary.real.test.ts` with a development Gateway key. The test verifies actual usage and balance. It does not send to a real chat workspace.

Run `pnpm e2e web-unread-automations --report`, also with `WAKA_E2E_BROWSER=firefox`, to verify that old questions do not affect the task page, list or calendar on desktop and mobile. The [scheduler tests](../apps/web/agent/lib/quiet-tasks.test.ts) exercise the original schedule with and without the summary flag, including old question state and simultaneous polls.

Run `pnpm e2e web-signed-in-devices --report` after a change to sessions, their user agent or the [signed-in devices](auth-and-teams.md#signed-in-devices) in Profile. The [spec](../scripts/e2e/specs/web-signed-in-devices.spec.mjs) signs one account in from two browsers and the native client, signs them out one by one, all at once and from chat, and checks that the other browser lands on the sign-in page, that the phone's notifications end and that no token reaches the page.

Run `pnpm e2e web-link-destinations --report` after a change to links in emails and chats, sign-in destinations or team switching. The [spec](../scripts/e2e/specs/web-link-destinations.spec.mjs) follows a link into another team, a chat sign-in link opened with the wrong account, an invitation that no longer works, a page opened before the first team exists, a cancelled Slack install, a skill used in Slack, a Slack sign-in with several teams and an example prompt clicked on the public site before signing in.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-automation-templates --report` for the [automation template walkthrough](../scripts/e2e/specs/web-automation-templates.spec.mjs). It covers public search and sign-in return, skipping connections, preserving a custom draft, rerunning setup, the editable web chat prompt and a 375px Chinese layout. A scripted model asks for details and calls `schedule_task` after the reply. A team task from web chat needs a card, and only approval creates it. It also copies the captioned shots to `/tmp/openwaka-automation-templates-screenshots/`. [Catalog checks](../apps/web/lib/automation-templates.test.ts) cover localization. [Member API tests](../apps/web/lib/api/automation-templates-api.test.ts) cover account visibility, concurrent installs, deletion, Slack verification and analytics. Run the Slack baseline separately from the browser stack so each can start Eve.

#### Live data in Docs

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-live-docs --report` for [Docs with live data](architecture.md#live-data-in-docs). The [spec](../scripts/e2e/specs/web-live-docs.spec.mjs) has two tests:

- A member asks for a site in web chat, approves the card and opens the page on desktop and at 375 px. It covers a refresh without a reload, a service that fails, the link question, sharing with sample rows, losing access, an earlier version, a restore and a deleted account. Screenshots are also copied to `/tmp/openwaka-live-docs-screenshots/`.
- A [hostile page](../scripts/e2e/exfiltration-page.mjs) with a secret row tries each known way to send it out, from the reader and PDF export. A local canary counts HTTP requests, TCP connections and UDP packets and must receive nothing. The same page without protections must reach the canary first, so a silent canary is evidence. The page must also never hold a `link`, a frame or another [blocked element](security.md#pages-with-live-data): Chromium's headless shell does not prerender or preconnect, so there a silent canary says nothing about them. Add a route when a browser gains a new way to load, navigate or connect. Run it in both browsers (leave out `WAKA_E2E_BROWSER` for Chromium). A DNS lookup alone would not reach the canary, and the spec does not run in WebKit.
- After a change to the page's first script or its policy, also run `pnpm --filter @waka/web exec tsx ../../scripts/e2e/exfiltration-check.mjs` and open the address it prints in a full Chromium browser. In about a minute it runs every route in an unprotected page, the reader and the reader without `Connection-Allowlist`, side by side. Prerender and preconnect must reach the canary from the unprotected page only, and `location-burst` from both pages without the header. The reader column must stay empty. Some Chromium builds never connect for `location-burst` behind the reader's policy. There it proves nothing about the header, so use a build that shows it in the middle column.

[Store tests](../packages/db/src/doc-data.test.ts) cover versions, the lease and erasing. [Read tests](../apps/web/lib/api/doc-data.test.ts) cover every refused account, failures and the schedule. [Chat tests](../apps/web/agent/lib/doc-live-data.test.ts) cover what the card pins.

For headless Firefox, install it with `pnpm exec playwright-core install firefox` and run `WAKA_E2E_BROWSER=firefox pnpm e2e web-billing-usage --report`. The spec covers Usage on Billing and Profile and also copies its screenshots to `/tmp/usage-parity-shots/`.

Run `pnpm e2e web-chat web-billing-usage web-stripe-pix web-slack-replies teams-messaging web-telegram web-whatsapp web-imessage --report` after a change to [requests that continue after a top-up](billing.md#requests-that-continue-after-a-top-up). Web chat pays a top-up through the fake Stripe and checks that an email sent before the stop goes out once. The chat apps share [`top-up.mjs`](../scripts/e2e/top-up.mjs), which empties the team's balance, asks, adds credits and runs the schedule. [Rule tests](../apps/web/agent/lib/stopped-requests.test.ts) and [sweep tests](../apps/web/agent/lib/continue-stopped-requests.test.ts) cover what is never saved or continued.

Chrome is found in this order: `CHROME_PATH`, Playwright's cached `chrome-headless-shell`, then system Chrome ([`browser.mjs`](../scripts/e2e/browser.mjs)). Install the headless shell with `pnpm exec playwright-core install chromium-headless-shell`. The exit code is 1 when any test fails.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-doc-domains --report` for the [Share walkthrough](../scripts/e2e/specs/web-doc-domains.spec.mjs). It exercises the disabled state, DNS record copying, certificate issuance, a live address and confirmed removal in English on desktop and Chinese at 375 px. The browser opens `status.example.test` through the local Next server with a signed-in cookie and verifies anonymous access, suspension and recovery. The real management routes use a [test preload](../scripts/e2e/fetch-redirect.mjs) that directs Vercel requests and the test TXT lookup to a loopback fixture. [Database tests](../apps/web/lib/api/doc-domains.test.ts) cover roles, uniqueness, concurrent quota checks, claim expiry and cleanup after parent deletion. The [provider tests](../apps/web/lib/api/doc-vercel.test.ts) exercise a local HTTP server and an injected TXT lookup. No real project credentials or domain are needed.

### The stack

[`stack.mjs`](../scripts/e2e/stack.mjs) builds it:

- A `waka_e2e_<run>` database on the local Postgres, migrated with `pnpm db:migrate`. `WAKA_E2E_DATABASE_URL` overrides the root `.env`'s `DATABASE_URL` as the server to use (CI sets it); both must be loopback.
- One `next dev` process for `apps/web` on a free port, with its output in `apps/web/.next-e2e`. It also hosts the Eve agent at `/eve/v1/*`. The GitHub run starts from [one build](#one-build-for-the-whole-run) instead.
- The fake services below, as servers in the runner process.
- An environment derived from the root `.env` and then overridden: only `PATH`, `HOME` and similar shell variables are inherited; keys and URLs of external services (AI Gateway, OOMOL, Stripe, Dub, Resend, PostHog, S3, Slack, Teams, Telegram, Google) are blanked or pointed at a fake; WhatsApp is configured with dummy values; `WAKA_LOCAL_BLOB_DIR` points into the run directory in place of S3. The stack refuses to start if any URL-like value is not loopback.
- `NODE_OPTIONS=--import=scripts/e2e/fetch-redirect.mjs` in the web process. It sends `fetch` calls for `api.dub.co`, `api.resend.com`, `codeload.github.com`, `api.telegram.org`, `slack.com/api`, `files.slack.com`, `hooks.slack.com` and `ai-gateway.vercel.sh` to the fakes named by `WAKA_E2E_*_ORIGIN` variables, so product code keeps its real URLs. It refuses to run with `NODE_ENV=production` or a non-local target. It answers the [suggested next message](channels.md#web-chat) request itself with no suggestion, so specs that count model calls or credits do not see it. `WAKA_E2E_NEXT_STEP=1` lets it through to the fake gateway, as `web-next-step` does. It also answers the DNS lookup of `example.com` with a public address, because some proxies give every name an address that the [check for private networks](../packages/connector-client/src/mcp.ts) refuses.

Every spec runs in the base Docker sandbox (`WAKA_E2E_BASE_SANDBOX`). Installing the Office packages on a fresh machine takes longer than specs wait for a reply, so a spec that needs them sets the variable to an empty string and waits for the install. The two kinds of sandbox use separate templates. Slack uploads a cached PDF. The Slack history test uses `#e2e earlier image` to download an earlier channel attachment and verify that `read_file` sends the image bytes to the model. Both channels write and send a workspace file and exercise reminder approval and delivery. The [Office skill checks](#office-skill-checks) run in the prepared Office environment.

#### One build for the whole run

Compiling the pages again for every server took most of the time of a full run. With `WAKA_E2E_PREBUILT=1`, as in the GitHub run, every server starts with `next start` from one build, and Eve runs as its own process. [`prebuild.mjs`](../scripts/e2e/prebuild.mjs) makes the build in `apps/web/.next-e2e-built`; make it again after a change to the app. [`one-build.mjs`](../scripts/e2e/one-build.mjs) gives each server its copy.

- It is a development build, so test sign-in and the fake services work as in `next dev`. Next's `experimental.allowDevelopmentBuild` makes that possible. If a Next update breaks it, leave out `WAKA_E2E_PREBUILT`; the comment in [`e2e.yml`](../.github/workflows/e2e.yml) lists what to remove there.
- Next writes `NEXT_PUBLIC_*` values into the build, but each server has its own. The build holds a placeholder for each, listed in `PLACEHOLDERS`. A server that sets one without a placeholder does not start, and the error says what to add.
- A test that needs `next dev` says so with `{ nextDev: true }` and gets a stack of its own. The two tests of the 404 page do: the build has no list of the languages, so an unknown address opens Next's own 404 page.

Output goes to `.e2e/<run>/` (git-ignored): `logs/<process>.log`, `summary.json`, `blobs/`, and one numbered directory per test with screenshots, `shots.json` and videos. A failing test gets a screenshot of each page it opened.

`pnpm e2e web-manual` exercises the interactive manual through the Web composer and signed Slack events. It uses two organizations, distinct personal/team resources and an isolated connection-table failure. `web-follow-up` checks the manual is absent during a scheduled run.

`pnpm e2e web-next-step --report` follows the [suggested next message](channels.md#web-chat): Tab in the box and after a click elsewhere, Escape, typing and a file, a late or failed answer, Stop, an approval card, a reload, a tap at 375 px in English and Chinese, the team's charges and the admin's switch.

`pnpm e2e web-skill-directory --report` checks the preview Skills page for an admin and a member, including a switched-off skill, a pending submission and same-name files from different sources. Run `web-my-skill-drafts` to check an author’s pending files, a published skill with the same name and a replacement arriving during a read. It also checks first publication and a same-name update on return to the list with no dialog open. It holds a response until the author leaves for My preferences, then checks that reopening a published skill waits for fresh text. Run `web-skills-showcase` for the original gallery.

`pnpm e2e web-managed-skill-overview --report` checks a built-in skill in the preview. It covers unsent examples, member downloads, direct file links, admin copies, disabled and same-name skills, a phone and the original view outside the preview.

`pnpm e2e web-team-skill-overview --report` checks the instructions and source files of a published team skill. It covers an unsent command in a new tab while another chat holds a draft, read-only source files, phone layout, switching files, keyboard focus after canceling a discard, delayed saves, conflicts, direct links, disabling and deleting a skill, and the original sidebar outside the preview.

Run `pnpm e2e web-plugins.spec web-team-skill-overview --report` to check empty GitHub and ZIP sources, service notices on a phone, collapsed choices and the member instructions for suggesting a change.

`pnpm e2e web-plugin-skill-overview --report` checks that same-name plugin skills open separate commands and that a long command matches the catalog. It covers a member's draft, phone layout, service status, disabled plugins, missing installations and the preview flag.

`pnpm e2e web-plugin-details web-connector-watch --report` checks the separate Gmail alert drafts in plugin preview, opening a complaint draft in a new tab with two inboxes and existing chat history, and the existing suggestions after connecting an account. Opening an example sends no message and creates no automation.

`pnpm e2e web-plugin --report` checks that two skills sharing an ad platform have one account row without combining social and advertising accounts. It also checks the preview-only directory and its original links, separate connections with the same name, empty search and first account on a phone. It checks that a copied recommendation opens without email, members see only their own available accounts, a member can open the built-in client report from Google Ads without treating Facebook as Meta Ads, skills match explicit app declarations, and an example leaves an existing draft intact. It follows [plugin management](skills.md#plugin-management-in-integrations) against fake GitHub responses: a ZIP and a repository from preview to update and uninstall, and the [recommended plugins](skills.md#recommended-plugins) with search, a limited GitHub, the pinned install, a newer checked version and a member's request, on desktop and phone, in both themes and four languages. The uninstall case checks a separate connection, a private task, a failed confirmation and task and goal links after the list refreshes. The [route tests](../apps/web/lib/api/plugin-list-routes.test.ts) cover the pinned commit, roles and other teams.

`pnpm e2e web-plugins.spec --report` also checks the Box registration guide on desktop and mobile. It switches sign-in methods and service domains without starting authorization.

`pnpm e2e web-plugin-login` checks that only new tools are marked after cancellation, automatic OAuth renewal and a rejected save, adds two tools to three already allowed, verifies all five after reopening, resets only the search results and checks stale changes and confirmation before turning off the service.

`pnpm e2e web-ads` drives [AIsa Ads](integrations.md#aisa-ads) in web chat against a fake of the AIsa Ads API inside the spec: another team's ad connection is refused without a card, and a new campaign waits for the requester's approval card, then is created paused with the spend confirmation header.

`pnpm e2e web-plaid` drives [bank accounts](integrations.md#bank-accounts-plaid) against [fake-plaid.mjs](../scripts/e2e/fake-plaid.mjs): a member connects a bank from chat after reading where the data goes, asks for the balance and transactions, signs in again after the bank's sign-in expired, and disconnects it, which removes it at Plaid.

`pnpm e2e web-unified-integrations` checks the [Integrations page](integrations.md#integration-tools) against fakes of the app catalog and AIsa: the AIsa card, one card per platform, search and the Connected count, tool permissions of an ad account, a social account and an MCP server for an admin and a member, an MCP server that stops answering, connecting and disconnecting, and the phone layout in Chinese.

`pnpm e2e web-social` drives [AIsa Social](integrations.md#aisa-social) in web chat against a fake of the AIsa Social API inside the spec: a post to another team's account is refused without a card, a scheduled post to two accounts waits for the requester's card with the accounts, text, media links, time and time zone, and price, then is sent for the team's profile with that price as its cap, and a connect request shows a connect button that opens the platform's page under the team's profile, then carries the turn on by itself once the account is approved, even with that tab closed.

### Fakes

| Fake | File | Stands in for | How a spec uses it |
| --- | --- | --- | --- |
| Email inbox | [`fake-email.mjs`](../scripts/e2e/fake-email.mjs) | Resend | `t.mail.messages`; `t.signIn()` and `t.latestSignInCode()` read sign-in codes from it |
| Connector | [`fake-connector.mjs`](../scripts/e2e/fake-connector.mjs) | OOMOL catalog and project API | `t.connector`; one `e2e_shop` service with a read and a destructive action, every execution recorded |
| MCP server | [`fake-mcp.mjs`](../scripts/e2e/fake-mcp.mjs) | A custom team MCP server | `t.mcp`; bearer-token and OAuth endpoints, tools `lookup_order`, `cancel_order`, `order_photo`, every call recorded |
| GitHub archives | [`fake-github.mjs`](../scripts/e2e/fake-github.mjs) | `codeload.github.com` | `t.github.repo(owner, repo, ref, files)` registers a public repo for skill imports, `t.github.revision(repository, ref, commit, files)` a commit for the API. `t.github.rest` records API requests and can answer them with 429 |
| OTLP collector | [`fake-otlp.mjs`](../scripts/e2e/fake-otlp.mjs) | The OpenTelemetry backend | `t.otel` returns the spans, metrics and logs the web process exported |
| Dub | [`fake-dub.mjs`](../scripts/e2e/fake-dub.mjs) | Dub lead tracking | `t.dub.leads` contains the real Node SDK payloads. The referral spec intercepts the CDN script in the browser. |
| PostHog | [`fake-posthog.mjs`](../scripts/e2e/fake-posthog.mjs) | PostHog ingestion | `t.posthog` returns captured events and requests |
| Stripe | [`fake-stripe.mjs`](../scripts/e2e/fake-stripe.mjs) | Stripe API and Checkout, with signed webhooks | Started only when a test is registered with `{ stripe: true }`; `t.stack.stripe` |

Fakes that need a model reply or a channel API live inside the spec that uses them: a small HTTP server standing in for the AI Gateway (`/language-model` and the model catalog), the Slack Web API, the Telegram Bot API or the WhatsApp Graph API. The spec starts its own web (and Eve) pointed at it with `t.stack.startWeb(name, env, { cleanEnv: true })` or an Eve alone with `t.stack.startEve(name, env)`, setting `WAKA_E2E_GATEWAY_ORIGIN`, `WAKA_E2E_SLACK_ORIGIN`, `WAKA_E2E_TELEGRAM_ORIGIN` or `WHATSAPP_API_URL`. See [`web-chat.spec.mjs`](../scripts/e2e/specs/web-chat.spec.mjs), [`web-slack.spec.mjs`](../scripts/e2e/specs/web-slack.spec.mjs), [`web-telegram.spec.mjs`](../scripts/e2e/specs/web-telegram.spec.mjs) and [`web-whatsapp.spec.mjs`](../scripts/e2e/specs/web-whatsapp.spec.mjs). The first start of a web with a new name adds its `.next-e2e-<name>` type paths to [`apps/web/tsconfig.json`](../apps/web/tsconfig.json); commit them with the spec. Otherwise the change lands mid-run on a fresh checkout and a running Eve rebuilds, losing in-memory caches such as the Slack sender lookup.

### Forcing tool paths with the fake model

A fake model is a function from the prompt to a streamed response, so a test can make the agent call exactly the tool it wants to cover. Convention: put a marker such as `#e2e schedule` in the message the test sends, and have the fake return a `tool-call` part when it sees the marker and the call is not yet in the prompt, then plain text once the tool result is in. `web-slack.spec.mjs` does this to force `schedule_task`; `web-chat.spec.mjs` keys off phrases such as `Cancel order stock-17` to drive the MCP search and call tools; `whatsapp-eve.mjs --fake-model` uses `#e2e send-file` to force `write_file` then `send_file` ([`count-model-calls.mjs`](../scripts/e2e/count-model-calls.mjs)).

### Writing a spec

A spec is `scripts/e2e/specs/<name>.spec.mjs`; the runner imports every `*.spec.mjs` and runs tests in registration order. Tests share one stack, so each creates its own data and does not depend on order.

```js
import { test } from "../harness.mjs";

test("web: a member sees the team name", async (t) => {
  const admin = await t.user("Ada");
  const team = await t.team(admin, "Acme");
  const member = await t.member(admin, team, "Bo");
  const page = await t.page(member);
  await page.goto("/chat");
  await t.screenshot(page, "chat", { caption: "A member opens chat in the Acme team" });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 120_000 });
```

[`harness.mjs`](../scripts/e2e/harness.mjs) gives the test context `t`:

| Helper | Purpose |
| --- | --- |
| `t.user(name)`, `t.team(user, name)`, `t.member(admin, team, name, { role })` | Sign in through the email-code API, create an explicit fixture team, and invite and accept a member. For browser sign-up, `t.signInInBrowser(page)` follows the regular post-sign-in flow and creates a separate team for a self-registered account. |
| `t.page(user, { locale, viewport, touch, userAgent, headers })` | A browser page already signed in (`null` for a visitor); closed after the test. Page actions and waits time out after 60 seconds by default. A request a route handler sends with `route.fetch()` is sent again if the server drops the connection. `page.errors` collects page errors, `console.error` and 5xx responses |
| `t.signInInBrowser(page)` | Sign in through the `/login` form |
| `t.screenshot(page, name, { caption, locator })` | Numbered screenshot with a caption for the report |
| `t.api(user, path, opts)`, `t.request(path, opts)` | HTTP calls with or without a user's cookie; `api` throws on non-2xx |
| `t.query(sql, params)` | SQL against the run's database |
| `t.storedFiles(orgId)` | Workspace files stored for an organization |
| `t.waitFor(fn, { timeout, message })` | Poll until `fn` returns a truthy value |
| `t.stack` | `startWeb`, `startEve`, `env`, `webUrl`, `db` |

`test(name, fn, opts)` takes `timeout` (default 90 s) and the stack switches `billing`, `stripe` and `oneTimeTopUps`. Write assertions on database rows and fake-service records as well as on the page.

A page created without `appearance` has the default narrow sidebar. Pass `appearance: "sidebar=wide"` for a case about the wide one.

The product's name changed from Waka to Setall in steps, and specs kept waiting for the old one. For a text with the name in it, read `copy.en.<key>` from [`copy.mjs`](../scripts/e2e/copy.mjs), which has the console's own dictionary, or `load()` the file that writes it. A [script test](../scripts/e2e/e2e.test.mjs) on every code PR fails when a spec looks for a text that the app has only under the other name.

### GitHub workflow

[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs production dependency audit, lint, typecheck, Knip and eval discovery alongside four test shards and the [parallel offline baselines](#parallel-offline-ci) on code PRs and pushes to `main`. Each shard and baseline job uses a local Postgres 16 service and disposable test databases. Run one shard locally with `node scripts/run-tests-shard.mjs 1/4`. PRs changing only root Markdown files, `docs/` or `LICENSE` run the fast guard tests and Gitleaks. The `ci-pass` check requires all database jobs to be skipped for those PRs and successful otherwise.

After green push CI on `main`, [the release workflow](../.github/workflows/release.yml) publishes an annotated UTC date tag (`vYYYY.MM.DD-N`) and a GitHub Release with generated notes for the tested commit. Rerunning the workflow can finish an interrupted publication. Manual dispatch releases the selected `main` revision. The workflow then [applies the firewall rate limits](auth-and-teams.md#rate-limiting-and-bot-protection).

[`.github/workflows/e2e.yml`](../.github/workflows/e2e.yml) runs `pnpm e2e` in ten parallel parts on `main` every day at 08:07 UTC, and on manual dispatch (`workflow_dispatch`), with no secrets and no root `.env`: a Postgres 16 service, `WAKA_E2E_DATABASE_URL` pointing at it, Playwright's headless shell and [one build for the whole run](#one-build-for-the-whole-run). Each part uploads its `.e2e/` as an artifact (7 days) when it fails or is cancelled.

[`.github/workflows/docker.yml`](../.github/workflows/docker.yml) runs on PRs that change the `Dockerfile`, `docker/`, the lockfile or [`sandbox.ts`](../apps/web/agent/sandbox.ts), and on manual dispatch. It builds the image, starts the [Docker Compose stack](../docker/README.md) with no secrets and runs [`docker/smoke.mjs --account`](../docker/smoke.mjs): the app and the agent answer, an account signs up, an uploaded file comes back from storage, and the sandbox template built from Eve's real image has its packages. No model is called.

## Reports

`pnpm e2e <specs> --report` (which implies `--video`) writes two files in `.e2e/<run>/` with [`report.mjs`](../scripts/e2e/report.mjs):

- `report.html` references the screenshots and videos next to it.
- `report.standalone.html` embeds them as base64, so it is one file that opens offline. Above about 50 MB the videos are linked instead of embedded, and above that the screenshots too; a note at the top of the report says so.

The report starts with the branch, commit, time, specs and pass and fail counts, then one section per test: status, duration, screenshots with their captions in the order taken, a recording of each page, and the failure message with page errors. Captions come from `t.screenshot(page, name, { caption })`.

With `--story <file>` (which implies `--report`), the report tells the changes instead of listing tests. The file is a small Markdown subset written for a non-engineer reader:

```md
# PR #13 控制台修复
一两句总述：这次解决了什么。

## 网页聊天发送失败，打的字会丢
**原来**：用户碰到了什么。
**改了什么**：一两句，不写代码细节。
**现在**：看截图要注意什么。
用例：web chat streams replies
截图：send-
```

The title and summary go at the top; each `##` section becomes a block with its paragraphs (blank lines separate them; `**bold**` is kept), then the screenshots of the tests whose name contains a `用例：` line (case-insensitive; repeat the line for several tests), with their recordings collapsed. `截图：` (optional, comma-separated) keeps only screenshots whose name starts with one of the prefixes, for a test that covers several changes. A `用例：` line that matches no test is flagged in the block and printed as a warning. Tests no section uses are listed in a collapsed "其他用例" section at the end. Without `--story` the report is as described above.

Build a report for an existing run directory, including one from another worktree:

```bash
node scripts/e2e/report.mjs .e2e/<run> [--story demo.md]
```

Maintainers publish a report as a Vercel preview with [`publish-report.mjs`](../scripts/e2e/publish-report.mjs). Contributors without access to the preview project attach screenshots from the report to the PR instead.

```bash
node scripts/e2e/publish-report.mjs .e2e/<run> --pr <number>
```

Set `VERCEL_REPORT_ORG_ID` and `VERCEL_REPORT_PROJECT_ID` for the preview project. Set `VERCEL_REPORT_SCOPE` to pass an explicit scope to the Vercel CLI. The script deploys `report.standalone.html` and prints its URL as JSON. With `--pr`, it uses `gh` to comment on the PR with the link, branch, commit and counts. Sign in to the Vercel CLI with access to the preview project before running the command. Preview access follows the project's deployment protection settings.

A change to frontend behavior gets a report from the specs that cover it, published and linked on its PR; republish after a rebase or a later fix.

## Office skill checks

In a prepared Docker or Vercel workspace with the repository's `skills/` and `scripts/e2e/` directories, run `python3 scripts/e2e/office-skills.py`. The test creates temporary documents, edits and reopens them, checks calculated spreadsheet values, Word revisions and comments, native slide charts and themes, PDF form values, and English and Chinese OCR. It runs offline. Chat delivery uses the channel checks below.

## WhatsApp and Eve check

[`scripts/e2e/whatsapp-eve.mjs`](../scripts/e2e/whatsapp-eve.mjs) checks the WhatsApp channel and the Eve agent together, with a real model and everything else local:

```bash
node scripts/e2e/whatsapp-eve.mjs               # real model through the AI Gateway
node scripts/e2e/whatsapp-eve.mjs --fake-model  # local fake model, file delivery and agent trace search export
```

The fake-model run also checks the Gateway model ID for `!fast`, `!deep` and the next ordinary messages.

It creates a `waka_e2e_eve_*` database, starts a mock Meta Graph API and `next dev` in `apps/web`, seeds a team with a member linked to a Brazilian number, and signs Cloud API webhooks as Meta would. The real-model run needs `AI_GATEWAY_API_KEY` in the environment or `apps/web/.env.local`; `WAKA_E2E_MODEL` overrides the model (default `anthropic/claude-haiku-5.5`). Checks:

| Check | Expected |
| --- | --- |
| Verification handshake | `hub.challenge` is echoed; a wrong verify token gets 403; a bad signature gets 401 |
| Linked member's text | Exactly one Eve turn and one reply on the Graph API, produced by the model |
| Unlinked sender | One sign-in and link reply, no model call |
| Same webhook delivered twice | One turn, one reply, one turn's worth of model calls |
| Two texts that arrive together | Each text is answered, in one reply or two; no more than one reply per text |
| With `--fake-model` | `#e2e send-file` makes the agent write `outputs/report.txt` and send it as a document. The local OTLP collector receives the hosted search query and sources and excludes chat and file content. `#e2e delete-doc` checks that a public Doc survives until the requester approves the link warning and becomes inaccessible afterwards. |
| Spend | Total reported model cost under $1 |

It prints `PASS` or `FAIL` and exits 1 on failure (2 when the key is missing). On failure it keeps the temporary directory with `web.log` and `model-calls.jsonl`. Model calls are counted by [`count-model-calls.mjs`](../scripts/e2e/count-model-calls.mjs), a `node --import` preload for the web process.

Real-model output varies, so the assertions are loose. Turn anything the check finds into a deterministic test.

Run `WAKA_E2E_BROWSER=firefox pnpm e2e web-telegram web-imessage web-whatsapp-deploy` to check that a private message sent before linking reaches the fake model and gets a reply as soon as linking succeeds.

## iMessage checks

`pnpm e2e web-imessage` runs the channel against a fake Linq API and AI Gateway: linking with a code and YES, a second message that steers a pending reply, a photo, a sent file, a typed approval, a scheduled delivery and unlinking. It also links a member and answers on Photon shared lines, against a fake Photon API. There is no real-model script like the WhatsApp one. `pnpm test` covers the channel with these files:

| File | Covers |
| --- | --- |
| [`imessage.test.ts`](../packages/db/src/imessage.test.ts), [`imessage-binding.test.ts`](../packages/db/src/imessage-binding.test.ts) | Code format and parsing, handle normalization, linking after the sender confirms, moves, expiry, two senders using one code at once, the history purge on unlink and move |
| [`imessage-intake.test.ts`](../apps/web/agent/lib/imessage-intake.test.ts) | Group chats, the once-an-hour reply to strangers, YES and NO, the wrong-code limit, several messages at once, a tool call after the number was unlinked |
| [`imessage-channel.test.ts`](../apps/web/agent/lib/imessage-channel.test.ts) | Signed webhooks against a local stand-in for the Linq API: 503 when unconfigured, 401 for a bad signature, a link and then a turn as the member, two messages at once, a received file, a sign-in link as text and how it ended |
| [`imessage-photon-channel.test.ts`](../apps/web/agent/lib/imessage-photon-channel.test.ts) | Photon webhooks against a local stand-in for its API: 503 and `provider_conflict` with both providers set, 401 for unsigned, forged, stale and mismatched webhooks, messages in groups, over SMS or RCS, on other platforms and of another project ignored, a link and turns, two messages at once, files in both directions, sends to a stored thread, a failed delivery logged, and the health probe |
| [`imessage-scheduled.test.ts`](../apps/web/agent/lib/imessage-scheduled.test.ts) | Scheduling from an iMessage chat, and delivery only to a chat that is still linked |
| [`imessage-binding.test.ts`](../apps/web/lib/api/imessage-binding.test.ts) | The Chat apps API for the caller's own link |

A live check needs a development Linq line and its `LINQ_*` variables in the root `.env`. Create a webhook subscription that reaches the local app over HTTPS, such as through a tunnel, and use its secret. `linq webhooks listen --forward-to` does not work on its own: it signs each event again with a secret it does not show, so the app answers 401.

A live Photon check needs a development Photon project, its `PHOTON_*` variables in the root `.env` and a webhook that reaches the local app over HTTPS, such as a tunnel. A development server never starts scheduled tasks by itself; start the due ones with `curl -X POST http://localhost:3000/eve/v1/dev/schedules/reminders`. Photon on shared lines has been checked live. A dedicated Photon line has run only against the stand-ins above.

## Email checks

[`email-channel.test.ts`](../apps/web/agent/lib/email-channel.test.ts) runs signed webhooks against a local stand-in for the Resend API: DMARC, held mail, competing confirmations, expiry, loops, duplicates, the sender's team, thread isolation, attachments, and approvals by email and on the web. [`email-approval-view.test.tsx`](../apps/web/components/email-approval-view.test.tsx) covers the states of the approval page. [`email-dkim.test.ts`](../apps/web/agent/lib/email-dkim.test.ts) verifies locally signed MIME against a test DNS resolver. `pnpm e2e web-email-channel` opens Chat apps, tests a failed submission and retry, and sends signed mail through Eve to approve and deny a tool call from the browser. Use the [prebuilt stack](#one-build-for-the-whole-run) to exercise the bundled Next handlers and a separate Eve process. The [runtime guard](../apps/web/lib/api/eve-runtime.test.ts) checks imports outside the agent.

## Verification levels

| Level | Answers | How |
| --- | --- | --- |
| 1. Unit and integration | Logic, SQL, locks, constraints, types | `pnpm lint`, `pnpm typecheck`, `pnpm test` |
| 2. End-to-end, fakes | Web, auth, channels and the agent working together, with tool paths forced by `#e2e` scripts | `pnpm e2e <spec>` |
| 3. Real service | Whether our client matches what the provider really returns | [Real-service tests](#real-service-tests) |
| 4. WhatsApp and Eve, real model | A webhook to a model-written reply on the real agent | `node scripts/e2e/whatsapp-eve.mjs` |
| 5. Real account or phone | What no fake knows: a real WhatsApp number, how messages render, provider quotas | The owner, from a checklist you write |

What a change needs before review:

| Change | Required | Also |
| --- | --- | --- |
| Web pages, database, permissions, deployment | 1, 2 | A change demo from the covering specs for frontend behavior ([Reports](#reports)) |
| Channels, turns, locks, scheduled tasks, file delivery | 1, 2 with the tool path forced by an `#e2e` script | 4 for WhatsApp; 5 for real-number behavior |
| Prompt, tool descriptions or result shapes, turn context, history replay, attachments sent to the model, model or route | 1, 2 | 4 to see the model use the change |
| Calls to or parsing of an external API (OOMOL, S3, Stripe, MCP and its OAuth, the AI Gateway) | 1, 2 with the fake returning the real response shape, and 3 for that service | |
| Dependency upgrades, especially the AI SDK, Eve or a model provider package | 1, 2 | 4 |

Rules:

- Every behavior change lands with a deterministic test: a unit or integration test, or an e2e spec with the fake model that uses an `#e2e` script to force the tool path.
- A real-model or real-service run never replaces a deterministic test. Real output varies and a failure does not say whether the code or the service is at fault.
- Give real checks product-shaped input: the languages, sizes and defaults real users produce, not a short English sample.
- Turn each finding from levels 3 to 5 into a level 1 or 2 test before merging.
- Real-phone checks are done by the owner. Give them a short checklist of what to send and what should happen.
- Run `pnpm typecheck` and `pnpm test` on the final code before opening a PR and again after each push that changes code. List each level you ran, with its command and result, in the PR's Validation section, and explain any required level you skipped.

The Web Chat streaming and approvals spec uses a local OTLP agent trace endpoint to verify the agent/model/tool hierarchy, opt-in full content capture and workspace dimensions.

## Turn a failure into a check

When you fix a failure, stop the next one as early as you can. Use the first of these that can catch it:

1. A type, lint rule, database constraint or CI script. It covers code that is not written yet.
2. A unit or integration test, or an offline eval. It runs on every code PR.
3. An `#e2e` spec. It runs [once a day on `main`](#github-workflow), after the merge, so do not leave a rule there if level 2 can hold it.
4. A line in a guide or a review checklist, only for what a machine cannot judge.

If the same kind of failure comes back in another place, replace the single test with a check for the whole kind. Add a row below only when the rule applies beyond the code that failed.

| What went wrong | Rule | What checks it |
| --- | --- | --- |
| The system prompt or tool list changed during a conversation, so the model read the whole history again at full price ([#290](https://github.com/setall-ai/setall/pull/290)) | Append what varies to the turn | [`shared-prompt.test.ts`](../apps/web/agent/lib/shared-prompt.test.ts) |
| Postgres closed an idle connection and the process ended ([#313](https://github.com/setall-ai/setall/pull/313), [#320](https://github.com/setall-ai/setall/pull/320)) | Use the app's pool, or give a new pool an error listener | A [lint rule](../apps/web/eslint.config.mjs) for `createPostgresState({ url })`. Other pools: review |
| New test files did not run unless someone listed them, and the list conflicted between branches ([#333](https://github.com/setall-ai/setall/pull/333)) | Find files by pattern. Do not keep lists by hand | The `test` scripts and [`run-tests-shard.test.mjs`](../scripts/run-tests-shard.test.mjs) |
| Near-equal spacing and font sizes sat side by side ([#307](https://github.com/setall-ai/setall/pull/307)) | Use the scales in [`DESIGN.md`](../DESIGN.md) | The `waka/console-scale` lint rule, except for the files listed in it |
| An old approval card overwrote a newer edit ([#270](https://github.com/setall-ai/setall/pull/270)) | Pin the reviewed values with [`reviewed-change.ts`](../apps/web/agent/lib/reviewed-change.ts) | A test per tool, such as [`workspace-instructions-tool.test.ts`](../apps/web/agent/lib/workspace-instructions-tool.test.ts) |
| Approval cards showed an internal ID, or did not say what would change ([#337](https://github.com/setall-ai/setall/pull/337), [#340](https://github.com/setall-ai/setall/pull/340)) | Name the object and the change in the approver's language | A test per tool. A new tool needs its own |
| Goals and follow-ups answered in the wrong language, and a later change broke the fix ([#336](https://github.com/setall-ai/setall/pull/336), [#339](https://github.com/setall-ai/setall/pull/339), [#341](https://github.com/setall-ai/setall/pull/341)) | A run that continues a chat keeps that chat's language. Test with and without a team reply language | [`web-scheduled.test.ts`](../apps/web/agent/lib/web-scheduled.test.ts), [`scheduled-session.test.ts`](../apps/web/agent/lib/scheduled-session.test.ts) |
| Slack refused calls that worked in the test workspace, because it limits apps outside its Marketplace ([#372](https://github.com/setall-ai/setall/pull/372)) | For a new Slack method, look up its limits for unlisted apps and test the refusal | [`slack-unlisted.test.ts`](../apps/web/agent/lib/slack-unlisted.test.ts), [`slack-search.test.ts`](../apps/web/agent/lib/slack-search.test.ts). New methods: review |
| A provider's rate limit was reported as lost access ([#346](https://github.com/setall-ai/setall/pull/346)) | Tell "could not check" from "not allowed", and test the rate-limited reply | [`chat-audience.test.ts`](../apps/web/agent/lib/chat-audience.test.ts) |
| Cost was counted twice in metrics, or not at all after a stop ([#342](https://github.com/setall-ai/setall/pull/342), [#343](https://github.com/setall-ai/setall/pull/343)) | Count spend once, where it happens, even when nobody waits for the answer | [`event-metrics.test.ts`](../apps/web/lib/event-metrics.test.ts), [`turn-credits.test.ts`](../apps/web/agent/lib/turn-credits.test.ts) |
| A provider retired a tool, and a skill's script reported zero results ([#325](https://github.com/setall-ai/setall/pull/325)) | Warn when a result cannot be read. Never count it as zero | [`test_social_trend_radar.py`](../scripts/test_social_trend_radar.py) for one of the two skills. Maintainers check once a day, outside this repository, that the tools named in `skills/` still exist |
| A Slack reconnect link could replace the connected workspace and delete its channel settings, and the fix had to be repeated in every link ([#376](https://github.com/setall-ai/setall/pull/376)) | Put a safety check in the route that every link goes through, not in the links | [`slack-connection.test.ts`](../apps/web/lib/api/slack-connection.test.ts), [`chat-app-connect.test.ts`](../apps/web/agent/lib/chat-app-connect.test.ts) |
| A second tap on a sign-in button started another sign-in and broke the first one ([#268](https://github.com/setall-ai/setall/pull/268), [#354](https://github.com/setall-ai/setall/pull/354)) | Disable a button that starts something once on the first press | E2e specs, daily: `auth-social-tap`, `web-chat-connector-account` |
| Tests failed on slow machines ([#275](https://github.com/setall-ai/setall/pull/275), [#312](https://github.com/setall-ai/setall/pull/312)) | Wait for the state itself, not for a time or an assumed order | Review |
| Tests passed, but the agent could not be deployed: a tool that Eve bundles as a workflow imported a file that led to the database client | A file that a `"use workflow"` tool imports reaches no Node builtin and no `@waka/db` | [`workflow-bundle.test.mjs`](../scripts/workflow-bundle.test.mjs) |
| Two e2e specs still expected the old behavior after it changed ([#374](https://github.com/setall-ai/setall/pull/374)) | Run the specs that cover the changed behavior before merging | The daily e2e run, after the merge. Before it: review |
| Texts changed the product's name, and five e2e cases still waited for the old one ([#810](https://github.com/setall-ai/setall/pull/810), [#826](https://github.com/setall-ai/setall/pull/826), [#832](https://github.com/setall-ai/setall/pull/832)) | Read a text with the name in it [from the app](#writing-a-spec) | [`e2e.test.mjs`](../scripts/e2e/e2e.test.mjs) |
| A click on a suggested question withdrew the person's own open approval, because a queued message was taken to wait for it ([#749](https://github.com/setall-ai/setall/pull/749)) | Eve ends a request when the person it waits for sends any message. Before sending one for them, check that nothing waits for them | [`slack-next-step.test.ts`](../apps/web/agent/lib/slack-next-step.test.ts) for buttons, [`slack-form.test.ts`](../apps/web/agent/lib/slack-form.test.ts) for forms. Other senders: review |

**Testing credits.** To test a credit limit or alert, use a test deployment and set a test team's balance just above the line, then send one short message. The charge has to cross the line: a balance already below it does not start an automatic top-up. Credits taken back through the platform API restart the 70% and 90% alerts from what is left. Do not spend real credits to get there, and do not run paid checks against production.
