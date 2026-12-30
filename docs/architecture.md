# Architecture

OpenWaka is one Next.js application that hosts both the team console and the agent. People talk to the agent (Waka) in web chat, WhatsApp, Telegram, iMessage, email, Slack and [Microsoft Teams](channels.md#microsoft-teams-installation). Each admitted message becomes an agent turn that can use tools, team files and connected services.

[Technology choices](#technology-choices) · [Dependency security](#dependency-security) · [Data and permissions](#data-and-permissions) · [Runtime diagram](#runtime-diagram) · [Dependency catalog](dependencies.md)

## Technology choices

[![OpenWaka connects a Next.js and React console, an Eve agent on Vercel Workflow, PostgreSQL and S3 storage, and external model and tool providers.](images/technology-stack.svg)](images/technology-stack.svg)

| What you need | Technology | How OpenWaka uses it |
| --- | --- | --- |
| A console and API in one project | [Next.js](https://nextjs.org/) · [React](https://react.dev/) · [TypeScript](https://www.typescriptlang.org/) | The [App Router](../apps/web/app) serves the [interface](../apps/web/components) and HTTP routes. [Shared code](../apps/web/lib) handles the operations behind them. |
| Team identity | [Better Auth](https://www.better-auth.com/) | The session selects an active team. [Server checks](../apps/web/lib/api/org-context.ts) verify membership and admin rights on each protected request. |
| Conversations that can pause | [Eve](https://www.npmjs.com/package/eve) · [Vercel Workflow](https://useworkflow.dev/) | [Agent turns](agent.md) can wait for a member to approve a tool call. [`withEve`](../apps/web/next.config.ts) serves the agent at `/eve/v1/*` in the same Vercel project. |
| Messages across channels | [Chat SDK](https://chat-sdk.dev/) | [Channel handlers](../apps/web/agent/channels) resolve the sender and reply destination. PostgreSQL stores chat state and locks. |
| Model access | [AI SDK](https://ai-sdk.dev/) · [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) | The [agent](../apps/web/agent/agent.ts) selects a model at runtime. [WhatsApp voice notes](../apps/web/agent/lib/whatsapp-files.ts) use a separate transcription model. |
| Shared records | [Drizzle](https://orm.drizzle.team/) · [PostgreSQL](https://www.postgresql.org/) · [Neon](https://neon.com/) | [`@waka/db`](../packages/db) gives the console and agent one schema and query layer for teams, tasks, billing and integration settings. |
| Durable files and isolated commands | [Amazon S3](https://aws.amazon.com/s3/) · [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) | [Object storage](../packages/db/src/object-store.ts) holds files, skills and Doc versions. A [session policy](../packages/db/src/sandbox-credentials.ts) restricts which paths the shell can mount. |
| Connected accounts and tools | [OOMOL connectors](integrations.md#connectors) ([OpenConnector](https://github.com/oomol-lab/open-connector)) · [Model Context Protocol](https://modelcontextprotocol.io/) | The [connector client](../packages/connector-client) calls connected apps and team-configured MCP servers. The agent checks [approval rules](security.md#actions-that-need-a-members-approval) before dispatch. |
| Apps for iOS, Android, macOS and Windows | [Native Shell](https://github.com/longbridge/nsh) | The [native client](channels.md#native-client) shows web chat and [jobs](channels.md#jobs), the team, chat apps, integrations and Docs. [`@waka/protocol`](../packages/protocol) is [all it shares](#native-client) with the web app. |

Production deployments require Vercel. Local development uses Docker and a [local file store](../apps/web/lib/api/blob-runtime.ts) but still needs AI Gateway for model replies, unless `WAKA_MODEL_BASE_URL` points at your own OpenAI-compatible endpoint. The [Docker Compose stack](../docker/README.md) runs the app, PostgreSQL, S3-compatible storage and the sandbox on one machine for a trial, with the same need for AI Gateway. See [hosting requirements](../README.md#deploy-on-vercel) and the [full dependency catalog](dependencies.md) for package versions, local patches and security advisories.

## Dependency security

<!-- npm-audit:start -->
**⚪ Stale** · The lockfile changed. Last attempt 2026-12-28 12:00 UTC. Run pnpm docs:security to refresh. [Daily reports](https://github.com/openwaka/openwaka/actions/workflows/dependency-audit.yml?query=branch%3Amain)
<!-- npm-audit:end -->

[Affected versions and fixes](dependencies.md#npm-advisories) · [Full catalog](dependencies.md) · [How the report is updated](testing.md#dependency-catalog)

## Data and permissions

Suppose you ask in web chat, **“Save a draft thanking Jo for the proposal, then send it.”** With a connected mailbox, the draft and the send are separate operations.

| Step | Who receives data | What controls access |
| --- | --- | --- |
| Identify the sender | The app looks up your active team and membership in PostgreSQL. | [Web chat](../apps/web/agent/lib/web-member.ts) requires a valid session and team membership. |
| Write the reply | AI Gateway routes the prompt and relevant context to the model provider. This can include files or tool results. | [Model processing](privacy.md#services-openwaka-uses-to-work) happens even when optional telemetry is off. |
| Save the draft | OOMOL forwards the draft to the connected mail service. | Waka resolves an [authorized account](integrations.md#who-can-use-an-account). Saving a draft can run without a separate prompt. |
| Send the email | The mail service delivers the message to Jo after approval. | The [connector checks](../apps/web/agent/lib/connector-approval.test.ts) distinguish saving from sending. Declining stops the send. It leaves the saved draft in the mailbox. |

### Before you deploy

- **Tools.** Some writes, including routine CRM updates, can run directly. An MCP server's tool annotations, or the [team's setting](integrations.md#how-tools-reach-a-turn) for the tool, affect whether Waka asks. Scheduled runs cannot approve actions. They can take those [approved with the task](scheduled-tasks.md#actions-approved-with-the-task).
- **Files and network.** The [sandbox](security.md#what-the-sandbox-can-reach) can access the internet. It gets temporary credentials for authorized mounts. External rooms without [Slack Connect permissions](channels.md#slack-connect-permissions), guest or unverified Slack and Teams rooms get scratch space without those credentials.
- **Secrets and logs.** OOMOL holds connected account tokens. OpenWaka stores custom REST API and MCP credentials encrypted in PostgreSQL. [Telemetry exports](privacy.md#telemetry-exports-all-off-by-default) start disabled. [Server logs](privacy.md#server-logs-on-by-default-stay-on-your-host) start enabled.

See [where credentials live](security.md#where-credentials-live) and [which services receive data](privacy.md#services-openwaka-uses-to-work) for details.

## Runtime diagram

The diagram predates the switch from Langfuse to [standard OpenTelemetry agent traces](observability.md#agent-traces). Trace export is optional.

[![OpenWaka system architecture showing how the Next.js console and four chat channels connect to Eve, AI Gateway, external tools, PostgreSQL, S3 and Vercel Sandbox](images/openwaka-runtime.png)](images/openwaka-runtime.png)

The console and the agent share code and data: the console reads and writes the same Postgres rows and object keys the agent uses (skills, scheduled tasks, connections, MCP servers, billing).

## Request flow per channel

Each channel is an Eve channel in [`agent/channels/`](../apps/web/agent/channels). A handler authenticates the sender, turns the message into a session input with an auth principal (`memberAuth` in [`whatsapp-auth.ts`](../apps/web/agent/lib/whatsapp-auth.ts)), and posts the reply when the turn produces text. Setup and limits per channel are in [channels.md](channels.md).

| Channel | Endpoint | Sender resolved by | Reply |
| --- | --- | --- | --- |
| Web chat, also in the [native client](../apps/client) | `POST /eve/v1/web` (send), `GET /eve/v1/web` (history) | The Better Auth session (a cookie, or the client's [bearer token](auth-and-teams.md#signing-in-to-the-native-client)) and the console's active team ([`web-member.ts`](../apps/web/agent/lib/web-member.ts)). No signed-in member gets `401`. Each member has a main chat and a [thread per web goal](channels.md#web-chat), private until the owner adds people. | Streamed in the same HTTP response as text, followed by any open approval or question as numbered options. |
| WhatsApp | `GET`/`POST /eve/v1/whatsapp` | The sender's `WhatsappBinding` ([`whatsapp-intake.ts`](../apps/web/agent/lib/whatsapp-intake.ts)). A one-time link code links an account; an unlinked sender gets a sign-in link; unsupported regions get a notice. | One message per completed reply through the WhatsApp Cloud API ([`whatsapp.ts`](../apps/web/agent/channels/whatsapp.ts)). Files go out with `send_file`. |
| Telegram | `POST /eve/v1/telegram` | The sender's `TelegramBinding`, private chats only ([`telegram-intake.ts`](../apps/web/agent/lib/telegram-intake.ts)); `/start <code>` links an account. Approval buttons are accepted from linked members only. | One Telegram message per completed reply. |
| iMessage | `POST /eve/v1/imessage` | The sender's `ImessageBinding`, 1:1 chats only ([`imessage-intake.ts`](../apps/web/agent/lib/imessage-intake.ts)). Webhooks come from one provider, [Linq](https://linqapp.com) or [Photon](https://photon.codes), and are signed. A one-time link code plus a YES reply links a phone number or Apple ID. | One message per completed reply through the provider's API ([`imessage.ts`](../apps/web/agent/channels/imessage.ts)). Approvals are typed replies. |
| Email | `POST /eve/v1/email` | The verified login email of one member, with a [sender check or private confirmation](channels.md#which-mail-is-accepted) ([`email-auth.ts`](../apps/web/agent/lib/email-auth.ts)). Received through [Resend](channels.md#email). Unknown senders get a sign-in link at most once a day. | One email per completed reply, to the sender only. Approvals are typed replies or a [web page](channels.md#email-approvals). |
| Slack | `POST /eve/v1/slack` | A verified account already on the connected team or an auto-created Slack-only membership ([`slack-member.ts`](../apps/web/agent/lib/slack-member.ts)). Direct messages, `@` mentions, followed threads and [opt-in channel replies](channels.md#thread-behavior). [Slack Connect](channels.md#slack-connect-permissions) can also admit external mentions as a team service. | Same thread, with [private review](channels.md#replies-files-and-approvals) by default for external or unverified rooms. |

After authentication the principal carries `orgId`, `userId` and `memberId`. Everything downstream (tools, files, connectors, credits) is scoped to that team and member. [`identity.ts`](../apps/web/agent/lib/identity.ts) defines the identity shape and which chat a scheduled task posts back to.

Chat SDK keeps subscriptions, locks and thread history for the channels in `chat_state_*` tables, namespaced by a key prefix per channel.

### Native client

The [native client](../apps/client) draws its own screens in [Native Shell](https://github.com/longbridge/nsh)'s TSX, which does not mix with React, so it shares no pages or components with the web app. The two share only [`@waka/protocol`](../packages/protocol): parsers, approval texts and the [answers of the API routes](../packages/protocol/src/api.ts), with no screens and no runtime dependencies. The web app imports it by name and the client by relative path, because the client's CI jobs and Native Shell install no npm packages; the [headless job](../.github/workflows/client.yml) checks out only these two folders, so any other import fails there. Routes check their answers against these types with `satisfies`, and a field stays for as long as installed apps read it, because they are not redeployed with the server.

## Data model

[`schema.ts`](../packages/db/src/schema.ts) is the source of truth. Existing databases with the four completed entries in `_prisma_migrations` register the baseline under `drizzle.__drizzle_migrations`. A different legacy history stops the migration before any changes. Fresh databases execute the baseline. Better Auth owns the first group; keep those structures unchanged and add fields only through Better Auth's `additionalFields`.

| Model | Purpose |
| --- | --- |
| `User` | A person. Also stores their time zone and interface locale. |
| `Session` | A Better Auth session of a browser or a [native client](channels.md#native-client). Holds the active team (`activeOrganizationId`). |
| `push_device` | The phone that a native client's session is on, for its [notifications](channels.md#phone-notifications). Deleted with the session. |
| `Account` | A Better Auth sign-in credential for a user (for example Google). |
| `Verification` | Better Auth one-time tokens, including email sign-in codes. |
| `Organization` | A team. Name, slug, logo, the agent's display name, its time zone, whether Waka [covers for absent teammates](channels.md#out-of-office-cover) and may [use websites](agent.md#cloud-browser), when a person last wrote, the shared invite-link token, the Stripe customer and auto top-up settings. |
| `Member` | A user's membership in a team. Role is `admin` or `member`. Optional `department` is self-reported in [Profile or private chat](auth-and-teams.md#account-settings) or on the [tools page of a Slack invitation](integrations.md#the-tools-page-of-a-slack-invitation), grants no access and is deleted with the membership. |
| `Invitation` | A pending email invitation to a team. |
| `WhatsappBinding` | Links a member to one WhatsApp account: hash of a pending one-time code, the linked WhatsApp user id, and when it was linked. |
| `TelegramBinding` | The same for a member's private Telegram chat. |
| `ImessageBinding` | Links a member to one phone number or Apple ID email on the deployment's iMessage line: hash of a pending code, the linked handle, the provider's chat, the line (the Photon project ID on shared lines) and when it was linked. |
| `CreditGrant` | One block of team credits (a starter stage, manual, subscription, top-up). Turns draw down `remainingMicros`. See [billing.md](billing.md). |
| `Subscription` | Stripe subscription state per team, maintained by the Better Auth Stripe plugin. |
| `workspace_usage_report` | Unused. Usage reports were removed; the table stays because dropping it is destructive. Rows are deleted with their team. |
| `aisa_async_job` | One asynchronous AIsa job or submitted social post per row: the team that submitted it, its hold, and its final cost once it settles. Deleted 90 days after closing. See [billing.md](billing.md). |
| `Reminder` | A scheduled task: instruction, structured schedule (`once`, `weekly`, `monthly`, `interval`), time zone, visibility (`personal` or `org`), context mode (`conversation` or `task`), status and `nextRunAt`. See [scheduled-tasks.md](scheduled-tasks.md). |
| `ReminderOccurrence` | One run slot of a task (scheduled or manual) and its outcome. |
| `reminder_tool_consent` | One connector action [approved with a scheduled task](scheduled-tasks.md#actions-approved-with-the-task): account, sign-in at approval, fixed inputs, names of the inputs a run fills in, and who approved. Foreign keys keep the task, account and approver in one team. Deleted when the approval ends or the task is cancelled, and with the task, account, membership or team. |
| `proactive_routine_state` | The schedule and pause state of a team's two [System routines](scheduled-tasks.md#system-routines), one row per routine. Deleted with the team. |
| `Connection` | One connector account (OOMOL) owned by the team or by a member. See [integrations.md](integrations.md). |
| `connection_member_access` | The teammates a member shares one of their connector accounts with. |
| `browser_sign_in` | A website the [cloud browser](agent.md#stay-signed-in) stays signed in to for one member: its encrypted state and the hosts it may reach. One row per team, person and site. |
| `activity_item` | How a member's approvals and goal questions ended, with the first line that was asked, and which items they opened, dismissed or removed on the [Activity page](channels.md#activity-page). Deleted after 12 months or with the membership. |
| `CustomApi` | Team [REST configuration](integrations.md#custom-rest-apis), sealed credentials and setup link state. |
| `McpServer` | A custom team MCP server: URL and encrypted headers or OAuth grant. |
| `service_tool_policy` | Per-tool permission overrides (`off`, `auto`, `ask`) for connected accounts, custom REST APIs, MCP servers, social and ad accounts. Deleted with their team, account, API or server. |
| `ConnectorRevocation` | A record, written by a database trigger, of remote connector authorizations to revoke after a connection row is deleted or replaced. Holds identifiers only, no credentials. |
| `TeamsConnection` | One Microsoft tenant per team and one team per tenant. The installation ID changes on reconnect. The installer reference clears on user deletion, and team deletion cascades. Bot ID and service URL remain empty until verified activity is available. `allowExternalConnections` (off by default) opens connections marked for external channels in [external rooms](channels.md#external-teams-text-preview). |
| `TeamsAccessEntry` | A person [allowed or blocked](channels.md#internal-teams-message-adapter) in Teams for one installation, by lower-case email. Deleted with the installation. |
| `TeamsRoom` | A Teams channel or group chat Waka was added to or used in. A channel has its team's ID and an optional default model, a group chat has neither. Names are read live. Deleted when Waka leaves the team or chat, the channel is deleted or the installation is removed. |
| `SlackConnection` | The team's internal Slack app installation, with unique Slack workspace and app IDs, encrypted credentials and workspace-level external-channel settings. |
| `SlackChannelPolicy` | Per-channel [Slack Connect permissions](channels.md#slack-connect-permissions), model and opt-outs from default [replies without an @mention](channels.md#chats) in internal channels, scoped to the connected team and workspace. |
| `Chat` | A conversation row per team, platform (`whatsapp`, `web`, `telegram`, `slack`, `imessage`) and destination. [Scheduled Slack destinations](scheduled-tasks.md#delivery) can be threads, DMs or top-level channels and use a member ID or, for team-owned external tasks, the installation ID as their thread root. |
| `chat_participant` | A member added to one [shared web goal](security.md#shared-web-goals), who added them and when. Deleted with the conversation, the membership or the team. |
| `Message` | Rows for scheduled-run segments (trigger and result) and per-turn charge rows carrying `costMicrosUsd`. Used by run history and usage views. Chat transcripts themselves live in `chat_state_*`. |
| `skill_submission` | A team skill a member [submitted to the admins](skills.md#a-members-draft): name, description, the app they asked on, status (`pending`, `published`, `returned`, `replaced`), who decided and the reason for a return. The files are in object storage until the decision. Deleted with the team. |
| `Doc` | A published document or Site with a title, visibility (`specific`, `team` or `public`) and an optional creator. Team service publications have no user ID. |
| `DocVersion` | An immutable version with a number, size, SHA-256 of the stored HTML, source format and source fingerprint. |
| `DocVersionSource` | One [live data](#live-data-in-docs) source of one version: what a member approved, its schedule and the last rows. Deleting the version, the member or the account deletes the row. |

The following tables belong to Chat SDK's Postgres state adapter (`@chat-adapter/state-pg`), which uses the app's own connection pool:

| Table | Purpose |
| --- | --- |
| `chat_state_subscriptions` | Threads the bot is subscribed to. |
| `chat_state_locks` | Per-thread locks. |
| `chat_state_cache` | Key-value cache. OpenWaka also stores the [entries below](#openwaka-entries-in-chat_state_cache) here. |
| `chat_state_lists` | Ordered lists such as thread message history. |
| `chat_state_queues` | Queued inbound messages per thread. |

### OpenWaka entries in `chat_state_cache`

One row per key prefix, in alphabetical order, so that branches adding entries rarely touch the same line.

| Key prefix | Content |
| --- | --- |
| `aisa-sign-in` | Open [ad and social sign-ins](integrations.md#connecting-and-disconnecting). |
| `browser-live` | Running [cloud browsers](agent.md#live-view-and-take-over) (encrypted). |
| `connect-origin` | The chat behind each open [connect link](integrations.md#connecting-an-account). |
| `connector-room-sign-in` | The Slack threads where a member's [sign-in covers reads](integrations.md#how-the-agent-uses-connectors) (hashed, 30 days). |
| `goal-reply` | [Gmail reply receipts](scheduled-tasks.md#goals) keyed by a hash of goal, connection and message IDs for 24 hours. |
| `openwaka:ai` | The last AI provider setup error, shown on the Chat apps page. |
| `openwaka:doc-opened` | When a Doc was last opened, never by whom. |
| `openwaka:doc-request:{memberId}` | [Who asked to open a Doc](#requests-to-open-a-doc) and the answer, for 14 days. |
| `openwaka:doc-request-sent:{userId}` | Doc IDs a signed-in user asked to open and the initial request timestamp, for 14 days, for **Sent by you** on the [Activity page](channels.md#activity-page). |
| `openwaka:first-question` | [Last private message before linking](channels.md), keyed by a hash of the channel and sender. Encrypted text or a resend marker, valid for one hour. |
| `openwaka:quiet-task` | [Questions about unread tasks](scheduled-tasks.md#tasks-nobody-reacts-to). |
| `openwaka:run-notice` | The [failures a task's creator was told about](scheduled-tasks.md#a-slack-destination-that-fails). |
| `openwaka:slack-purge` | Pending [Slack purges](channels.md#slack). |
| `openwaka:stopped-notice` | The conversations of the notices about [stopped task runs](scheduled-tasks.md#continuing-a-stopped-run). |
| `openwaka:stopped-request` | [Chat requests that wait for credits](billing.md#requests-that-continue-after-a-top-up) (encrypted). |
| `openwaka:stopped-run` | The steps of [stopped task runs](scheduled-tasks.md#continuing-a-stopped-run) (encrypted). |
| `openwaka:usage-alert` | The balance that [usage alerts](billing.md#emails) measure against and the alerts already sent. |
| `openwaka:waiting-approval` | Open approval cards of the [Activity page](channels.md#activity-page). |
| `private-chat:{memberId}` | The session behind [a member's private chat](channels.md#continuing-from-another-chat-app): the encrypted session and sender identity, without message text. It goes when the session ends, 30 days after the last message, or with the member or team. |

The Drizzle schema includes CHECK constraints and partial unique indexes. PostgreSQL trigger functions and triggers live in the baseline SQL.

## Files and sandbox

Each chat session gets a sandbox (Vercel Sandbox on Vercel, Docker locally and in the [Docker Compose stack](../docker/README.md#sandbox)). On Vercel it mounts the team's files at `/team` and the member's private files at `/member` from object storage, so the model sees one file tree in `bash` and in the file tools, and the console reads the same objects.

| Path the model sees | Storage key |
| --- | --- |
| `/team/…` | `{orgId}/team/…` |
| `/member/…` | `{orgId}/member/{userId}/…` |

Team skills live under `/team/skills/`. A sandbox never sees another member's space. The full table of roots, the working directories and the local-development difference are in [agent.md](agent.md#files-and-sandbox).

## Auth and teams

Sign-in uses Better Auth: email and password without a Resend key, email codes when a key is configured; Google, Slack, Apple, Microsoft Teams and AIsa sign-in when configured. The organization plugin provides teams, members and invitations. Teams have two roles, admin and member. Members join by email invitation, a shared invite link, or [signing in with Slack](auth-and-teams.md#joining-a-team-by-signing-in-with-slack) from the team's connected workspace. Chat channels recognise people through bindings (WhatsApp, Telegram, iMessage) or a verified email (Slack). Details are in [auth-and-teams.md](auth-and-teams.md).

## Billing and credits

When `WAKA_BILLING=1`, each team has a credit balance. An account’s first team is eligible for a starter offer unlocked in stages, and Stripe covers subscriptions and top-ups. Model and AIsa spend is deducted as the turn runs. A zero balance stops the turn at startup or after a charge. A chat request that stopped this way [continues by itself](billing.md#requests-that-continue-after-a-top-up) once credits arrive. With billing off, the Billing page returns 404 and turns are not gated. See [billing.md](billing.md).

## Scheduled tasks

Scheduled tasks are `Reminder` rows created in the console or by the agent in a web, WhatsApp, Telegram, iMessage or Slack chat. An Eve schedule ([`agent/schedules/reminders.ts`](../apps/web/agent/schedules/reminders.ts)) wakes up every minute (every 15 minutes on a Vercel Hobby plan), finds due slots, and starts a queued agent turn in the task's chat as the member who created it — sharing that chat's Eve session for personal tasks in conversation mode, and running in an isolated session for task-mode runs (every org-visible task, and personal tasks set to run separately). See [scheduled-tasks.md](scheduled-tasks.md).

## Published Docs

`Doc` and `DocVersion` model published documents and Sites. [`docKind`](../packages/db/src/doc-data.ts) labels a Doc as a Site if its current version has live sources or uses the `app` source format. HTML snapshots are stored in object storage at `{orgId}/docs/{docId}/{version}/index.html` and checked against the stored size and SHA-256.

- Members can ask Waka in any chat channel to create, find, read, or update a Doc. The [`publish_doc`, `list_docs`, and `read_doc` tools](../apps/web/agent/tools/docs.ts) render Markdown (GFM, Shiki code cards, Mermaid diagrams and charts, HTTPS or local `assets/*` images, and optional downloadable attachments) as styled standalone HTML snapshots, support versioned in-place updates (with member approval when the target Doc is publicly shared), and return the reader URL. In every chat, including direct chats and team tasks, the [agent instructions](../apps/web/agent/instructions.md) deliver long reports, research and analyses as a new Doc with their data files as attachments unless the user asks for a file. New Docs default to team access, except in web goals: private in a goal that only its owner can see, and the goal's people in one [shared with chosen people](security.md#shared-web-goals). An interactive Doc stores a self-contained HTML source and a normalized UTF-8 snapshot. Publication adds the [Doc UI kit](../packages/db/src/doc-ui-kit.ts) (inline styles and a script that upgrades `<select>`) to the snapshot's head after the charset and before the author's tags, so the reader, HTML download and PDF look the same. `read_doc` returns the source without the kit. Existing versions keep their snapshots, and publishing unchanged source adds no version. For Markdown and HTML versions, `sourceFormat` selects `source.md` or `source.html`, the reader policy and the PDF renderer. Restoring a version restores its format.
- The [access checks](../packages/db/src/docs.ts) apply to the directory at `/pages`, search, totals, creator filters, history, drafts, downloads and the reader at `/p/{docId}`. For `specific`, only the active creator, team admins and selected current members have access. Other viewers get the same result as a missing Doc. Only the creator and admins may manage a Doc.
- [Doc grants](../packages/db/src/schema.ts) link a member to a Doc in the same team. Changing readers or leaving `specific` synchronizes grants under the Doc lock. Removing a member deletes their grants. Version updates leave sharing and the reader URL intact. A public link requires explicit confirmation.
- `app/api/docs/*` serves a Doc as JSON, raw HTML, an attachment and a PDF; `app/api/orgs/{orgId}/docs/*` lists, patches, restores and deletes. Public Docs are readable and exportable as PDF without signing in.
- With a [separate public origin](deploy/env.md#auth-and-email), public links use that host. Anonymous visits to public Docs on the app host redirect there. Team links, management and signed-in visits to the app stay on the app host. The [proxy](../apps/web/proxy.ts) forwards other paths on the share host to the app with a 308, preserving the path and query. The reader and its [read endpoints](../apps/web/lib/api/doc-access.ts) ignore sessions on the share host, so even a member can only read the latest public snapshot there.
- With [custom domains](deploy/env.md#custom-domains-for-public-docs) enabled, the creator or a team admin can connect a hostname from [Share](../apps/web/components/doc-share-dialog.tsx) on a public Doc, or on a Site with sign-in (also via `site_domain` in chat). One hostname selects one Doc or Site. Each can have several names within the shared team limit of 20. [Normalization](../apps/web/lib/api/doc-hostname.ts) converts IDNs to lowercase ASCII and rejects deployment hosts and any name below them, Vercel aliases, localhost, IPs and single labels. Unverified claims expire after two hours.
- The [management API](../apps/web/lib/api/doc-domains.ts) reserves the hostname in [`doc_domain`](../packages/db/src/schema.ts). Registration checks for existing project aliases and commits the team reservation before contacting Vercel to add the domain (on the shared Docs project for public Docs, or on `waka-site-<docId>` for Sites with sign-in). A conflict drops only the local reservation. An uncertain result, such as a timeout, marks it for cleanup (detaching public Docs; expiring Site claims while preserving `docId` so cleanup still finds the Site project). A successful check sets `verifiedAt` after team ownership, project verification and routing all pass, and for Sites with sign-in also registers `https://<hostname>` as a trusted Neon Auth origin. Removing a binding removes it from Vercel (and Neon Auth for Sites); deleting a Site removes its Vercel/Neon projects and its `doc_domain` rows. The daily Doc cleanup retries failures and collects detached or expired claims across both Docs and Sites. A new claim also releases an expired name on its prior project immediately.
- The [Vercel client](../apps/web/lib/api/doc-vercel.ts) uses the [project domains API](https://vercel.com/docs/rest-api/projects/add-a-domain-to-a-project), [routing recommendations](https://vercel.com/docs/rest-api/domains/get-a-domain-s-configuration). An address counts as live once it answers over HTTPS without a server error, so the token can stay limited to one project. Share distinguishes pending DNS and team proof, automatic certificate issuance and a live address. [Host isolation](security.md#published-doc-isolation) applies to every request. The root rewrites to the latest public reader. Changing access suspends the domain until the Doc is public again. Share still lists it, so it can be removed. A name Vercel cannot answer for shows its own failure and can be removed too.
- PDF export checks access before reading the cache. The first export renders the published HTML and stores a PDF next to that version's snapshot in object storage, outside the team and member file trees. Later exports use the stored PDF. A new publication has its own cache entry.
- The reader and [`delete_doc`](agent.md#tools) use [`deleteDoc`](../packages/db/src/docs.ts). Both check the current team and require the creator or a team admin. In chat, Eve keeps the title and visibility shown for each approval. A change to either before deletion requires fresh confirmation. The transaction checks both under the Doc lock. [`manage_doc`](agent.md#settings-from-chat) renames a Doc, restores a version or limits who can open it with the same rights, through the operations the management API uses.
- Deleting a Doc revokes access immediately and attempts to remove its files. If cleanup fails, `cleanupPending` is true. The [daily Eve schedule](../apps/web/agent/schedules/prune-doc-artifacts.ts) runs at 03:00 UTC and logs how many objects it removed. It collects Doc files at least 24 hours old whose version is missing, including leftovers from failed deletes, deleted teams and interrupted publications.
- In chat, members can ask for a Doc as a PDF using its reader link, ID or a title in the current team. [Agent tools](agent.md#tools)
- [`publishDoc`](../packages/db/src/docs.ts) in `packages/db` creates a Doc or a new version.

### Sites with sign-in

A Site that accepts and stores entries has `doc_version.source_format = 'app'`. Its [reader response](../apps/web/lib/api/docs-api.ts) includes `siteUrl` only for a member who can open the Doc, and `sitePreview` only for the creator or a team admin. Other formats return `null`. The live URL is always `https://waka-site-<docId>.vercel.app`, and an optional pending preview runs at `https://waka-prev-<docId>.vercel.app` against a separate Neon `preview` branch forked from production. The Site runs as a separate Next.js project with its own Neon database, supports custom domains wired to its Vercel project and Neon Auth trusted origins, and can display read-only [live data](../apps/web/lib/api/site-data-api.ts) from connected accounts via `liveData(name)` in the protected starter (`POST /api/sites/<docId>/data`, HMAC-signed with per-Site secret). Client rows are filtered server-side by `selection.accountField` (default-deny when omitted); disconnected or revoked accounts return `{ rows: [], updatedAt: null, stale: true, stopped: true }` without erroring. Public Doc sharing and PDF export are unavailable for this format.
- [Preview deployments](../apps/web/lib/api/sites.ts) store one pending archive (`<orgId>/docs/<docId>/preview.tgz` and `preview.json`) in the workspace blob store under the Doc prefix. Creating a preview clears any prior preview metadata, forks a fresh Neon `preview` branch, runs pending migrations there, replaces `waka_private.members` on the preview branch with only the creator and verified team admins (removing clients and non-admin teammates), and deploys a Vercel preview target with `WAKA_SITE_PREVIEW=1` and no webhook variables so preview tests never trigger chat notifications or modify live data. Promoting a preview validates `baseVersion` and `sourceSha256`, publishes that exact archive to production, and removes the preview alias, Neon branch and preview blobs. Discarding a preview removes the preview resources without touching production.

- [Publication](../apps/web/lib/api/sites.ts) reserves a Doc ID before provisioning. A failed first build leaves an unlisted Doc that its creator can retry with that ID and `expectedVersion: 0`. Each publication, preview, discard and Site deletion holds a shared organization-deletion lock (`waka:delete-org:<orgId>`) together with an exclusive per-Site lock (`waka:site:<docId>`), so different Sites in the same team can deploy concurrently while remaining mutually exclusive with team deletion and same-Site updates. External Vercel builds run outside the Doc row-lock transaction and Neon's members transaction, and membership changes (`lockOrganization`) pair the same shared organization-deletion lock with an exclusive membership lock (`waka:org-members:<orgId>`), so adding, removing or changing a teammate never waits on a Site build; the post-build commit re-syncs the latest team members before recording the version. When `WAKA_SITES_MAX_PER_ORG` is set, new Site creation also serializes on the team's quota lock before reserving a Doc ID. The Doc lock protects the creator or admin check and the expected version. A Doc cannot switch into or out of this format.
- The [hosting client](../apps/web/lib/api/site-hosting.ts) resumes by looking up exactly `waka-site-<docId>` in each provider. It binds the full hostname explicitly because automatic aliases can be shorter. A version commits only after its deployment reaches `READY`, is the live production deployment and `GET /sign-in` returns 200. Routing can take up to 40 seconds to settle. After a rollback Vercel stops assigning the address to new deployments, so Waka promotes the new one. A failed build leaves the previous deployment and version in place. If the sign-in check fails, Waka requests rollback to the previous deployment when one exists.
- Each version stores [`source.tgz`](../apps/web/lib/api/site-source.ts) and a small `index.html` with the title and Site link. Restoring a version redeploys its code with the current protected starter as a new version. The [starter](../site-starter) carries the console's theme, Inter and [UI components](../site-starter/components/ui). The starter supplies missing `app/brand.css` and `app/language.json` files and preserves existing ones. The [Site skill](../apps/web/agent/skills/site-with-login.ts) fills a missing or blank `language` with the primary content language or `auto` when unclear. [Sign-in](../site-starter/app/sign-in/page.tsx) uses a supported Site language first. With `auto`, an unsupported language or an older version restored without a language, it follows the browser, then falls back to English. A Site from before the kit therefore gets the current theme with its next publication, preview or restore, and a file of its own at the path of a starter component is replaced. Stored rows, applied migrations and current access stay in place. Database migrations commit separately before the build, so each must work with the previous code too.
- [Access sync](../apps/web/lib/api/sites.ts) copies verified, non-placeholder emails of current Doc readers to the Site. It runs on publish, sharing changes, membership changes including removal and departure, and in [daily maintenance](../apps/web/agent/schedules/prune-doc-artifacts.ts) at 03:00 UTC. It covers a Doc without a version when its database exists, because a first publication can go live and then fail to save. Joining through Slack or Microsoft sign-in syncs in the background, so a hosting failure never blocks the sign-in. Access changes and removal need only the provider settings and keep working for a team removed from `WAKA_SITES_ORGS`. Invited clients have separate account labels and get no Doc access from an invitation. See [Site isolation](security.md#sites-with-sign-in) and [chat notifications](scheduled-tasks.md#event-handlers).
- Deleting the Site permanently removes its Vercel and Neon projects, including stored data, before deleting the Doc and its webhook source. [Team and account deletion](auth-and-teams.md#self-service-account-and-team-deletion) use the same hosting cleanup for teams being deleted. A provider failure keeps the Doc for a retry. Missing resources count as removed. The daily file cleanup never infers that a hosted project can be deleted from the absence of a Doc.

### Requests to open a Doc

A signed-in person who cannot open `/p/{docId}` can press **Request access** there. The page then says the same sentence for every Doc ID. [Security](security.md#published-doc-isolation) explains what it must not reveal.

1. `POST /eve/v1/doc-access/request` checks the session and the input, records the requester's sent entry under `openwaka:doc-request-sent:{userId}` (preserving the first timestamp for 14 days, up to 10/day) before any Doc lookup, answers 202 and does the rest [after the response](../apps/web/agent/channels/doc-access.ts). Nothing happens for a missing Doc, for someone who can already open it or for someone outside its team. The route is in the agent because a request writes to other people's chats.
2. [The creator decides](../apps/web/agent/lib/doc-access.ts). When they left the team, or an automation made the Doc, up to five of the earliest admins do. Each gets one card with the Doc's title, the person's name and email address, **Allow viewing** and **Don't allow**. It goes to web chat, and to the first app that takes it: Slack, then Teams, then Telegram or iMessage as a text with a link to web chat. Without one of those, it goes to WhatsApp and by email.
3. A member asks for the same Doc once in 14 days and for at most 10 Docs in 24 hours. Another press shows the same sentence and sends nothing. Someone who was let in and lost the access since can ask again, from two minutes after the answer on. If nobody could be reached, the request is forgotten, so the next press tries again. The [daily cleanup](../apps/web/agent/schedules/prune-doc-artifacts.ts) deletes expired received and sent requests, and account deletion removes the user's sent entries.
4. The first answer counts. [The decision](../apps/web/lib/api/doc-access-requests.ts) reads the rights again, uses the operation behind Share and adds only this member, so the Doc's other readers and its link stay as they were. The person who asked gets the link in the same places. After **Don't allow** they are not told. Both sides can also inspect active requests from the last 14 days on the **Activity** page (`/activity`, or filtered via `?source=requests`), where creators and admins (for orphaned or automation Docs) can answer incoming requests inline via `POST /eve/v1/doc-access/decision`, and requesters see a neutral `sent` entry (no title, original timestamp) under **Sent by you** unless live access currently succeeds in that team.

Whoever decides is chosen once, when the request is made. If the creator leaves the team without answering, the admins are not asked about it for the rest of the 14 days. An admin can add the person under Share at any time.

A Doc with [live data](#live-data-in-docs) is never shared from the card, because sharing it needs a look at the rows. The card says so and keeps its buttons. After the member was added under Share, or in chat, **Allow viewing** sends them the link. When the data comes from a teammate's personal account, only that teammate can share it.

A card in web chat or the [native client](channels.md#native-client) reads its state from the request each time it is shown. A card in Slack or Teams changes when its reader presses a button, so an older one can still show buttons. Pressing them then says how the request ended. [Tests](../apps/web/agent/lib/doc-access.test.ts)

### Live data in Docs

An interactive HTML Doc can show rows from a connected account and keep them current. This kind of Site uses the same list, reader, sharing and chat tools as other HTML Docs.

- **Sources.** A version has up to 10 [sources](../packages/db/src/schema.ts). Each names one read, through a connector action, a GET of a [custom REST API](integrations.md#custom-rest-apis) or a tool of a team MCP server, with a fixed input, so a date in it does not move. `selection` holds the path to the rows and the only fields that are kept. Nothing else from the response is stored, logged or sent to a page. A new version carries the sources over unless it changes them, and restoring a version brings its own sources back.
- **Approval.** Adding, changing or restoring sources, and giving a Doc with sources to more people, needs [`docDataConfirmation`](../packages/db/src/docs.ts): a digest of the version, every part of every source, who is signed in to each account and exactly who can open the Doc. The publication transaction locks the accounts and compares it, for a new Doc too, so any difference asks again. [In chat](agent.md#tools) the approval card lists the accounts, calls, inputs, fields and viewers. In the reader, sharing and restoring show the fields and, when there are any, three rows. Only the member who owns a personal account can approve showing it, and a new Doc that reads one starts with its creator and admins only.
- **Who may be read.** [`docDataAccess`](../apps/web/lib/api/doc-data.ts) runs before publication and on every view. The approving member must still be on the team, and the account must be the team's or that member's own, never one shared by a teammate. The call must run without asking under [tool permissions](integrations.md#tool-permissions). The connector catalog must know the action by exactly that ID and call it a read, and an MCP server must mark the tool read-only and not destructive, and the team must not have set it to Ask or Off. AIsa and any call that answers with a credit error are refused, because viewers must not be able to spend.
- **Refresh.** Opening the page returns the stored rows. The open reader then calls `GET /api/docs/{docId}/data`, which checks access to the Doc again and reads only sources that are due (every 60 minutes by default, 5 at least). `nextAttemptAt` is schedule, lease and backoff in one: the request that moves it forward does the read and all others get the stored rows, so the number of viewers does not change the number of reads. A read has 20 seconds, and at most 256 KB is kept after field selection. After a failure the last rows stay, marked `stale`, and the next attempt waits half as long as the rows are old, between five minutes and a day. Viewers only ever get a [`DocDataError`](../packages/db/src/doc-data.ts) category, never the service's text. Rows older than seven days are not shown, and the daily cleanup erases them.
- **Stopping.** [The rows are erased](../packages/db/src/doc-data-store.ts) in the transaction that turns the tool to Ask or Off, disables the API or server, takes the account back from the team or publishes a newer version. Disconnecting the account, deleting the API or server and removing the member delete the sources. Three changes delete them too, because nobody approved showing what is behind the new address or sign-in: moving an API or server to another host, entering new credentials for it, and a sign-in to an account or OAuth server by someone other than the member who last did. Waka cannot tell when the same member signs in to a different outside account. An earlier version keeps its page and never gets rows.
- **In the page.** The author's script calls `waka.data(name, ({ rows, updatedAt, stale }) => …)`. The callback runs on load and after each refresh. For a name without rows, or whose source was deleted, it gets `{ rows: [], updatedAt: null, stale: true }`, and the page adds a notice. The frame has no session and no network, so the [reader](../apps/web/components/doc-live-data.tsx) passes new rows in with `postMessage`. See [isolation](security.md#published-doc-isolation) for what the page cannot do. These versions can be downloaded only as PDF, with the rows from that moment. PDFs of these versions are rendered on every export and not stored.

## Console pages

Workbench pages are under [`app/(app)/(workbench)/`](<../apps/web/app/(app)/(workbench)>); they need a signed-in member of a team.

| Route | Page |
| --- | --- |
| `/chat` | Web chat with Waka. |
| `/activity` | What waits for the member, what was handled, and team document access requests: [approvals, goal questions, task runs and Requests](channels.md#activity-page). |
| `/approvals/{token}` | One [request from an email chat](channels.md#email-approvals), open to its requester only. |
| `/goals/new` | A [new goal](scheduled-tasks.md#goal-pages): a private conversation that agrees on the plan. |
| `/goals`, `/goals/{id}` | The member’s own [goals](scheduled-tasks.md#goals), web goals shared with them or the team, and goals in Slack channels they can open. Admins switch to the team’s goals. |
| `/channels` | Chat apps: one row per app, where members connect WhatsApp, Telegram or iMessage, find Waka's email address, and admins connect the team's apps; AI readiness notice. |
| `/channels/slack`, `/channels/teams` | Admins manage a connected team app: its connection, who can use it and [its channels](channels.md#chat-apps-page). |
| `/skills`, `/skills/{name}` | [Skills](skills.md) gallery, team package management and admin usage counts. |
| `/connector`, `/connector/{service}`, `/connector/{service}/{accountId}`, `/connector/social/{id}`, `/connector/ads/{id}`, `/connector/mcp/{id}`, `/connector/api/{id}`, `/connect-api/{token}` | Integrations, custom REST APIs and MCP servers, and private credential entry. |
| `/reminders`, `/reminders/{id}` | [Automations](scheduled-tasks.md), started by a schedule or an event, [automation templates](scheduled-tasks.md#automation-templates), run history and [System routines](scheduled-tasks.md#system-routines). |
| `/pages` | Published Docs list. |
| `/files` | Read-only [workspace files](agent.md#files-and-sandbox): Team files and the signed-in member's Only you list, with folders, pagination and attachment downloads. |
| `/members` | Team members, roles, invitations, out-of-office cover and the cloud browser switch. |
| `/team` | Team settings (name, logo, agent name, reply language, time zone, [personalization](agent.md#workspace-personalization), brand kit setup, invite link and models). `/settings` redirects here. [Model settings GET/PATCH](../apps/web/app/api/orgs/%5BorgId%5D/model-settings/route.ts) allows members to set their own default and admins to set workspace and command defaults. [Channel models](channels.md#slack-connect-permissions) are managed in Chat apps. |
| `/billing` | Credits, [personal or team usage](billing.md#billing-page), plan, top-ups, invoices. Returns 404 unless billing is on. |
| `/checkout` | Standalone [Team checkout](billing.md#stripe) for a new subscription. Opens an offer without the workbench sidebar. Returns 404 unless billing is on. |
| `/account` | Your profile, language, time zone, how the console looks in this browser ([`waka_appearance` cookie](../apps/web/lib/appearance.ts), read by the server for the first paint), [Microsoft account](auth-and-teams.md#joining-a-team-by-signing-in-with-microsoft-teams) where Teams sign-in is on, and [personal context](skills.md#personal-context) for requests in direct and internal team chats. With billing on, a Usage tab with your own usage in the active team. |

Other app routes: `/login`, `/onboarding/org` (create a team), `/setup` (a new team's first steps; see [Creating a team and the setup page](auth-and-teams.md#creating-a-team-and-the-setup-page)), `/start`, `/start/{update}` and `/start/invite` ([the first steps after an ad](integrations.md#the-first-steps-after-an-ad)), `/orgs` (pick a team), `/invite/{id}` (accept an invitation), `/join/{token}` (shared invite link), `/connector/callback` (connector OAuth return). `/overview` redirects to `/chat`. The Doc reader lives at `/p/{docId}`, outside the workbench layout; links from before the move (`/docs/{docId}`) redirect there permanently, because `/docs` is reserved for the product documentation.

Public landing pages are under `app/(landing)/[locale]`: the home page, `/product`, `/solutions/{page}`, `/for/{page}` (for people who come from an ad, see [the first steps after an ad](integrations.md#the-first-steps-after-an-ad)), `/playbooks`, `/integrations`, `/pricing`, `/slack`, `/teams`, `/security`, `/support`, `/terms` and `/privacy`. The [partner page](../apps/web/app/(landing)/[locale]/experts/page.tsx) at `/experts` links to the [OpenWaka partner program](https://partners.dub.co/openwaka/channel) from the hero, application step and closing section. Dub hosts the application form. The two partner examples link to the localized Slack demo and prospecting playbook. The browser estimates commission from the selected Team plan and total monthly top-ups. The referral step offers a blank email template as a text download without collecting client data or sending mail. When hosted intake is [explicitly disabled](deploy/env.md#auth-and-email), the page and its links are hidden. [Dub attribution](deploy/dub.md) is optional. The Better Auth plugin records a referred sign-up as a deferred Dub customer keyed by the user ID. The user's first eligible team counts the lead after commit, and that team's Stripe Checkout carries the same ID to the native Dub integration. Dub manages commissions. The homepage and product overview link to the Vercel deployment flow at `/deploy`, the repository and GitHub releases. The integrations directory filters the featured connector list locally. Its links open a prefilled chat and preserve the request across login. Support search uses the published titles and summaries from the localized manual. Legacy Slack links redirect to the localized Slack installation page. Legacy WhatsApp and Telegram links redirect to the localized homepage. The [Teams page](../apps/web/app/(landing)/[locale]/teams/page.tsx) links to the localized setup guide and support. Only the exact public path participates in locale routing. Private `/teams/upload/{ticket}` links stay on the app and out of analytics.

The [automation template gallery](scheduled-tasks.md#automation-templates) at `/templates` and its detail pages at `/templates/{slug}` use the public landing layout and locale prefixes. Setup requires team membership.

When [`applicationRequired()`](../apps/web/lib/early-access-config.ts) is true, the public layouts select [early-access presentation](../DESIGN.md#pricing) on the server. [`earlyAccessMessages`](../apps/web/components/landing/early-access-messages.ts) supplies matching page copy, FAQs and metadata, and [`EarlyAccessProvider`](../apps/web/components/landing/early-access.tsx) carries that decision to entry links without a client-side setting fetch. Anonymous account-entry links, including Slack installation and template setup, lead to the localized application form with a page-specific `from` value. Signed-in destinations stay unchanged. The public Team purchase button is hidden for everyone in this mode; existing teams still use console Billing. This adds no server session read or dynamic rendering requirement. Rebuild and redeploy after changing the [settings](deploy/env.md#auth-and-email). With applications off, the original page output is preserved.

The footer ([`footerColumns`](../apps/web/components/landing/product-nav.ts)) links every page in the sitemap, or the index page that lists it. The Teams setup guide at `/teams` is the exception. It is in the sitemap but has no footer link. [`landing-seo.test.ts`](../apps/web/lib/landing-seo.test.ts) fails when a sitemap page has no footer link and is not named as an exception.

The public product documentation is under `app/(product-docs)/[locale]`, a root layout of its own built with Fumadocs UI ([`docs.css`](../apps/web/app/docs.css) is its stylesheet, so Fumadocs' styles and dark theme stay on these pages), from the [product manual](../knowledge/README.md) by [`product-docs.ts`](../apps/web/lib/product-docs.ts); only articles that are `public` and `shipped` are published. `/docs` lists them by group as cards, `/docs/{id}` shows one article with the sidebar (the page tree from `docsPageTree`), table of contents and previous / next links, and `/docs/{id}.md` serves its Markdown: [`proxy.ts`](../apps/web/proxy.ts) rewrites that address to the internal route handler `app/(landing)/[locale]/docs-markdown/{id}` and answers direct requests for the internal path with 404. The search dialog calls [`/api/docs-search`](../apps/web/app/api/docs-search/route.ts), an in-memory Fumadocs search index over the published articles (`docsSearchIndexes`). `/llms.txt` and `/llms-full.txt` list the articles for AI tools. The Docs exist in the languages in `DOCS_LOCALES` ([`landing-path.ts`](../apps/web/lib/landing-path.ts)): English, and Chinese, Portuguese and German (`/zh/docs`, `/pt-br/docs`, `/de/docs`) from the translations in [`knowledge/locales`](../knowledge/README.md#translations), compiled by [`build-docs-locales.mjs`](../apps/web/scripts/build-docs-locales.mjs); the test suite fails when a translation is missing, and [`check-translations.mjs`](../scripts/check-translations.mjs) fails when an English article changes without its translations being updated or marked `checked`. The page tree, search index (one per language, chosen by the dialog's `locale`) and H2 anchors are the same in every language. The Markdown, `/llms.txt` and `/llms-full.txt` are English only, and the agent's runtime manual never reads the translations.

Locales are `en`, `zh`, `pt-BR` and `de` ([`lib/locale.ts`](../apps/web/lib/locale.ts), strings in [`messages/`](../apps/web/messages)). The language is the `waka_locale` cookie, then the browser's `Accept-Language`, then English; signed-in users also have a stored preference that sets the language of emails sent to them.

## APIs

- `/api/auth/*`: Better Auth.
- `/api/me/context`: the signed-in user and active team.
- `/api/orgs/{orgId}/*`: team-scoped APIs behind the console (members, channels, skills, connectors, custom APIs, MCP servers, reminders, automation templates, billing, docs).
- `/api/docs/*`, `/api/invitations/*`, `/api/join/*`, `/api/mcp-oauth/callback`, `/oauth/mcp-client`: Doc reads, invitation and invite-link acceptance, and MCP OAuth.
- `/api/platform/*`: an operator API (list teams, read and manage credit grants) guarded by `Authorization: Bearer $WAKA_PLATFORM_API_TOKEN`. It returns `404` when the variable is unset. `/api/platform/early-access/requests` takes `WAKA_APPLICATIONS_TOKEN` instead.

Environment variables are listed in [deploy/env.md](deploy/env.md); deployment steps are in [deploy/self-host-on-vercel.md](deploy/self-host-on-vercel.md).
