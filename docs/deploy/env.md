# Environment variables

Every variable the code reads. The list is built from the source, not from [`.env.example`](../../.env.example).

- **Required** is one of: `Vercel` (the deployment fails or a feature is unusable without it; Vercel integrations supply most of these), `Local` (needed for local development), or `Optional`. The [Docker Compose stack](../../docker/README.md#configuration) reads the same variables from `docker/.env` and supplies the database, auth secret and storage values itself.
- Unless a row says otherwise, a value that is unset or whitespace-only counts as unset.
- Locally, `pnpm dev`, `pnpm build`, `pnpm start`, and `pnpm db:migrate` load the repository-root `.env` through [with-root-env.mjs](../../scripts/with-root-env.mjs). Variables already in the process environment win. `pnpm dev:all` creates `.env` from `.env.example` with a random `BETTER_AUTH_SECRET` when it is missing.
- `pnpm check:deploy-env` checks for `DATABASE_URL`. On Vercel it also checks for `DATABASE_URL_UNPOOLED` and the workspace bucket, region and role. The Vercel build runs this check automatically. The output lists key names only.

See [Self-host on Vercel](self-host-on-vercel.md) for the setup steps that use these variables.

## Development and production instances

- Every external service (Neon database, S3 bucket, Resend, Meta/WhatsApp app, Telegram bot, Linq line or Photon project, Slack app, APNs key, Stripe, Dub, PostHog, OOMOL, OAuth apps) has a separate development instance. Local `.env` files use development instances only.
- Never copy a production value into a local `.env`. Automated tests and `pnpm e2e` refuse non-local databases and run against local fakes (see [Local development and tests](#local-development-and-tests)).
- Telegram keeps one webhook per bot, so each environment needs its own bot.
- Preview deployments use a separate Neon branch. The build ([vercel-build.mjs](../../scripts/vercel-build.mjs)) checks the environment and migrates only when `VERCEL_ENV` is `production` or `preview`, and for `preview` it requires `WAKA_PRODUCTION_DB_ENDPOINT` (the production Neon endpoint ID) and exits before migrating when it is missing or when `DATABASE_URL` or `DATABASE_URL_UNPOOLED` contains that endpoint ID. Give Preview its own provider credentials as well.

## Database

| Variable | Required | What it does |
| --- | --- | --- |
| `DATABASE_URL` | Vercel, Local | Application database URL. On Vercel, the Neon integration injects the pooled URL. Also the source of the derived secrets below (HKDF over the URL's username, password and database name) and the Postgres URL for the WhatsApp and web chat state. Locally, any PostgreSQL 16+ URL with a password, such as `postgresql://waka:waka@localhost:5432/waka`. |
| `DATABASE_URL_UNPOOLED` | Vercel | The Neon direct URL for the build's `pnpm db:migrate`. The migrator holds a session advisory lock on this connection. Local migrations fall back to `DATABASE_URL`. |
| `WAKA_PRODUCTION_DB_ENDPOINT` | Vercel (Preview only) | Production Neon endpoint ID. The Preview build refuses to run without it, or when either database URL contains it. Not read in Production or locally. |

## Auth and email

| Variable | Required | What it does |
| --- | --- | --- |
| `BETTER_AUTH_URL` | Optional | Public origin of the app. Used for OAuth callbacks, webhook and chat reply links, and [search metadata](../observability.md#search-metadata). When unset, Production uses `VERCEL_PROJECT_PRODUCTION_URL` and Preview uses `VERCEL_BRANCH_URL`, with `VERCEL_URL` as a fallback. Without a configured origin, auth defaults to `http://localhost:$PORT` (port 3000 by default) and search metadata defaults to `https://openwaka.com`. Set the origin at build time for prerendered pages. Set it locally to a public HTTPS origin when a development Meta, Slack or Telegram app must reach the local server. |
| `WAKA_PREVIOUS_APP_HOSTS` | Optional | Comma-separated hosts the app used before `BETTER_AUTH_URL` changed, such as `old.example.com,www.old.example.com`. Keep them on the same deployment. [Pages opened there redirect](../../apps/web/lib/previous-hosts.ts) to the same path on the current origin. `/api`, `/eve`, `/oauth` and `/.well-known` addresses, and every request other than GET and HEAD, are still answered on the old host, because webhook senders and connected apps may not follow a redirect. The Slack install and sign-in callbacks, and file and site links someone clicks, open in a browser and move too. Do not add a redirect for the whole domain at the host or proxy. See [changing the app domain](#changing-the-app-domain). |
| `WAKA_OAUTH_CALLBACK_ORIGIN` | Optional | For a [domain change](#changing-the-app-domain) before your Slack app and connector OAuth apps have the new callback addresses: the old origin, such as `https://old.example.com`. Setall keeps giving Slack and [connected services](../integrations.md) the callbacks on that origin, and the old host passes the browser on. List its host in `WAKA_PREVIOUS_APP_HOSTS`. Google, Microsoft, Apple and Teams use `BETTER_AUTH_URL`. Remove it once every app has the new callbacks. |
| `WAKA_PARTNER_APPLICATION_URL` | Optional | The [partner page](../../apps/web/app/(landing)/[locale]/experts/page.tsx) links to the [Setall channel](https://partners.dub.co/openwaka/channel) by default. To override it, supply an HTTPS program URL on `partners.dub.co` at build time. An explicitly empty or invalid value hides the route, navigation and sitemap entries. |
| `WAKA_DEMO_BOOKING_URL` | Optional | A host's public booking page for the 30-minute live demo, at any HTTPS address such as `https://cal.com/<name>/demo`. [The homepage](../../apps/web/components/landing/landing-view.tsx) hides live demos when it is missing or not HTTPS. Rebuild after changing it. |
| `WAKA_DEMO_BOOKING_EAST_URL` | Optional | A second host's booking page. Visitors whose clock is at UTC+1 or later get this page, and everyone else gets `WAKA_DEMO_BOOKING_URL`, which must also be set. `WAKA_DEMO_BOOKING_FALLBACK_URL` changes this split. The homepage then adds a link to the other host's times. Rebuild after changing it. |
| `WAKA_DEMO_BOOKING_FALLBACK_URL` | Optional | A booking page with wide hours for visitors whose day neither host fits, such as in Europe. `WAKA_DEMO_BOOKING_URL` must also be set. By the visitor's current clock, UTC-3 and west of it get `WAKA_DEMO_BOOKING_URL`, UTC+4 to UTC+10 get `WAKA_DEMO_BOOKING_EAST_URL` if it is set, and everyone else gets this page. The link to other times opens this page. Visitors who already have it get the eastern host's page there, or `WAKA_DEMO_BOOKING_URL` without one. Rebuild after changing it. |
| `WAKA_EARLY_ACCESS_SINCE` | Optional | ISO timestamp used by [`applicationRequired()`](../../apps/web/lib/early-access-config.ts). When set and `WAKA_EARLY_ACCESS_OPEN` is not `1`, public pages invite visitors to apply instead of starting free. Unset by default, including for self-hosters. Set at build time and runtime; rebuild and redeploy after changing either setting so prerendered pages, metadata and client navigation agree. Public pages do not read sessions on the server or become dynamic for this setting. |
| `WAKA_EARLY_ACCESS_OPEN` | Optional | Exactly `1` restores the usual public signup copy and entry links even with `WAKA_EARLY_ACCESS_SINCE` set. No date opens applications automatically. Rebuild and redeploy after changing it. |
| `DUB_API_KEY` | Optional | Server secret for [partner attribution](dub.md). Set at build and runtime. Use a staging key for testing. Without it the public application link still works, but the browser script, signup plugin and Stripe attribution are off. Connect the corresponding Stripe account in Dub before enabling. |
| `DUB_REFERRAL_DOMAIN` | Optional | Dub short domain such as `go.example.com` for direct `?via=key` links. Allowlist the landing hostname in Dub and rebuild. Standard Dub redirects with `dub_id` work without this setting. |
| `WAKA_DOCS_PUBLIC_ORIGIN` | Optional | Separate origin for anonymous [public Docs](../architecture.md#published-docs). Route both domains to this deployment and set the app origin explicitly. For hosted Setall use `BETTER_AUTH_URL=https://openwaka.com` and `WAKA_DOCS_PUBLIC_ORIGIN=https://openwaka.ai`. Set these at build time and runtime, including the agent. Use a domain outside the app cookie scope and configure your reverse proxy to overwrite `X-Forwarded-Host` with the original host. |
| `NEXT_PUBLIC_WAKA_DOCS_PUBLIC_ORIGIN` | Optional | Public build-time value for the same origin. The server setting takes precedence and the app passes the resolved origin to the browser. Only the origin is used. Leave both settings empty for single-domain hosting. A matching app host (including port) also keeps single-domain behavior. |
| `BETTER_AUTH_SECRET` | Optional | Session and token signing secret. When unset it is derived from the `DATABASE_URL` password if that has at least 12 characters (a managed database such as Neon generates one); otherwise auth fails to start, so set it whenever the password is short or chosen by hand. Rotating the database password signs everyone out when the secret is derived. Also keys the Telegram webhook secret, and the fallback for `CHANNEL_SECRET_KEY`. |
| `CHANNEL_SECRET_KEY` | Optional | At least 16 characters. Encrypts stored Slack bot tokens, custom-MCP-server headers and Slack and MCP OAuth state (AES-256-GCM). Resolution order: `CHANNEL_SECRET_KEY`, then `BETTER_AUTH_SECRET`, then a key derived from the `DATABASE_URL` password (at least 12 characters). If you rely on the derived key, rotating the database password makes stored Slack and MCP credentials unreadable and teams must reauthorize or re-enter them. |
| `RESEND_API_KEY` | Optional | Resend key. Without a key, the console uses password sign-in, invitations are shared as links, and the sign-in code is written to the server log outside production. |
| `RESEND_EMAIL_DOMAIN` | Optional | Sending domain used for `noreply@<domain>`. When unset, Setall asks Resend for verified domains (cached 5 minutes, or 1 minute while none is verified) and uses the first one alphabetically. Set it to pick a domain or to use a send-only key. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional | Both enable Google sign-in. Redirect URI: `{BETTER_AUTH_URL}/api/auth/callback/google`. |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Optional | All four enable [Sign in with Apple](#sign-in-with-apple). With only some of them, or a key that is not from Apple, the server does not start and says what is wrong. |
| `AISA_OAUTH_CLIENT_ID`, `AISA_OAUTH_CLIENT_SECRET` | Optional | Both enable "Continue with AIsa account" sign-in. Redirect URI: `{BETTER_AUTH_URL}/api/auth/callback/aisa`. |
| `AISA_OAUTH_ISSUER` | Optional | OIDC issuer for the AIsa sign-in. Default `https://clerk.aisa.one`. |
| `WAKA_MULTI_TEAM` | Optional | Exactly `1` lets the deployment host more than one team, which [LICENSE](../../LICENSE) condition 1a allows only with a commercial license from AIPay, Inc. (dba AIsa). Anything else keeps one team: the first account creates it and later accounts join by invitation or join link. Read on each request ([team-limit.ts](../../apps/web/lib/auth/team-limit.ts)). |
| `WAKA_EARLY_ACCESS_SINCE` | Optional | ISO timestamp enabling [applications](../auth-and-teams.md#early-access-applications). Older accounts retain access; newer accounts need a verified email with an unexpired or already-used approval to create teams. Blank disables the form, welcome links, review routes and gate. |
| `WAKA_EARLY_ACCESS_GATE_SINCE` | Optional | Later ISO timestamp from which new accounts need an approval. Accounts created between `WAKA_EARLY_ACCESS_SINCE` and this time create teams without one, and approved ones still receive $200. Blank, or earlier than the start setting, uses the start setting. Rebuild and redeploy after changing it. |
| `WAKA_EARLY_ACCESS_OPEN` | Optional | Exactly `1` opens creation without approval. Keep the start setting: unexpired unused approvals still receive $200 on first eligible team creation. No date opens sign-up automatically. |
| `WAKA_COMMUNITY_SLACK_URL` | Optional | HTTPS invitation to the official Slack community. Shows **Help and feedback** for every member and in the approval introduction. Blank or invalid hides the menu entry and links in saved introductions. Invitations can expire: replace this value with a fresh invitation and restart or redeploy the web app and agent. Existing introduction links resolve the current value; direct requests to the redirect endpoint return 404 when unset. |
| `WAKA_SETUP_REQUIRED_FROM` | Optional | A date such as `2027-01-15` or `2027-01-15T08:00:00Z` (UTC without an offset). Admins of teams created at or after it must add Setall to Slack or Microsoft Teams and connect a tool before the rest of the console opens; see [required steps](../auth-and-teams.md#creating-a-team-and-the-setup-page). Teams created from an approval open Chat directly. Unset or not a date: setup is a guide that blocks no one. Has no effect on a team that is offered neither. On Vercel a changed value applies from the next deployment ([setup-required.ts](../../apps/web/lib/api/setup-required.ts)). |
| `WAKA_TERMS_URL`, `WAKA_PRIVACY_URL` | Optional | Your Terms of Service and Privacy Policy pages. The email sign-in form (code or password) on `/login`, `/invite/{id}` and `/join/{token}` ends with "By continuing, you agree to …", linking only the pages that are set (opened in a new tab). With neither set the sentence is not shown. The native client's sign-in page does the same. Read on each request ([legal-links.ts](../../apps/web/lib/auth/legal-links.ts)). |

The first account creates the deployment's team. Later accounts join it through an invitation or join link; with `WAKA_MULTI_TEAM=1`, each self-registered account starts with its own team instead. [Auth and teams](../auth-and-teams.md#first-account-default-team-and-sign-ups)

### Changing the app domain

1. Add the new callback addresses next to the old ones in every sign-in, chat and connector app you registered. Callbacks are built from `BETTER_AUTH_URL`, so they use the new domain as soon as it changes. Some services accept one callback address and always return to it. Leave those on the old address, which keeps working. To change the domain before your Slack and connector apps have the new addresses, set `WAKA_OAUTH_CALLBACK_ORIGIN` to the old origin.
2. Point both domains at the deployment.
3. Set `BETTER_AUTH_URL` to the new origin and `WAKA_PREVIOUS_APP_HOSTS` to the old hosts, for the web app and the agent, and redeploy.
4. Move the webhook addresses in Slack, Teams, WhatsApp, Stripe and your mail provider when convenient. The old ones keep working.

Everyone signs in again, because the session cookie belongs to the old host. Custom MCP servers that use OAuth may need to be authorized again. Keep the old domain for as long as other systems still call it.

### Sign in with Apple

Off by default. It needs a paid membership in the Apple Developer Program and a public HTTPS address; Apple accepts neither `localhost` nor an IP address. Under **Certificates, Identifiers & Profiles** in the [developer account](https://developer.apple.com/account):

1. Register an **App ID** and turn on **Sign in with Apple** for it.
2. Register a **Services ID**, turn on **Sign in with Apple** and configure it: choose that App ID, add the host of `BETTER_AUTH_URL` as a domain, and `{BETTER_AUTH_URL}/api/auth/callback/apple` as a return URL.
3. Create a **key** with **Sign in with Apple** for the same App ID and download its `.p8` file. Apple offers the download once.
4. Under **Services**, configure **Sign in with Apple for Email Communication** and register every domain that `noreply@{domain}`, the [email channel](#email) and your mail provider's return path use. Each needs SPF, and DKIM where the return path is on another domain. Without this step, codes, invitations and notices to people who hide their email bounce. [Apple's rules](https://developer.apple.com/help/account/capabilities/configure-private-email-relay-service/)

| Variable | Value |
| --- | --- |
| `APPLE_CLIENT_ID` | The identifier of the Services ID, such as `com.example.waka.web`. Not the App ID. |
| `APPLE_TEAM_ID` | The 10-character Team ID from the membership details. |
| `APPLE_KEY_ID` | The 10-character ID of the key. |
| `APPLE_PRIVATE_KEY` | Secret. The whole content of the `.p8` file, with line breaks or `\n` in their place. |

Setall makes the client secret from the key itself. To replace the key, create a second one, change both key variables, redeploy and then revoke the old one. Keep the Team ID and the App ID: Apple's ID for each person belongs to the team, so another team would not recognize anyone. [What the sign-in does](../auth-and-teams.md#signing-in-with-apple)

### Sites with sign-in

Set these server-only variables on the web and agent runtimes. [Site tools and the starter skill](../agent.md#tools) require all four provider settings and a matching Setall team. Keep the credentials out of the sandbox, client bundles and hosted Sites. Use separate credentials for development and production.

| Variable | Purpose |
| --- | --- |
| `WAKA_SITES_VERCEL_TOKEN` | Manage Site projects, production deployments, project domains and sensitive environment variables. |
| `WAKA_SITES_VERCEL_TEAM_ID` | Vercel team that owns the projects. |
| `WAKA_SITES_NEON_API_KEY` | Manage Site database projects, Neon Auth and owner connections. |
| `WAKA_SITES_NEON_ORG_ID` | Neon organization that owns those databases. |
| `WAKA_SITES_ORGS` | Comma-separated Setall team IDs, `paid` (all paid teams when `WAKA_BILLING=1`, or all teams when billing is off; combinable with explicit team IDs such as `paid,org_123`), or `*` for all teams that can create and update Sites. Empty turns this off. Existing Sites stay online. |
| `WAKA_SITES_DOMAIN` | Optional bare DNS suffix for live Sites, for example `sites.example.org`. Set at web build and runtime and on the agent. See [the cutover steps](#moving-live-sites-to-a-shared-domain). Empty keeps the full Vercel address. Public Docs and previews are independent. |
| `WAKA_SITES_PREVIOUS_DOMAIN` | Optional single bare DNS suffix for old live Site links, for example `old.example.org`. Same format and deployment scope as `WAKA_SITES_DOMAIN`. Ignored if either is empty or both are the same. |
| `WAKA_SITES_MAX_PER_ORG` | Optional positive integer cap on active Sites with sign-in per team. Unset or blank leaves the count unlimited (subject to provider project quotas). Deleting an existing Site frees a slot. |

[Hosting](../../apps/web/lib/api/site-hosting.ts) uses Vercel `iad1` and Neon `aws-us-east-1`. The preflight for a new database warns at 80 projects across the Neon organization and refuses creation at 90. Existing projects can still be updated. Keep the four provider settings available while a team has Sites so that [access changes and deletion](../architecture.md#sites-with-sign-in) can reach the providers. The webhook uses the existing public origin and channel secret settings above.

#### Moving live Sites to a shared domain

1. Deploy the web receiver and agent with the suffix unset. Keep the app on a separate cookie domain. Set the public HTTPS app origin and [email settings](#auth-and-email) on both runtimes for Setall delivery. Without a Resend key, new Sites keep Neon delivery. With a key, verify the sending domain first. Neon has one webhook per branch. A different active subscription blocks setup.
2. Keep the apex and its public Docs configuration intact. Reserve the subdomains for Sites. In the team that owns the domain, configure [wildcard DNS and TLS](https://vercel.com/docs/platforms/multi-tenant-platforms/configuring-domains) for `*.<domain>` on the **web** project. The Sites team needs no wildcard, per-Site DNS records or access to the parent zone. Inventory existing exact bindings first. Keep a verified direct binding only if it goes to the matching production Site and the provider allows it alongside the wildcard. Resolve conflicts before switching traffic. Test a new label and each direct binding separately.
3. Pause publication and drain builds. Enable `WAKA_SITES_DOMAIN` in the web build and web runtime before directing wildcard traffic there. Use the same suffix on the agent. Republish existing Sites with the current [protected starter](../../site-starter) for [host-only cookies and chat handoff](../security.md#sites-with-sign-in). The web project must be able to reach the public production Vercel addresses.
4. From a trusted maintenance runner with the target database, hosting, app origin and email settings, run `WAKA_SITES_DOMAIN=sites.example.org pnpm --filter @waka/web exec tsx scripts/site-addresses.ts backfill` with your suffix. This locks one Site at a time, verifies the legacy production alias, registers both Neon Auth origins, checks both sign-in pages and configures email if available. It includes unversioned Sites with a database. Resolve busy, incomplete or conflicting projects and rerun until all pass.
5. Verify both addresses, static assets, email codes, independent sign-in and sign-out on two Sites, chat handoff, uploads and the apex reader before resuming publication. A new address needs a fresh login. After migration, a direct binding can be retired once the wildcard route works for that Site. Keep its original Vercel alias.

Leave the suffix unset for local development without a wildcard. Self-hosted HTTPS ingress must preserve Host, overwrite client forwarding headers and route all Site paths including static assets to the web proxy. Keep the console on a different registrable domain. Never send wildcard traffic to a web deployment with the suffix disabled.

**Rollback.** Pause publication and detach or block the wildcard before clearing the suffix and rebuilding the web app. Clear it on the agent too. The original Vercel addresses and retained direct bindings keep working. Links that depended on the wildcard need the proxy restored. Before removing email settings or rolling back the receiver, pause publication and run `pnpm --filter @waka/web exec tsx scripts/site-addresses.ts disable-mail` with the same app origin and provider credentials. Verify success before removing the receiver. This restores Neon delivery. Publishing with a configured sender enables Setall delivery again.

**Switching between shared domains.**

1. Pause publication and drain builds. Prepare wildcard DNS and TLS for the new suffix as in step 2. Keep both wildcards on the same web deployment and leave the public Docs apex unchanged. Move any exact Site bindings to the wildcard so they cannot bypass the proxy.
2. Set `WAKA_SITES_DOMAIN=sites.example.org` and `WAKA_SITES_PREVIOUS_DOMAIN=old.example.org` with your own suffixes. Rebuild and deploy the web app with both settings at build and runtime, and update the agent together. Run step 4 for the new current suffix to register the new sign-in origins.
3. Verify that an old deep link returns one uncached 307 to the same Site path and query on the current host. Only GET and HEAD redirect. Other methods and invalid labels return an empty 404. Check sign-in at the new address, the apex reader and the checks in step 5 before resuming publication.
4. To roll back, pause publication, swap the two values and redeploy as above with both wildcards still active. Links issued during the switch now redirect back. Repeat the backfill and checks for the restored suffix, including Sites created since the switch, before resuming publication.

### Custom domains for public Docs

Set all three server variables on the web and agent runtimes for the deployment that serves public Docs. Missing or blank settings hide the section in Share and disable management. Use the IDs of the Vercel project serving this deployment and its owning team. Keep credentials and projects separate across environments. Never give Preview a production token.

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_DOCS_VERCEL_TOKEN` | Optional | Access token limited to the project below, for adding, reading, verifying and removing its domains and reading domain configuration. It needs no wider scope. Keep it server-only. |
| `WAKA_DOCS_VERCEL_PROJECT_ID` | Optional | Target Vercel project ID for project domain operations and DNS recommendations. |
| `WAKA_DOCS_VERCEL_TEAM_ID` | Optional | Vercel team ID used to scope each request. |

[Team ownership](../security.md#published-doc-isolation) uses `BETTER_AUTH_SECRET` or a separate key derived from the database credentials. A key rotation changes the TXT value shown in Share. A reverse proxy must preserve the original Host or overwrite `X-Forwarded-Host` with it. Keep the application and shared reader origins explicit. DNS changes belong at the domain provider. Vercel manages HTTPS automatically.

## Model and agent

| Variable | Required | What it does |
| --- | --- | --- |
| `AI_GATEWAY_API_KEY` | Local | Vercel AI Gateway key for model calls. On Vercel the project's OIDC identity is used instead. Read by the AI SDK, not by repository code. |
| `WAKA_MODEL` | Optional | AI Gateway model ID, read at run time. Default `anthropic/claude-sonnet-5.6`; with `WAKA_MODEL_BASE_URL`, the model ID that endpoint serves. Also named in the readiness guidance shown in **Chat apps**. |
| `WAKA_MODEL_FAST` | Optional | AI Gateway ID for `!fast` when no workspace override is set. Also writes the [suggested next message](../channels.md#web-chat), whatever the workspace override. Defaults to `anthropic/claude-haiku-5.5`. |
| `WAKA_MODEL_DEEP` | Optional | AI Gateway ID for `!deep` when no workspace override is set. Defaults to `anthropic/claude-opus-5.6`. |
| `WAKA_MODEL_FAST_CONTEXT_TOKENS` | Optional | Positive integer context window for the deployment's fast model. Defaults to the Eve catalog. |
| `WAKA_MODEL_DEEP_CONTEXT_TOKENS` | Optional | Same for the deployment's deep model. If IDs coincide, the workspace window takes priority, then fast, then deep. |
| `WAKA_MODEL_BASE_URL` | Optional | Base URL of an OpenAI-compatible endpoint (`/chat/completions`, usage in streams) that serves `WAKA_MODEL` instead of the AI Gateway, for example `https://llm.example.com/v1`. An `http(s)` URL without credentials, query or fragment. Setting it disables [model selection](../agent.md#model-selection), reply commands and suggested next messages. It makes `WAKA_MODEL` and `WAKA_MODEL_CONTEXT_TOKENS` required and refuses `WAKA_BILLING=1`, because credits are charged from the cost only the AI Gateway reports. An invalid setting is reported with the variable's name, never its value ([model-endpoint.ts](../../apps/web/lib/model-endpoint.ts)): the app answers every request with HTTP 500, and the Docker Compose stack stops with exit code 78. Chat turns then need no `AI_GATEWAY_API_KEY`. Limits of your own endpoint: Eve's `web_search` is not offered (it needs an AI Gateway, OpenAI, Anthropic or Google model), `WAKA_SESSION_USD_LIMIT` and `WAKA_TURN_USD_LIMIT` never pause a turn because only the AI Gateway reports a cost (`WAKA_TURN_MINUTES_LIMIT` still applies), chat voice notes are still transcribed through the AI Gateway (`WAKA_TRANSCRIBE_MODEL`), and the model must support tool calls. |
| `WAKA_MODEL_API_KEY` | Optional | Bearer key sent to `WAKA_MODEL_BASE_URL`. Omit it for an endpoint without authentication. |
| `WAKA_MODEL_CONTEXT_TOKENS` | Optional | Context window of `WAKA_MODEL` in tokens, a positive decimal integer read at run time ([model-selection.ts](../../apps/web/agent/lib/model-selection.ts)). Eve reads the window from the AI Gateway model catalog recorded by `eve build` and fails every turn for a model that catalog does not list. Required with `WAKA_MODEL_BASE_URL`. Set this for a model published after the build, or when the build could not reach `ai-gateway.vercel.sh`. Unset or malformed keeps the catalog lookup. The build also reads it to convert `WAKA_COMPACTION_TOKENS`. |
| `WAKA_SESSION_USD_LIMIT` | Optional | First [session spend threshold](../../apps/web/agent/lib/session-usage.ts) in US dollars. Default `0` (off). A positive amount enables a continuation prompt based on cumulative model cost. After approval the threshold doubles past the approved total (for example, `20` asks at $20, $40, $80). Empty, negative or invalid values disable the check. Requires reported costs from AI Gateway. Redeploy after changing it. |
| `WAKA_TURN_USD_LIMIT` | Optional | [Per-turn model spend](../../apps/web/agent/lib/turn-limits.ts) in US dollars. Default `0` (off). A positive amount pauses the turn each time it spends that amount since starting or last approving continuation. Empty, negative or invalid values disable the check. Requires reported costs from AI Gateway. Redeploy after changing it. |
| `WAKA_TURN_MINUTES_LIMIT` | Optional | Minutes a turn can work since it started or a member last answered a prompt before Setall asks to continue. Default `25` for chat and [scheduled runs](../scheduled-tasks.md#delivery), independent of both dollar checks. Set `0` to turn off the time check. Empty, negative or invalid values fall back to `25`. Redeploy after changing it. |
| `WAKA_AISA_TURN_USD_LIMIT` | Optional | AIsa data spend in US dollars that one chat turn or scheduled run may use without an approved budget ([aisa-limit.ts](../../apps/web/lib/aisa-limit.ts)). Default `0.30`. Above it, chat asks for approval and a scheduled run refuses the lookup. `0` does this for every paid lookup. An invalid value falls back to `0.30`. Redeploy after changing it. |
| `WAKA_COMPACTION_TOKENS` | Optional | Input target for [history compaction](../agent.md#history-compaction). The build uses `WAKA_MODEL_CONTEXT_TOKENS` or assumes a 1,000,000-token window. Unset, empty or invalid values default to 200,000 tokens on larger windows and Eve's 90% on windows of 200,000 or less. A positive decimal integer up to the window size overrides the target. Set `0` for Eve's 90% on any window. Rebuild after changing it. |
| `WAKA_TRANSCRIBE_MODEL` | Optional | AI Gateway model for [chat voice notes](../channels.md#voice-notes), including WhatsApp. Default `openai/gpt-4o-mini-transcribe`. |
| `WAKA_FLAG_SKILL_SUBMISSIONS` | Optional | Lets members who are not admins [submit a skill draft](../skills.md#a-members-draft) to the admins, which is off by default. Set `1`, or a comma-separated list of team IDs. |

## Channels

### WhatsApp

WhatsApp is enabled only when all five Cloud API variables are set. See [Connect WhatsApp](self-host-on-vercel.md#connect-whatsapp).

| Variable | Required | What it does |
| --- | --- | --- |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional | Meta Cloud API phone number ID. |
| `WHATSAPP_DISPLAY_NUMBER` | Optional | The business number with its country code. Members link their own WhatsApp account to it. |
| `WHATSAPP_ACCESS_TOKEN` | Optional | Meta access token with `whatsapp_business_messaging` permission. |
| `WHATSAPP_APP_SECRET` | Optional | App secret from Meta's **App settings → Basic**; verifies webhook signatures. |
| `WHATSAPP_VERIFY_TOKEN` | Optional | Verification token you choose for the webhook. |
| `WHATSAPP_SCHEDULED_TEMPLATE` | Optional | Name of an approved Meta utility template for scheduled results outside the 24-hour window. See [template setup](self-host-on-vercel.md#automation-notices). |
| `WHATSAPP_AI_REGION_RESTRICTION` | Optional | Anything other than `false` (case-insensitive) restricts AI replies to senders from the countries listed in Meta's WhatsApp AI provider terms. `false` removes the restriction. |
| `WHATSAPP_AI_EXEMPT_ORGS` | Optional | Comma-separated organization IDs whose linked WhatsApp members can use AI chat in any region. IDs must match exactly after trimming. Empty entries are ignored. |

### iMessage

Messages go through one provider, [Linq](https://linqapp.com) or [Photon](https://photon.codes); the webhook is `POST /eve/v1/imessage` for either. The channel is off until one provider's required variables are set, and stays off while variables of both are set (channel health reports `provider_conflict`). See [iMessage](self-host-on-vercel.md#imessage).

For Linq, set `LINQ_API_KEY`, `LINQ_WEBHOOK_SECRET` and `LINQ_PHONE_NUMBER`. Subscribe the webhook to `message.received` and `message.failed`.

| Variable | Required | What it does |
| --- | --- | --- |
| `LINQ_API_KEY` | Optional | Linq partner API token; sends messages. |
| `LINQ_WEBHOOK_SECRET` | Optional | Signing secret of the Linq webhook subscription (`whsec_…`); verifies webhook signatures. |
| `LINQ_PHONE_NUMBER` | Optional | The Linq line with its country code. Members link their own number or Apple ID to it. Messages to other lines of the account are ignored. |
| `LINQ_API_BASE_URL` | Optional | Another Linq API endpoint. Local tests only. |

For Photon, set `PHOTON_PROJECT_ID`, `PHOTON_API_KEY` and `PHOTON_WEBHOOK_SECRET`. Add `PHOTON_PHONE_NUMBER` for a dedicated line.

| Variable | Required | What it does |
| --- | --- | --- |
| `PHOTON_PROJECT_ID` | Optional | Photon project ID. |
| `PHOTON_API_KEY` | Optional | Photon API key with `project:read` and `project:write`; sends messages. |
| `PHOTON_WEBHOOK_SECRET` | Optional | Signing secret of the Photon webhook; verifies webhook signatures. |
| `PHOTON_PHONE_NUMBER` | Optional | The project's dedicated line with its country code. Messages to other lines are ignored. Unset on shared lines: members get a link code without a number and text it to the number their admin gives them. |
| `PHOTON_API_BASE_URL` | Optional | Another Photon API endpoint. Local tests only. |

### Email

Lets members [email Setall](../channels.md#email). It is separate from the [emails Setall sends](self-host-on-vercel.md#set-up-email) and also needs `RESEND_API_KEY`, with a key that can read received emails, not a sending-only one. The webhook is `POST /eve/v1/email` with the event `email.received`. See [Email](self-host-on-vercel.md#email).

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_EMAIL_ADDRESS` | For email | The address members write to and replies come from. Its domain must be verified in Resend for sending. |
| `WAKA_EMAIL_WEBHOOK_SECRET` | For email | Signing secret of the Resend webhook (`whsec_…`). `RESEND_WEBHOOK_SECRET` is used when it is unset. |
| `WAKA_EMAIL_INBOUND_ADDRESS` | Optional | The Resend receiving address that `WAKA_EMAIL_ADDRESS` forwards to, for example when that address is a Google Workspace mailbox (not a Google Group, which adds list headers Setall ignores). Defaults to `WAKA_EMAIL_ADDRESS`. |
| `WAKA_EMAIL_ORGS` | For email | Which teams can use it: comma-separated team IDs, `*` for every team, or `paid` for teams that have paid (every team when billing is off). Empty keeps email off. |

### Telegram

| Variable | Required | What it does |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token from BotFather. Enables Telegram. Opening **Chat apps** as an admin registers the `/eve/v1/telegram` webhook. The webhook secret is derived from the token and `BETTER_AUTH_SECRET` (or the database-derived secret); open **Chat apps** again after rotating either. |

### Cloud browser

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_FLAG_CLOUD_BROWSER` | Optional | Offers [using websites](../agent.md#cloud-browser) to teams: `1` for every team, or a comma-separated list of team IDs. It stays off for each team until one of its admins [switches it on](../auth-and-teams.md#members-page). Remove a team, or set `0`, to take it away whatever the team chose. The build installs the browser in its sandbox template only when this is set, so redeploy after setting it. A `cloud-browser` flag in `FLAGS` has no effect without it. With it set, a failed browser install fails the build. |

### Microsoft Teams

[Installation setup](self-host-on-vercel.md#microsoft-teams) requires an HTTPS application origin.

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_FLAG_TEAMS_CHANNEL` | Optional | Overrides the default-off `teams-channel` flag. Use a comma-separated list of team IDs to limit access. With `1`, people in [organizations nobody has linked](../channels.md#messages-from-an-unlinked-organization) get a reply with a setup link. |
| `WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS` | Optional | Enables the default-off `teams-external-permissions` [text preview](../channels.md#external-teams-text-preview) for the specified Setall team IDs. The Teams channel must also be enabled. |
| `TEAMS_APP_ID` | For Teams | Microsoft application ID shared by the login and Teams bot package. |
| `TEAMS_PACKAGE_ID` | Optional | App ID (UUID) in the manifest of the ZIP package, when it differs from the bot's `TEAMS_APP_ID`. Set it before organizations install the package: Teams treats a package with another ID as a different app. |
| `TEAMS_STORE_APP_ID` | Optional | Teams Store app ID (UUID). Set it once Setall is listed: setup and **Chat apps** then link to the store listing instead of offering the ZIP package. |
| `TEAMS_TENANT_ID` | For single-tenant Teams bots | UUID of the Entra directory where the bot is registered. Bot Connector tokens always come from it. Without `TEAMS_ALLOWED_TENANTS`, it is also the only organization that can connect or sign in. Existing multitenant bots can leave it unset. An invalid value disables Teams configuration. |
| `TEAMS_ALLOWED_TENANTS` | To serve other Microsoft organizations | Comma-separated directory UUIDs of the organizations that can connect a team and use **Continue with Microsoft Teams**, or `*` for any. The list replaces the default, so include the bot's own directory if it should connect. The Entra application must [accept several organizations](self-host-on-vercel.md#serve-several-microsoft-organizations). An invalid entry disables Teams configuration. |
| `TEAMS_APP_PASSWORD` | For Teams | Server-side credential for the authorization code exchange and Bot Connector access tokens, including the [credential probe](../observability.md#channel-health). |
| `TEAMS_SIGN_IN` | Optional | `1` shows **Continue with Microsoft Teams** on the sign-in pages, once the variables above are valid. Off by default, because the Entra application first needs another [redirect URI and token claims](self-host-on-vercel.md#sign-in-with-microsoft-teams). See [who it signs in](../auth-and-teams.md#joining-a-team-by-signing-in-with-microsoft-teams). |
| `TEAMS_FILE_CERTIFICATE` | For Teams SharePoint reads and personal OneDrive delivery | PEM certificate registered on the Teams bot application for [file authentication](../channels.md#files-in-private-teams-chats). |
| `TEAMS_FILE_PRIVATE_KEY` | For Teams SharePoint reads and personal OneDrive delivery | Matching PEM private key. Keep the existing `TEAMS_APP_PASSWORD` for sign-in and Bot Connector. |
| `TEAMS_GRAPH_APP_ID` | For optional shared Teams file reads | Client ID of the dedicated Entra application with the Microsoft Graph application permission `Files.Read.All`. |
| `TEAMS_GRAPH_CERTIFICATE` | For shared Teams file reads | PEM certificate registered on the dedicated Graph application. |
| `TEAMS_GRAPH_PRIVATE_KEY` | For shared Teams file reads | Matching PEM private key. |

### Slack

Set all three variables to enable installation of the deployment's shared app. See [Slack setup](self-host-on-vercel.md#slack). The client ID and secret alone also enable **Continue with Slack** on the sign-in pages.

Register both Redirect URLs in the Slack app. If one is missing, Slack refuses that flow.

| Redirect URL | Used by |
| --- | --- |
| `{BETTER_AUTH_URL}/api/slack/oauth/callback` | Add to Slack |
| `{BETTER_AUTH_URL}/api/auth/callback/slack` | Sign in with Slack |

The public install address is `{BETTER_AUTH_URL}/api/slack/install`. Set the variables at build time too, so the prerendered `/slack` page and the [pages for ads](../integrations.md#the-first-steps-after-an-ad) link to it.

| Variable | Required | What it does |
| --- | --- | --- |
| `SLACK_CLIENT_ID` | For Slack | Client ID from Basic Information. Identifies the app during installation and [Sign in with Slack](../auth-and-teams.md#google-slack-apple-microsoft-teams-and-aisa). |
| `SLACK_CLIENT_SECRET` | For Slack | Client secret from Basic Information. Authenticates the OAuth code exchange, sign-in and uninstall. |
| `SLACK_SIGNING_SECRET` | For Slack | Signing secret from Basic Information. Verifies all Slack webhook requests. |
| `SLACK_MARKETPLACE_APPROVED` | Optional | Set to `1` or `true` only after Slack Marketplace approval. For unlisted apps on `WAKA_MULTI_TEAM=1`, Setall limits channel history and thread pages to 15 messages. [Slack limits](https://docs.slack.dev/reference/methods/conversations.replies/) new unlisted apps and new installs after May 29, 2025 to one request per minute per workspace for each method separately. Internal apps, Marketplace apps and older installs retain Tier 3. Setall defaults to 20 messages, maximum 50, for approved and single-team apps. |
| `WAKA_FLAG_ACTIVITY` | Optional | Shows the [Activity page](../channels.md#activity-page) in the console menu, which is off by default. Set `1`, or a comma-separated list of team IDs. |
| `WAKA_FLAG_WEB_GOALS` | Optional | [Web goal starts](../scheduled-tasks.md#goals), also from Microsoft Teams. On by default. Set `0` to turn them off, or a comma-separated list of team IDs to limit them to those teams. Existing goals keep running. |
| `WAKA_FLAG_UNIFIED_GOALS` | Optional | Enables the [unified Goals page](../scheduled-tasks.md#unified-goals-page) ([feature flags](../observability.md#feature-flags)). Off by default. Set `1` for all teams, or a comma-separated list of team IDs. |
| `WAKA_UNIFIED_GOALS_SINCE` | Optional | Comma-separated `<teamId>=<ISO time>` entries with an optional `*=<ISO time>` default (for example `team_a=2027-01-01T00:00:00Z,*=2027-01-15T00:00:00Z`). A team's own entry wins over `*`. When [`unified-goals`](../scheduled-tasks.md#unified-goals-page) is on for a team, hides one-time reminders proven to have ended strictly before that team's time while keeping their direct links open. Give any team opened early its own entry before turning the flag on for it; use `*` for the time the remaining teams were first opened; leave an unknown opening time out rather than guessing. Missing or invalid entries hide nothing. |
| `WAKA_FLAG_SLACK_GOALS` | Optional | [Slack goal starts](../scheduled-tasks.md#goals) are on by default. Set `0` to turn them off, or a comma-separated list of team IDs to limit them to those teams. Existing goals keep running. |
| `WAKA_FLAG_NATIVE_CLIENT` | Optional | Opens the [native client](../channels.md#native-client) to `1` or a comma-separated list of team IDs, and lets Setall [read a member's private chats in other chat apps](../channels.md#continuing-from-another-chat-app) from web chat. Off by default. |
| `WAKA_FLAG_PHONE_ONBOARDING` | Optional | Turns on the first steps on a phone, which are off by default: the [page behind Setall's Slack invitation](../integrations.md#the-tools-page-of-a-slack-invitation) and the [pages for people who come from an ad](../integrations.md#the-first-steps-after-an-ad). Set `1`, or a comma-separated list of team IDs. The pages that ads open need `1`. |

### Phone notifications

With all three, Setall [notifies members on their iPhones](../channels.md#phone-notifications). They belong to a key for the Apple Push Notifications service (APNs), which the Apple Developer account that signs the client creates under **Certificates, Identifiers & Profiles → Keys**.

| Variable | Required | What it does |
| --- | --- | --- |
| `APNS_KEY_ID` | Optional | The ID of the key. |
| `APNS_TEAM_ID` | Optional | The ID of the Apple Developer team. |
| `APNS_PRIVATE_KEY` | Optional | The content of the key's `.p8` file, with its line breaks or with `\n` for each. Apple offers the file once. |

### Reminder cadence

No variable controls it. The private reminder schedule runs every minute outside Vercel and on Vercel Pro or Enterprise, and every 15 minutes otherwise ([reminder-cron.ts](../../apps/web/agent/lib/reminder-cron.ts)). It runs whether or not a chat app is configured, since web chat needs none.

## Storage

Workspace files and skills use S3 on Vercel. The Deploy Button names the AWS connection `WAKA` because Neon can also supply AWS credentials, a region and an S3 endpoint. The app reads the three workspace variables together. When all three are unset, it accepts an existing connection using `S3_BUCKET_NAME`, `AWS_REGION` and `AWS_ROLE_ARN`. See [Recover an existing S3 connection](self-host-on-vercel.md#recover-an-existing-s3-connection).

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_S3_BUCKET_NAME` | Vercel | Name of the workspace bucket. |
| `WAKA_AWS_REGION` | Vercel | Region of the workspace bucket and its s3fs mounts. For a local S3-compatible endpoint, the region defaults to `auto`. |
| `WAKA_AWS_ROLE_ARN` | Vercel | IAM role the app and sandbox assume with Vercel OIDC. Workspace requests use the role's temporary credentials and the bucket's regional endpoint. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_PROFILE` | Optional | The AWS SDK's default credential chain, for a local development bucket. |
| `WAKA_S3_ENDPOINT` | Optional | Endpoint of an S3-compatible service for local use. Rejected on Vercel. |
| `WAKA_S3_FORCE_PATH_STYLE` | Optional | `1` puts the bucket in the path instead of the host name (MinIO needs it). |
| `WAKA_LOCAL_BLOB_DIR` | Local | Absolute directory used for workspace storage when no bucket is configured. `pnpm dev:all` defaults it to `.data/blobs`. |
| `FILE_MAX_BYTES` | Optional | Largest single file, in bytes. Default 20 MiB. Files attached in web chat have [their own limit](../channels.md#web-chat). |
| `FILE_QUOTA_SCOPE` | Optional | Total bytes in one file scope (session, personal, or team shared). Default 5 GiB. |
| `FILE_MAX_PATHS` | Optional | Maximum files and folders in one scope. Default 10,000. |
| `FILE_QUOTA_ORG` | Optional | Storage per team in bytes (default 10 GiB). Uploads in web chat and on Sites are refused above it. One Site can use a fifth of it. |

The four `FILE_*` variables are numbers; an invalid or negative value falls back to the default.

## Integrations

| Variable | Required | What it does |
| --- | --- | --- |
| `OOMOL_PERSONAL_API_KEY` | Optional | OOMOL team key. Enables the connector catalog tools. |
| `OOMOL_PROJECT_API_KEY`, `OOMOL_PROJECT_ID` | Optional | OOMOL project credentials. Connect, disconnect and execute need both, plus `OOMOL_PERSONAL_API_KEY`. |
| `OOMOL_WEBHOOK_SECRET` | Optional | Signing secret for [app events](#app-events). Unset disables creation and returns 404 on delivery. |
| `WAKA_FLAG_GOOGLE_COMMENTS` | Optional | Turns on [requests in Google comments](../google-comments.md), which are off by default. Set `1`, or a comma-separated list of team IDs. |
| `WAKA_FLAG_ASAAS_PIX` | Optional | Offers [Pix charges with Asaas](../integrations.md#asaas), which are off by default. Set `1`, or a comma-separated list of team IDs. The key is sealed, so the deployment needs `CHANNEL_SECRET_KEY` or `BETTER_AUTH_SECRET`. |
| `OOMOL_ORGANIZATION_NAME` | Optional | OOMOL team to use. Unset uses the API key's default team. |
| `OOMOL_CONNECTOR_BASE_URL` | Optional | Connector API origin. Default `https://connector.oomol.com`. |
| `WAKA_CONNECTOR_OAUTH_APPS` | Optional | OAuth apps the deployment provides per connector service, as a JSON object keyed by service ID: `{"<service>": {"clientId": "…", "clientSecret": "…"}}`, with optional `scopes`, `extra` and `secretExtra`. Teams without their own app for that service connect through it. The build and the app start fail on a malformed value, naming the entry but no value. Unset keeps every service as before. See [Apps provided by the deployment](../integrations.md#apps-provided-by-the-deployment), and [SharePoint](../integrations.md#sharepoint) for its Microsoft Entra application. |
| `WAKA_PRIVACY_CONTACT` | Optional | Email address that receives [data protection requests about the apps this deployment provides](../integrations.md#privacy-requests-about-these-apps). Sending needs `RESEND_API_KEY`. Unset, those addresses return 404. |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | Optional | Keys of a [Plaid](../integrations.md#bank-accounts-plaid) team, for US bank accounts. The secret belongs to one environment. |
| `PLAID_ENV` | Optional | `sandbox` (test banks) or `production`. The feature is absent unless all three are set. Accounts connected in one environment do not work in the other. |
| `WAKA_FLAG_BANK_ACCOUNTS` | Optional | Turns on [bank accounts](../integrations.md#bank-accounts-plaid), which are off by default. Set `1`, or a comma-separated list of team IDs. |
| `AISA_API_KEY` | Optional | Enables the agent's AIsa data tools, [AIsa Ads](../integrations.md#aisa-ads) and [AIsa Social](../integrations.md#aisa-social), which let teams manage their ad accounts and post to their social media accounts from chat. |
| `AISA_MCP_URL` | Optional | AIsa tools endpoint. Default `https://tools.aisa.one/mcp`. |
| `AISA_API_URL` | Optional | AIsa Ads and AIsa Social API origin. Default `https://api.aisa.one`. Must be HTTPS; plain HTTP is accepted only on a loopback host, for tests. An invalid value turns AIsa Ads and AIsa Social off. |
| `WAKA_PLATFORM_API_TOKEN` | Optional | Bearer token for the operator API under `/api/platform/*` (organizations, credit grants and early-access applications). Unset makes those routes return 404. Application routes also require `WAKA_EARLY_ACCESS_SINCE`. |
| `WAKA_APPLICATIONS_TOKEN` | Optional | Bearer token for a connected service that [sends early-access applications](../auth-and-teams.md#early-access-applications). It opens only `/api/platform/early-access/requests`. Use a long random value other than the platform token. Unset, or without `WAKA_EARLY_ACCESS_SINCE`, that route returns 404. |

See [Integrations](../integrations.md) for how connectors, custom MCP servers, AIsa Ads and AIsa Social are used.

### App events

Configure the connector keys above. In the same OOMOL project, create an active [project webhook](https://oomol.com/docs/saas-webhooks/) for all connected accounts. Select `trigger.message` and all three auth types (`oauth2`, `api_key`, `custom_credential`). Use `https://<your-public-host>/eve/v1/app-events` without redirects. Copy the one-time signing secret into `OOMOL_WEBHOOK_SECRET` for Eve and redeploy. Keep development and production projects separate. Accounts routed to a dedicated webhook need the same settings there.

Ask Setall in chat to watch a connected account. Create a new item after the initial read and check **Deliveries** and [Automations](../scheduled-tasks.md#event-handlers). OOMOL charges for delivered events. Its Console sample checks signing but sends a connection event, which Setall ignores.

## Billing

Billing is off unless `WAKA_BILLING=1`. See [Billing](../billing.md).

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_BILLING` | Optional | Exactly `1` enables credits, the billing page and its API, and the per-turn credit hook. Anything else leaves billing off. |
| `WAKA_CREDIT_USD` | Optional | US dollars per credit. Default `0.0025`. Must be a positive decimal; the build and the app start fail otherwise, and an empty value is invalid rather than the default. |
| `WAKA_CREDIT_MARKUP` | Optional | Multiplier applied to model cost. Default `1`. Must be a decimal of at least 1; validated like `WAKA_CREDIT_USD`. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Optional | Both enable Stripe subscriptions and payments. Use a test-mode key in development. |
| `STRIPE_PIX_PORTAL_CONFIGURATION_ID` | Optional | Stripe billing-portal configuration used for Pix subscriptions in BRL. Without it, the Pix portal is unavailable. |
| `WAKA_ONE_TIME_TOP_UPS` | Optional | Exactly `1` shows one-time top-up packs. |
| `WAKA_STARTER_USD` | Optional | Starter credit in US dollars that an eligible team gets at once ([credits.ts](../../packages/db/src/credits.ts)). Default `2.5`. A non-negative decimal with at most six fractional digits; the app start fails otherwise. `0` grants nothing for this stage. The four starter amounts also set the free plan figures on the pricing page at build time. See [billing.md](../billing.md#balance-and-zero-balance). |
| `WAKA_STARTER_SLACK_USD` | Optional | Shared starter credit unlocked once when the team connects Slack or Microsoft Teams. Default `10`. Validated like `WAKA_STARTER_USD`. |
| `WAKA_STARTER_CHAT_APP_USD` | Optional | Starter credit unlocked when a member links WhatsApp, Telegram or iMessage. Default `2.5`. Validated like `WAKA_STARTER_USD`. |
| `WAKA_STARTER_TEAM_USD` | Optional | Starter credit unlocked when two members have verified non-placeholder email addresses or the team has a paid plan. Default `10`. Validated like `WAKA_STARTER_USD`. |
| `WAKA_STARTER_HOURLY_CAP_USD` | Optional | Site-wide rolling 1-hour cap in US dollars on starter credit issuance. Unset or `0` disables the circuit breaker. Validated like `WAKA_STARTER_USD`. When reached, new teams are created without starter eligibility and pending stage grants pause until the rolling total falls below the cap. |
| `WAKA_BLOCKED_STARTER_EMAIL_DOMAINS` | Optional | Comma-separated additions to the built-in disposable and alias [starter offer exclusion list](../../packages/db/src/starter-claim.ts). Includes subdomains. Does not prevent team creation. |
| `WAKA_STARTER_CLAIM_SECRET` | Optional | HMAC-SHA256 secret for the `starter_credit_claim` digests of identities, email domains, workspaces and chat accounts, and for the 24-hour starter IP check. Resolution order: `WAKA_STARTER_CLAIM_SECRET`, then `BETTER_AUTH_SECRET`, then a key derived from the `DATABASE_URL` password (at least 12 characters). |
| `WAKA_STARTER_CLAIM_PREVIOUS_SECRET` | Optional | Comma-separated previous HMAC secrets checked on lookup during `WAKA_STARTER_CLAIM_SECRET` key rotation. |
| `WAKA_SALES_URL` | Optional | Contact link shown on the billing page. |

## Observability and analytics

See [Observability](../observability.md).

| Variable | Required | What it does |
| --- | --- | --- |
| `WAKA_AGENT_TELEMETRY` | Optional | [Agent lifecycle logs](../observability.md#agent-lifecycle-logs) are on by default. Set to `0` or `false` to turn them off (case-insensitive, whitespace trimmed). |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Optional | OTLP/HTTP base URL. Setting it (or the traces endpoint, or `VERCEL_OTEL_ENDPOINTS`) turns on web trace export. Setting it (or the logs endpoint) also turns on [event logs](../observability.md#event-logs), sent to `<url>/v1/logs`, and [alert metrics](../observability.md#alert-metrics), sent to `<url>/v1/metrics`. No trailing slash. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Optional | Full traces URL; also turns trace export on. |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Optional | Full logs URL; turns event logs on. |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | Optional | Full metrics URL; turns alert metrics on. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Optional | Auth headers, for example `Authorization=Bearer%20<token>` (percent-encode spaces). |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | Optional | `http/protobuf` (default) or `http/json`, for traces. Event logs and alert metrics always use `http/protobuf`. |
| `OTEL_SERVICE_NAME` | Optional | Default `waka-web`. |
| `OTEL_SDK_DISABLED` | Optional | `true` turns trace, log and metric export off. |
| `OTEL_TRACES_EXPORTER` | Optional | `none` turns trace export off. |
| `OTEL_LOGS_EXPORTER` | Optional | `none` turns event logs off. |
| `OTEL_METRICS_EXPORTER` | Optional | `none` turns alert metrics off. |
| `OTEL_RESOURCE_ATTRIBUTES` | Optional | Extra resource attributes for traces, read by the OpenTelemetry SDK. |
| `POSTHOG_KEY`, `POSTHOG_HOST` | Optional | Server-side PostHog project key and ingestion host. Both are required; either missing disables server events. |
| `WAKA_GOOGLE_ADS_ATTRIBUTION` | Optional | Set to `1` with both server PostHog variables at build time and runtime to offer [Google Ads attribution](../observability.md#google-ads-attribution) on the public site. Redeploy after changing it. |
| `WAKA_META_ADS_ATTRIBUTION` | Optional | Set to `1` with both server PostHog variables at build time and runtime for [Meta Ads attribution](../observability.md#meta-ads-attribution). This also gates the optional Pixel on consent. Redeploy after changing it. |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | Optional | Browser PostHog key and host. Both are required. Inlined at build time: redeploy after changing them. |
| `NEXT_PUBLIC_META_PIXEL_ID` | Optional | Numeric Meta Pixel/Dataset ID for `PageView` and `CompleteRegistration`, distinct from the ad account ID. See [Pixel modes](../observability.md#meta-pixel). Inlined at build time: redeploy after changing it. |
| `GOOGLE_SITE_VERIFICATION` | Optional | Google Search Console HTML-tag verification token, rendered as `<meta name="google-site-verification">`. |
| `WAKA_SPEED_INSIGHTS` | Optional | Exactly `1` mounts Vercel Speed Insights on every page. Static pages read it at build time: redeploy after changing it. Billing follows your Vercel plan. |

### Agent traces

Set `WAKA_AGENT_TRACES_ENDPOINT` to the full URL of an OTLP/HTTP traces endpoint to enable [agent traces](../observability.md#agent-traces). Put credentials in `WAKA_AGENT_TRACES_HEADERS`, in the OpenTelemetry header format: comma-separated `key=value` pairs with percent-encoded values, for example `Authorization=Bearer%20<token>`. Only these headers are sent; the `OTEL_EXPORTER_OTLP_*` variables for request traces, logs and metrics do not apply. Any OTLP backend works. For PostHog AI observability, use PostHog's AI OTLP traces endpoint for your region and the project token as the bearer token. Web-search queries and sources are exported; chat content and other tool payloads are omitted by default. Set `WAKA_TRACE_CONTENT=full` to include them. Any other value uses the default. With full content, set `WAKA_TRACE_EXCLUDED_SERVICES` to a comma-separated list of connected service IDs, such as `quickbooks,gmail`, to [withhold the content of teams that connect them](../observability.md#services-excluded-from-full-content). On Vercel, the same list also keeps the conversations of those teams out of Agent Runs, with or without full content. Redeploy after changing either variable. Use separate development and production projects. The production privacy policy must cover conversation processing before enabling it.

## Vercel-provided

Vercel sets these. Leave **OIDC** and **system environment variables** enabled on the project; the build exits when `VERCEL=1` but `VERCEL_ENV` is not `production` or `preview`.

| Variable | What it does |
| --- | --- |
| `VERCEL` | `1` on Vercel. Selects the Vercel sandbox and S3 role credentials, the serverless Chromium for PDF export, and the hosted storage checks. |
| `VERCEL_ENV` | `production` or `preview`. Selects the build behavior above, the origin fallback, the `deployment.environment.name` trace attribute, and the sign-in-code rate limit (Production only). |
| `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_BRANCH_URL`, `VERCEL_URL` | Host names used to derive the public origin when `BETTER_AUTH_URL` is unset. On Preview, the branch and deployment origins are both trusted for sign-in. |
| `VERCEL_OIDC_TOKEN` | Credentials for AI Gateway, the Vercel sandbox, and the AWS role. Its plan claim selects the reminder cadence. |
| `VERCEL_OTEL_ENDPOINTS` | Set by a Vercel observability integration; turns on web trace export. |

## Docker Compose

Read by [`docker/docker-compose.yaml`](../../docker/docker-compose.yaml) and [`docker/entrypoint.mjs`](../../docker/entrypoint.mjs), not by the app. See [Run with Docker Compose](../../docker/README.md#configuration).

| Variable | What it does |
| --- | --- |
| `WAKA_BIND`, `WAKA_PORT` | Host address and port the app is published on. Defaults `127.0.0.1` and `3000`. |
| `WAKA_IMAGE` | Name of the app image Compose builds and runs. Default `openwaka:local`. |
| `WAKA_SECRETS_DIR` | Directory of the stack's generated secrets. The Compose file sets it; the entrypoint fills `DATABASE_URL`, `BETTER_AUTH_SECRET` and the storage connection from it when they are unset. |

## Local development and tests

None of these belong on a deployment.

| Variable | Used for |
| --- | --- |
| `WAKA_DEV_HEADER_AUTH` | `1` or `true` lets requests authenticate with an `x-waka-user-id` header. Ignored when `NODE_ENV=production`. Insecure; local only. |
| `WAKA_DEV_DEMO_USER_ID`, `WAKA_DEV_DEMO_ORG_ID` | Default user and team for header auth. |
| `WAKA_MCP_ALLOW_PRIVATE` | `1` lets custom MCP servers use HTTP and private addresses. |
| `WHATSAPP_API_URL` | Overrides the WhatsApp Graph API origin. Read by the `@chat-adapter/whatsapp` package, not by repository code; the e2e stack points it at a local fake. |
| `CHROME_PATH` | Chrome executable for Docs PDF export (and for e2e browsers). Default: a system Chrome or Chromium. Vercel uses a bundled Chromium. |
| `PORT` | Dev server port; also the `BETTER_AUTH_URL` fallback. |
| `NODE_ENV` | Set by Next.js. `production` disables the dev-only helpers. |
| `WAKA_NEXT_DIST_DIR`, `WAKA_LOW_MEMORY_DEV` | Alternate Next.js output directory (used by e2e) and a lower-memory dev mode (`1`). |
| `STRIPE_API_URL` | Points the Stripe client at a local fake. Must be a local HTTP origin; anything else throws. |
| `OVERRIDE_BOTID_SERVER_URL` | Read by the `botid` package; tests point it at a local fake. |
| `WAKA_E2E_DATABASE_URL` | Local Postgres for `pnpm e2e` in CI. Local addresses only. |
| `WAKA_E2E_RESEND_ORIGIN`, `WAKA_E2E_GITHUB_ORIGIN`, `WAKA_E2E_TELEGRAM_ORIGIN`, `WAKA_E2E_SLACK_ORIGIN`, `WAKA_E2E_GATEWAY_ORIGIN` | Local fakes that [fetch-redirect.mjs](../../scripts/e2e/fetch-redirect.mjs) substitutes for Resend, GitHub archives, the Telegram and Slack APIs, and the Vercel AI Gateway. `WAKA_E2E_SLACK_ORIGIN` also supplies the browser’s Slack OAuth authorize origin in the local stack. It refuses non-local origins and refuses to run in production. |
| `WAKA_E2E_MODEL`, `WAKA_E2E_FAKE_MODEL`, `WAKA_E2E_MODEL_LOG` | Model selection and call counting for [whatsapp-eve.mjs](../../scripts/e2e/whatsapp-eve.mjs). |
| `NODE_TEST_CONTEXT` | Set by `node --test`; with `DATABASE_URL`, makes the database client refuse any database that is not a local `waka_test_*` one. |
| `WAKA_REAL_GITHUB_SKILL` | `1` runs the public GitHub skill import test against a real repository and checks that installation uses the previewed commit. |
| `WAKA_REAL_S3`, `WAKA_REAL_CONNECTOR`, `WAKA_REAL_CONNECTOR_LOCALE`, `WAKA_REAL_OAUTH_CONFIG`, `WAKA_REAL_STRIPE`, `WAKA_SANDBOX_REAL` | `1` enables the matching real-service tests, which need development credentials. See [Testing](../testing.md). |
| `WAKA_BROWSER_REAL` | `docker` or `vercel` runs the [real cloud browser test](../testing.md#real-service-tests) in that sandbox. |
| `WAKA_E2E_BROWSER_CLI` | Path of a script that replaces the browser in the browser sandbox during `pnpm e2e` ([fake-browser.mjs](../../scripts/e2e/fake-browser.mjs)). |
| `WAKA_E2E_BROWSER_WAIT_MS` | How long the cloud browser waits for the person during `pnpm e2e`, instead of 14 minutes. |
| `OOMOL_E2E_CONNECTION_REQUEST_ID`, `OOMOL_E2E_DISCONNECT` | Inputs for the real OOMOL connection test. |
| `VERCEL_PROJECT_ID`, `VERCEL_TEAM_SLUG`, `VERCEL_TOKEN` | Used by `pnpm waf` ([vercel-waf.mjs](../../scripts/vercel-waf.mjs)), a maintainer script that is not needed to self-host and that [runs after each green push to `main`](../auth-and-teams.md#rate-limiting-and-bot-protection): the target project, its team (optional) and the API token (the local Vercel CLI login also works). |
| `VERCEL_REPORT_ORG_ID`, `VERCEL_REPORT_PROJECT_ID`, `VERCEL_REPORT_SCOPE` | Preview project and optional scope for [publish-report.mjs](../../scripts/e2e/publish-report.mjs). See [Testing](../testing.md#reports). |
| `NEXT_TELEMETRY_DISABLED` | Next.js standard; the e2e stack sets it. |

### Conversation memory

Conversation memory is available automatically to existing and newly created organizations using the configured workspace store. Each turn derives the organization ID from the authenticated session and verifies membership before accessing memory. On Vercel, memory uses the existing workspace S3 bucket and IAM role. The server must be able to read and conditionally write `_eve-memory/v1/*`. Keep this prefix outside sandbox session policies. For local development the existing `WAKA_LOCAL_BLOB_DIR` is also supported.

For Slack, apply the [bot manifest](slack-app-manifest.yaml) and reinstall the app to grant `channels:read`, `groups:read`, `im:read` and `mpim:read`. These scopes identify the actual conversation audience. If Slack cannot establish it, organization and personal memories are unavailable. The manifest also requests `channels:join` for [admin-selected public channels](../channels.md#slack), `canvases:read` and `canvases:write` for Slack canvases, and `lists:read` and `lists:write` for Slack Lists. Opening group DMs needs `mpim:write`. Reading reactions needs `reactions:read`. Public search needs `search:read.public`, `search:read.files` and `search:read.users`. Have a team admin reconnect Slack once after granting these scopes.
