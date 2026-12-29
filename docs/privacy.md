# Privacy and telemetry

A self-hosted OpenWaka sends nothing to an analytics or observability service until you set that service's variables. This page lists every such export, what it sends, where it goes and how to turn it on or off. It also lists the services OpenWaka talks to in order to work, and the developer tools that report usage of their own.

[telemetry-defaults.test.ts](../apps/web/lib/telemetry-defaults.test.ts) runs in CI and checks that:

- every export below is off with no variables set and with the shipped [`.env.example`](../.env.example);
- a blank value or only one half of a key pair keeps an export off;
- only the modules listed in the test load an analytics or tracing SDK, so a new reporting path cannot be added without a switch and an entry here.

## Telemetry exports (all off by default)

| Export | Turned on by | Sent to | What it sends | Details |
| --- | --- | --- | --- | --- |
| Request traces (OpenTelemetry) | `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, or `VERCEL_OTEL_ENDPOINTS` from the Vercel integration | The OTLP collector you name | Next.js request spans: route, method, status code, timings. Query strings and fragments are removed from URLs before export. | [OpenTelemetry traces](observability.md#opentelemetry-traces) |
| Event logs (OpenTelemetry) | `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | The OTLP collector you name | Named events (`turn.completed`, `turn.failed`, `channel.send_failed`, `webhook.failed`, `channel.health`, `http.failed`) with an allow-list of short fields: internal team and channel IDs, platform, reason codes, durations, status, route pattern and method. Never message text, emails, tokens or secrets. | [Event logs](observability.md#event-logs) |
| Alert metrics (OpenTelemetry) | `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | The OTLP collector you name | Channel health gauges and counters, and failed-request counts, labelled by platform, internal channel ID, reason code, route type and method. | [Alert metrics](observability.md#alert-metrics) |
| Agent traces (OpenTelemetry) | `WAKA_AGENT_TRACES_ENDPOINT`, with credentials in `WAKA_AGENT_TRACES_HEADERS` | The OTLP traces endpoint you name (the hosted service uses PostHog) | IDs, channel, model, token usage, timings and status codes, plus web-search queries and source excerpts. A search query can itself contain personal information. With `WAKA_TRACE_CONTENT=full` it also sends conversation content and tool inputs and outputs. | [Agent traces](observability.md#agent-traces) |
| Product analytics, server (PostHog) | Both `POSTHOG_KEY` and `POSTHOG_HOST` | The PostHog host you name | Sign-up, sign-in, team-created, invitation, scheduled-task-created, channel and connector connected or disconnected, and payment-received events with the internal user and team IDs. Connector events name the service, never the account; payment events carry the invoice ID, amount, currency and kind. Sign-up includes the method and event ID and sets the user's email on their PostHog profile. `/deploy` sends a personless `waka_deploy_clicked` event with only the UTM parameters and the referrer's host. GeoIP is disabled. | [Product analytics](observability.md#product-analytics-posthog) |
| Google Ads attribution via PostHog | `WAKA_GOOGLE_ADS_ATTRIBUTION=1` and server PostHog configured | Your PostHog host, with optional onward delivery configured separately by the operator | With visitor permission, a first-party cookie carries a Google click ID and landing time across sign-in. Sign-up and eligible purchases include this data for up to 90 days from landing. Manual top-ups include the buyer’s internal user ID in Stripe metadata. No click IDs go to Stripe. | [Google Ads attribution](observability.md#google-ads-attribution) |
| Meta Ads attribution via PostHog | `WAKA_META_ADS_ATTRIBUTION` set to `1` and server PostHog configured | Your PostHog host, with optional onward delivery configured separately by the operator | With permission, a separate first-party cookie holds the click ID and landing time. Only the selected click reaches sign-up and eligible payments for up to 90 days, as `fbc` and `click_time`. Manual top-ups include the buyer's internal user ID in Stripe metadata, never the click. | [Meta Ads attribution](observability.md#meta-ads-attribution) |
| Product analytics, browser (PostHog) | Both `NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST`, at build time | The PostHog host you name | Page views and landing-page button clicks. Signed-in users are identified by internal user ID and email. The browser masks personal campaign parameters on Google and Meta click URLs and strips Google and Meta click IDs and Meta browser IDs from events. URLs lose query strings and resource IDs; autocapture, session recording, heatmaps and surveys are off. Without both variables the SDK is never downloaded and sets no cookies. | [Privacy rules](observability.md#privacy-rules) |
| [Partner referrals](deploy/dub.md) | `DUB_API_KEY` with hosted applications enabled | Dub (`www.dubcdn.com`, `api.dub.co`) and its Stripe integration | Referral visits to public pages and the product Docs use a first-party click cookie for up to 90 days. Direct `?via=` links also send landing URL, referral key and referrer when `DUB_REFERRAL_DOMAIN` is set. A referred sign-up sends the click ID and internal user ID; the user's first team sends the same user ID again to count the lead. Stripe Checkout for that team carries the user ID. The Stripe app receives billing events under its own permissions. |
| Advertising attribution (Meta Pixel) | `NEXT_PUBLIC_META_PIXEL_ID` (numeric Pixel ID), at build time | Meta (`connect.facebook.net`, `www.facebook.com`) | Standalone: `PageView` on marketing, docs and app pages and one `CompleteRegistration` after public sign-up. With Meta attribution via PostHog, Pixel starts only after Meta consent or on return from a Meta-attributed sign-up. A short-lived `waka_meta_reg` cookie carries the registration signal and, in this mode, its event ID. Excludes `/p/*`, 404s and token-bearing routes. | [Meta Pixel](observability.md#meta-pixel) |
| Real-user performance (Vercel Speed Insights) | `WAKA_SPEED_INSIGHTS=1` exactly, at build time | Vercel, through this site's `/_vercel/speed-insights/*` | Page-load metrics (FCP, LCP, INP, CLS, TTFB) by route and country. | [Real-user performance](observability.md#real-user-performance) |

`OTEL_SDK_DISABLED=true` turns off all three OpenTelemetry exports, overriding the endpoints. `OTEL_TRACES_EXPORTER=none`, `OTEL_LOGS_EXPORTER=none` and `OTEL_METRICS_EXPORTER=none` turn off one each.

## Early access applications

When `WAKA_EARLY_ACCESS_SINCE` enables applications, Postgres stores email, company, role, company size and kind, selected chat apps and tools (including Other text), the first-task answer, language, source page, submission/review/email dates, decision and claim references. An application sent by a [connected service](auth-and-teams.md#early-access-applications) also has the applicant's website and one chat contact (Slack email, WhatsApp number or Telegram name), kept and deleted with the rest. The platform-token-protected API exposes these to an operator's service; the service that sent the application can read back only its status and the name of the contact app. Only a token hash is stored; approval links go through the configured email sender and do not authenticate the recipient. Welcome redirects never put the email in a URL. Changing form language temporarily stores the unfinished answers in tab-local session storage, consumed on the next form load; closing the tab clears it.

The daily pruning job deletes pending applications 90 days after their latest submission, declined applications 90 days after the decision, and approved unused applications 365 days after approval. The constants live in [early-access.ts](../apps/web/lib/auth/early-access.ts). An expired approval stops working even before pruning. Resending its email does not extend retention. Used applications remain until account deletion; team deletion clears the team reference but keeps the permanent claim. Account deletion deletes applications by claimed user and by the account's verified email. Irreversible starter identity claims remain to prevent another starter offer; early-access grants create no domain claim.

Content-free analytics record application categories, decisions, email delivery outcomes, grant completion and blocked creation entry points. They contain no email, company name or typed answer. The public submission response reveals neither account existence nor application status. Applications and these events are absent by default. See [auth](auth-and-teams.md#early-access-applications) and [event catalog](observability.md#product-event-catalog).

## Messages before linking

In a private Telegram, WhatsApp or iMessage chat, Waka encrypts the latest text for up to one hour under a hash of the channel and sender. Files and messages over 4,000 characters leave only a resend marker. No model sees the message before linking. When the chat is linked and eligible, Waka removes the temporary entry and sends saved text into the [normal conversation](channels.md). The reminder tick deletes expired entries.

## Web chat history

The main chat keeps up to 100 messages and expires after seven idle days. Each [web goal](scheduled-tasks.md#goals) has a separate conversation with up to 500 messages. Active and paused goals keep those messages even across long gaps. Draft conversations expire after 90 idle days. Finishing or stopping a goal starts the same 90-day countdown, which restarts on a later message. These limits apply to the history shown in chat. Deleting a member’s account or a team removes its web histories and thread keys, including drafts. Account deletion also removes the web goals the member started in teams they have since left. Leaving a team or being removed from it deletes no goal or conversation. Until an unfinished goal is taken over, the team's admins can [read it](security.md#handing-a-goal-over) with its conversation and files. Opening a goal to the team lets every current member read the full retained conversation. Adding a member to a goal gives them the same, and lets them write. The chat participant list records who added each person and when. Removing a person or their membership revokes their access without erasing messages already sent. Deleting the chat or team deletes the list. Merging two memberships carries over their access without duplicating it.

While the conversation is shared, [uploads and sent files](../apps/web/lib/api/chat-file.ts) have separate copies under `{orgId}/chat-files/{chatId}/` outside the team and personal mounts. Each download checks current access to the conversation. A file from before the goal was shared stays in the owner's folder. Whoever can read the conversation can open it there only if the history shows it: as an attachment the server recorded, or as a file Waka sent. For files that Waka sent, an added person needs a reply from before they joined or to an earlier message, and the rest of the team a reply to the owner, or one from before any colleague wrote. A file that a check sends while others can read the goal has its own copy there. If someone joins while an automatic check runs, the files that check sends are copied to the conversation once its reply is there. A link from anywhere else returns 404. The owner keeps access to these copies after the last person leaves. Removing a participant leaves their contributions in the conversation. File copies outlive chat history and are removed on owner account or team deletion.

## Activity history

For each approval and goal question that was handled, the [Activity page](channels.md#activity-page) keeps how it ended, the first line that was asked and where it was: the app, the channel name if the app gave it, and a link to the card. It also keeps which items the member opened, dismissed or removed, and when. Only that member can read it, no admin can. The text of a result is not kept there. This is kept for every team, also while the page is hidden by its flag. Rows are deleted after 12 months, and earlier with the membership, the account, the team or the goal. Those from Slack also go with [the purge](channels.md#slack) after a team disconnects Slack.

## Starter offer

The [starter offer](billing.md#balance-and-zero-balance) uses a keyed digest of the trusted client IP for a 24-hour eligibility check. The cache entry contains no raw IP. Expired entries no longer count. For an address outside public mail providers, a keyed digest of its domain is kept with the claim, also after the account is deleted.

## Requests that wait for credits

When the team's credits run out, Waka keeps an interrupted chat request for up to 24 hours so that it can [continue after a top-up](billing.md#requests-that-continue-after-a-top-up). The record holds up to 2,000 characters of each message, the person's identity in that conversation and a link to it, encrypted in Postgres. Only internal IDs, times and the chat app's name are readable. It is removed when the work ends, when the person calls it off, and with the account or the team. Only the person sees its title. Everyone else in the team sees how many requests wait.

## Server logs (on by default, stay on your host)

Eve writes one JSON line per agent turn, tool call and model call to the server console: event name, session and turn IDs, outcome, duration, known tool names, finish reason and token counts. It makes no network request; the lines go wherever your host keeps server logs (on Vercel, the project's runtime logs). They never contain conversation text, prompts, tool arguments or results. Set `WAKA_AGENT_TELEMETRY=0` or `false` to turn them off. See [Agent lifecycle logs](observability.md#agent-lifecycle-logs).

## Services OpenWaka uses to work

These are not telemetry: they carry the data a feature needs. Each is used only when you configure it.

| Service | Used for | Configured by |
| --- | --- | --- |
| Model provider (Vercel AI Gateway by default, or the endpoint in `WAKA_MODEL_BASE_URL`) | Agent replies, WhatsApp voice transcription and [voice input in the native client](channels.md#native-client). Receives the conversation, files and tool results the agent works with, and the recordings to transcribe. In verified internal Slack channels, unless an admin turned off replies without an @mention there, a decision model on AI Gateway also reads each new post to tell whether it is for Waka. After a finished reply in web chat, the native client, Slack or Microsoft Teams (DMs and verified internal rooms), the deployment's fast model on AI Gateway reads up to six recent messages, shortened and without links or attached files, to [suggest the next step and clickable follow-up buttons](channels.md#web-chat); saved button sets expire after seven days and are removed with the member, team, job, or disconnected Slack or Teams connection. | `AI_GATEWAY_API_KEY`, or the Vercel project's OIDC identity; `WAKA_MODEL_BASE_URL` for your own endpoint, which does not serve voice transcription |
| Postgres (Neon on Vercel) | All app data | `DATABASE_URL` |
| Vercel project domains, Neon Auth and DNS | Connecting a custom domain to a public Doc or Site with sign-in sends the requested hostname to Vercel (and, once verified on a Site with sign-in, to Neon Auth as a trusted sign-in origin). The DNS resolver looks up the team proof at `_waka.<hostname>`. These records are public. Product events omit hostnames and DNS values. | [Custom domain settings](deploy/env.md#custom-domains-for-public-docs) |
| Object storage (S3 or a local folder) | Team and personal files, skills, conversation memory | [Storage](deploy/env.md#storage) |
| WhatsApp, Telegram, Slack | Receiving and sending chat messages | [Channels](deploy/env.md#channels) |
| Apple's push service | [Notifications on iPhones](channels.md#phone-notifications) with the native client. Receives the token of the phone and the text: the start of what Waka wrote, or a job's title and why its run failed. | [Phone notifications](deploy/env.md#phone-notifications) |
| Linq or Photon (iMessage) | Receiving and sending iMessage messages, including their text, attachments and the phone numbers or Apple IDs involved; a deployment uses one of them. Photon can also pass on SMS, RCS and messages from the project's other platforms (WhatsApp, Telegram, email); Waka drops them. Linq also carries RCS and SMS: a message that falls back to SMS is carried by mobile carriers without end-to-end encryption. | [iMessage](deploy/env.md#imessage) |
| Resend | Sign-in codes, invitations and scheduled-task notices by email | `RESEND_API_KEY` |
| Google, Slack, Apple, Microsoft and AIsa sign-in | Optional OAuth sign-in. Installing from Slack also reads the installer's Slack name, email and time zone to create their account. Signing in with Slack from a workspace connected to a team also checks the person's Slack profile, to [add them to that team](auth-and-teams.md#joining-a-team-by-signing-in-with-slack). Apple sends an ID for the person, their email or one that hides it and, the first time, their name; deleting the account [revokes the app there](auth-and-teams.md#signing-in-with-apple). Microsoft sends the person's name, email, and organization and user IDs, which Waka uses to [match their Teams identity](auth-and-teams.md#joining-a-team-by-signing-in-with-microsoft-teams) | `GOOGLE_CLIENT_ID`, `SLACK_CLIENT_ID`, `APPLE_CLIENT_ID`, `TEAMS_SIGN_IN` with `TEAMS_APP_ID`, `AISA_OAUTH_CLIENT_ID` and their secrets |
| AIsa data tools | Search and data calls the agent makes; receives the query | `AISA_API_KEY` |
| AIsa Ads | Ad account requests the agent makes for a team (campaigns, budgets, creatives, reports); holds the team's ad platform sign-ins under a per-team AIsa profile and passes requests on to the ad platforms | `AISA_API_KEY` |
| AIsa Social | Social media requests the agent makes for a team (post text, media links, schedules, replies, reads of posts, comments, messages and analytics); holds the team's social media sign-ins under the same per-team AIsa profile and passes requests on to the platforms | `AISA_API_KEY` |
| OOMOL connectors | Actions in third-party apps a member connected | `OOMOL_*` variables |
| [Custom REST APIs](integrations.md#custom-rest-apis) | Receive the selected method, path, query, body and authentication. Query keys may be recorded by the receiving service. | Admin setup in the console or by private link |
| Custom MCP servers | Tools an admin added for the team; receive the tool calls | Added in the console |
| Stripe | Subscriptions and payments | `WAKA_BILLING=1` with `STRIPE_SECRET_KEY` |
| Vercel Sandbox, BotID, Firewall | Running agent commands, bot checks on sign-in, rate limits | Vercel deployments only |
| Web pages the agent fetches | `web_fetch` requests the URL the agent chose | Always available to the agent |

Fonts are downloaded at build time and served by your deployment, so pages make no requests to Google Fonts. `GOOGLE_SITE_VERIFICATION` only renders a meta tag.

## Developer tools

Some tools in the repository report their own anonymous usage to their vendor, Vercel, when you run them from the command line or under a coding agent. None of them sends user data, and a deployed server reports nothing through them.

| Tool | When | Turn off with |
| --- | --- | --- |
| Next.js CLI | `next dev`, `next build` | `NEXT_TELEMETRY_DISABLED=1` (CI, the e2e stack and the [Docker image](../docker/README.md) set it) |
| eve CLI | `eve` commands, such as `pnpm evals`, and `eve build` each time the Docker Compose stack starts `web` | `EVE_TELEMETRY_DISABLED=1` (the Docker image sets it), or `eve telemetry disable` |
| Vercel Sandbox SDK | Adds the name of the coding agent driving it, if any, to sandbox requests | `VERCEL_TELEMETRY_DISABLED=1` |

## Adding a new export

Put the SDK behind a switch that stays off without its variables, add the switch and the module to [telemetry-defaults.test.ts](../apps/web/lib/telemetry-defaults.test.ts), and document it in the table above and in [Observability](observability.md).
