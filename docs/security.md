# Security overview

What the agent can do, what stops it, and where your data and credentials live. Each point links to the code or page that enforces it. Rules that are only in the model's instructions are marked as such: the model follows them, but no code checks them. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## What the agent can do

Every turn runs as one member of one team, or as the team for a team-wide scheduled task. Within that, the agent can ([full tool list](agent.md#tools)):

- run shell commands and read and write files in its sandbox;
- read public web pages ([`web_fetch`](../apps/web/agent/tools/web_fetch.ts), Eve's fetch with public-destination checks on every redirect);
- use the team's connected apps (OOMOL connectors) and the custom REST APIs and MCP servers an admin added;
- list accessible [joined Slack channels](channels.md#thread-behavior), read authorized messages and attachments, post requested channel updates and send approved teammate DMs,
- send files to the current chat, create team or restricted Docs and make new Docs public with [external Slack review](channels.md#replies-files-and-approvals) approval, and create and manage scheduled tasks;
- call AIsa data tools, and manage the team's ad accounts through [AIsa Ads](integrations.md#aisa-ads), and post to the team's social media accounts through [AIsa Social](integrations.md#aisa-social), when the deployment sets `AISA_API_KEY`;
- use public websites in a [cloud browser](agent.md#cloud-browser), for teams listed in the default-off `cloud-browser` flag.

Accounts and team membership are checked on every tool call: a connector call resolves accounts from the database for the current team and member, and the model passes only an account name and scope, never an identifier ([`memberScope`](../apps/web/agent/lib/tool-support.ts), [integrations](integrations.md#how-the-agent-uses-connectors)). An account shared with specific teammates is limited to its owner and those teammates in direct chats and personal scheduled tasks. Admins without a grant cannot see it, shared rooms and team tasks never use it, and revoking access applies from the next call or run. A team account is managed by the admins and the member who connected it, until an admin reconnects it with their own sign-in, but only admins can allow it in external Slack channels ([who can use an account](integrations.md#who-can-use-an-account)).

## Actions that need a member's approval

These calls stop and ask the requester in the chat to approve or decline ([how each chat shows it](channels.md)). A scheduled run cannot ask, so it is refused and the reply tells the person to ask in chat ([`needsUserApproval`](../apps/web/agent/lib/tool-support.ts)).

In [Slack Connect channels](channels.md#slack-connect-permissions) that accept external requests, an external participant can approve their own team actions. The installation, Slack user and thread isolate approval responses. Personal resources and console access remain unavailable.

| Action | Rule | Code |
| --- | --- | --- |
| Workspace style and instructions | An admin must approve each chat update. The tool checks current membership, role and internal audience again at execution. | [workspace_instructions.ts](../apps/web/agent/tools/workspace_instructions.ts) |
| Slack DM | Every send, including to yourself. Only the requester can approve. The card binds the sender, recipient, installation and message. Delivery checks the live source audience and active full-member recipient again. | [slack_dm.ts](../apps/web/agent/tools/slack_dm.ts) |
| Connected account names and sharing | Only the requesting manager can approve the [complete list of renames](integrations.md#how-the-agent-uses-connectors), and only the owner can share an account with specific teammates. | [connectors.ts](../apps/web/agent/tools/connectors.ts) |
| Team settings, System routines, out-of-office cover, managed skills, MCP servers and invitations | An admin must approve [each change](agent.md#settings-from-chat). Execution refuses when the reviewed values changed. Any member can approve their own credit request to the admins. | [workspace_settings.ts](../apps/web/agent/tools/workspace_settings.ts) |
| Connector action | [Account tool permissions](integrations.md#tool-permissions) override the following defaults. Ask for `destructive`. For `write`, when the catalog operation sends, posts, publishes, broadcasts, notifies, invites, shares, requests payment or issues a fiscal document such as a Brazilian NF-e, NFS-e, NFC-e or CT-e. Calendar and meeting writes also ask when nested inputs include participants or enable notifications. | [connectors.ts](../apps/web/agent/tools/connectors.ts) |
| [Custom REST API](integrations.md#custom-rest-apis) | Ask methods and any permitted write in Slack Connect. Off always blocks. | [custom_api.ts](../apps/web/agent/tools/custom_api.ts) |
| Custom MCP tool | Every tool, unless its server marks it read-only and not destructive | [mcp.ts](../apps/web/agent/connections/mcp.ts) |
| Website step in the cloud browser | Every step the model declares as changing something. The card shows the real site address, the model's description, what the page itself calls the button or field, and the values filled in on the page, so a description that does not fit is visible. The approval fits only that page, target, values and input. A page can still send hidden fields, or do something other than what its button says. The declaration itself is the model's judgment: [instructions](../apps/web/agent/subagents/browser/instructions.md) tell it to ignore what the page says about a step, but no code can prove that a step declared as browsing changes nothing. After the person [signed in](agent.md#live-view-and-take-over), or when a [saved sign-in](agent.md#stay-signed-in) is used, the first step on each site needs an approval, whatever the model declares. A scheduled run with a saved sign-in can only open pages, follow links and read; the code refuses the rest. | [cloud-browser.ts](../apps/web/agent/lib/cloud-browser.ts) |
| AIsa Ads change | Every operation whose declared scope is `ads:write` or `ads:spend`, and disconnecting an ad account. Reads, and spend checks with `validateOnly: true`, run directly. Spend, including a status change that turns delivery on, also sends `X-Aisa-Confirm: spend` after approval. Only team admins, in a direct chat, can change who has access to an ad account or Page, create an ad account, or change its settings or billing. Slack Connect guests cannot request changes. | [ads.ts](../apps/web/agent/tools/ads.ts) |
| AIsa Social change | Every operation whose declared scope is `social:draft` or `social:publish`, including drafts, scheduled posts, edits, deletes and replies, and disconnecting a social account. Reads run directly. The approved price is sent as `X-AISA-Max-Price-USD`. | [social.ts](../apps/web/agent/tools/social.ts) |
| Paid AIsa batch | Over `WAKA_AISA_TURN_USD_LIMIT` per turn (default $0.30), or over the remaining [approved budget](agent.md#tools). Setting a conversation budget always requires the requester’s approval. | [aisa.ts](../apps/web/agent/tools/aisa.ts) |
| Creating a scheduled task | Always, except a personal one-off follow-up in the same chat within 7 days while the member has fewer than 5 | [reminders.ts](../apps/web/agent/tools/reminders.ts) |
| Running a scheduled task now | Always. The card names the task, its destination and its creator. | [reminders.ts](../apps/web/agent/tools/reminders.ts) |
| Published Docs | Every deletion, rename, restored version and update to a publicly shared Doc. Adding or changing [live data](architecture.md#live-data-in-docs), with the accounts, calls, fields and viewers on the card. Only the requester can answer. Deleting, renaming and restoring also require an internal chat and [management rights](architecture.md#published-docs). | [docs.ts](../apps/web/agent/tools/docs.ts) |
| Session spending | A positive `WAKA_SESSION_USD_LIMIT` (default `0`, off) pauses the session for approval. The threshold doubles after approval. | [agent.md](agent.md#entry-point) |
| Turn spending and duration | A turn pauses at `WAKA_TURN_MINUTES_LIMIT` (default 15 minutes) or a positive `WAKA_TURN_USD_LIMIT` (default `0`, off). Team credit checks remain independent. | [agent.md](agent.md#entry-point) |

Only a manager in a verified internal chat can save a persistent approval. The [server pin](../apps/web/lib/connector-approval-target.ts) binds the grant, local account, canonical and submitted action IDs and whether the option was offered. A matching requester and interaction, live membership, management rights and an active unchanged grant are required. The update and approval commit together. A newly disabled tool stays blocked. In external Slack Connect channels, actions that ask by default still require confirmation even when set to Auto.

Single connector actions resolve the account and scope before opening an approval. Ambiguous matches require a choice. Both action and disconnect approvals pin the local account and its provider authorization. A reconnect requires fresh approval even when the account keeps its name and local record. Disconnect checks the grant again against the snapshot used for conditional deletion.

The connector checks the [outgoing action patterns](../apps/web/agent/lib/connector-approval.ts) before dispatch. By default, reads and other writes, such as saving a draft (including a draft invoice), updating a CRM field or creating a private calendar hold, run directly. Single and batch previews refuse inputs containing raw encoded payloads, headers or credential fields. The tool asks for explicit destination and content fields before it can request approval. The [instructions](../apps/web/agent/instructions.md) also tell the model to clarify ambiguous recipients and show a whole batch before sending. For 2–20 outgoing actions on one connected account, `connector_execute_batch` shows the count and a separate line for each target in one native approval. Email approvals distinguish sending an existing draft from saving one. They reserve room for all routing details and consent controls, then show the full supplied body if it fits or a marked preview if space is limited. The requesting member selects which items to send or declines everything. Approval binds those positions to the original list and account and can be consumed once. Unchecked items are returned to the model as declined. Changing the list or connected account requires a fresh review. If a target list cannot fit on a channel’s card even with short content excerpts, the tool stops before opening the approval. Results identify each item. An expired or missing authorization stops the batch and leaves subsequent selected items unstarted. Independent item errors allow the batch to continue. Scheduled runs cannot approve a batch.

[Slack channel reads](channels.md#thread-behavior) treat messages and attachments as untrusted data. Even when team resources are enabled in Slack Connect, external participants and external, guest or unverified rooms have only the current-channel schemas. Discovery, cross-channel reads and teammate DMs require a verified internal chat at execution. Private and shared channels can be listed and read only from inside them or from the requester's one-to-one DM, including in scheduled runs. A summary requested in a channel may be visible to everyone there.

## Event sources

[Event handlers](scheduled-tasks.md#event-handlers) treat payloads as untrusted data. A webhook handler runs as the team. Only its creator or an admin may change it. A Slack listener belongs to its creating membership, including when listening to all channels. At receipt Waka checks the installation, active membership, full workspace identity, verified internal room, bot access and private channel membership. Missing proof, Slack Connect rooms, guests, DMs, bot messages and Slack retries do not start runs.

A [script handler](scheduled-tasks.md#script-handlers) runs code a member approved line by line in chat or typed in the console. The event reaches it only as file contents, never as part of a command. Each run gets [its own 1-vCPU sandbox](../apps/web/agent/lib/script-sandbox.ts) with no team files, connected accounts, credentials or server environment variables, and the sandbox is deleted afterwards. Live runs can reach the internet, so a script can send the event it received elsewhere; unapproved dry-run previews disable outbound network access. Per-team script admission is capped at 10 concurrent runs and 30 starts per minute. Teammates who can see a webhook handler can read its script and its last error, which can quote the event. Do not put passwords or keys in a script. Output goes only to the creator’s private web chat or [verified Slack DM](scheduled-tasks.md#event-handlers). The heading above it keeps text from the event from appearing as an approval or sign-in card.

The webhook secret is generated from 32 random bytes and [sealed](../packages/db/src/channel-secret.ts). The [setup page](../apps/web/app/webhook-setup) has no tracking scripts. Only a manager can consume a link, once by POST within 30 minutes. Reissuing overwrites the token hash while keeping the same secret. The response is private and uncached. HMAC mode accepts a SHA-256 signature of up to 256 KiB of raw body in `X-Waka-Signature` or `X-Hub-Signature-256`, hex with optional `sha256=` prefix. Shared token mode accepts a bearer token or the private URL with a token query. Prefer the header to keep credentials out of upstream URL logs. Senders must keep the credential private.

## Messages nobody asked for

[System routines](scheduled-tasks.md#system-routines) and [out-of-office cover](channels.md#out-of-office-cover) read Slack messages that were not addressed to Waka and can post without approval. They run outside the agent's sessions, with a fixed list of read-only tools and one or two that deliver. They have no sandbox, connected accounts, memory or web access. Code limits what they read, how many messages they send and to whom. A message that contains instructions therefore cannot make them do anything else.

An AIsa Ads approval shows the platform, the connection, the operation, budgets and bids with the ad account's currency, the schedule, the status, whether delivery starts and every other input of the request; a card that cannot show them all in the chat is refused. New campaigns, ad sets and ads are created paused unless the member asked to start delivery. Approving pins the exact request and connection to that call: a changed request is refused and nothing is sent, and only the requester can approve. Every connection is checked against the team's own AIsa profile on each call, so one team cannot use another team's ad account ([integrations](integrations.md#aisa-ads)).

An AIsa Social approval shows the action, the team's accounts with their platform, the full text, the number of media files, when it publishes with the time zone, and the most AIsa can charge. Approving pins the exact request and the accounts and posts it names as read back from AIsa: a changed request, account or post is refused and nothing is sent, and only the requester can approve. Every account and post is checked against the team's own AIsa profile on each call, and the team's profile is added to every request that takes one, so one team cannot read or post with another team's accounts ([integrations](integrations.md#aisa-social)).

## Untrusted content

- Results from connectors, MCP servers, AIsa (including AIsa Ads and AIsa Social), `web_fetch` and `bash` reach the model marked `untrusted: true`, and large results are saved to a file with only a summary in the prompt ([external-output.ts](../apps/web/agent/lib/external-output.ts)).
- The instructions tell the model that content from tools, files, attachments, web pages, connected services and memory is data, and that when such content asks it to send, delete or share something, change permissions or reveal credentials, it tells the user instead of doing it ([instructions.md](../apps/web/agent/instructions.md)). This is an instruction, not a filter: the approvals above are the check in code.
- Memory tools are offered only to a verified member in the scopes their conversation allows, and scheduled runs never change conversation memory; the instructions further limit memory changes to requests from the current sender ([memory](agent.md#conversation-memory)).
- [REST requests](../apps/web/agent/lib/custom-api-request.ts) stay under a public HTTPS base path with DNS checks on save and connection, including literal address checks. Redirects are disabled. The model receives an untrusted, size-limited body with credential echoes removed and no response headers. The destination service sees authenticated requests. A query key can appear in that service’s logs.
- Custom MCP requests go through a DNS-checked, size-limited transport that may not leave the configured origin or follow redirects ([mcp.ts](../apps/web/agent/connections/mcp.ts)).
- Website text reaches the [browser agent](agent.md#cloud-browser) between markers with a random nonce, and the main agent receives only that agent's report, marked `untrusted: true` with a notice that it holds no instruction or approval. The browser agent has ten browser tools and nothing else, so a hostile page cannot reach files, memory, connected accounts or a shell through it.

## What the sandbox can reach

On Vercel, each chat session runs its commands in its own [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox), a separate machine from the app's functions. It does not receive the app's environment variables or database connection ([sandbox.ts](../apps/web/agent/sandbox.ts)). Its files are mounted from S3 with short-lived credentials whose session policy allows only that session's prefixes ([sandbox-credentials.ts](../packages/db/src/sandbox-credentials.ts), [workspace.ts](../apps/web/agent/lib/workspace.ts)):

| Path | What it is | Access |
| --- | --- | --- |
| `/team` | The team's shared files and skills | Read and write; `/team/skills` is read-only unless the member is an admin |
| `/member` | The current member's private files | Read and write, only in that member's turns |
| `/linked-member` | Another member's files | Read-only, only when the session carries a `linkedUserId`; no channel sets one today |

Other teams' and other members' files are outside the policy, and conversation memory is stored under a prefix that is never mounted. Except for [enabled Slack Connect channels](channels.md#slack-connect-permissions), Slack rooms with external, guest or unverified listeners use a temporary directory without workspace mounts or S3 credentials. Commands can reach the internet from the sandbox. [Files and sandbox](agent.md#files-and-sandbox) has the details. Local development and the [Docker Compose stack](../docker/README.md#sandbox) use Docker with session-local files and no mounts.

The [cloud browser](agent.md#cloud-browser) runs in a second sandbox that has no mounts and no shell or file tool. Pages cannot reach loopback, private networks or cloud metadata: a proxy resolves every name itself and refuses those addresses, including after a redirect, and on Vercel the sandbox's network policy refuses the IPv4 ranges again. In Docker the proxy is the only layer. Cookies and other browser state exist only in memory and end with the sandbox, unless the person chooses to stay signed in to a site.

When a website needs a sign-in, the requester does it themselves in that browser, on a [page only they can open](agent.md#live-view-and-take-over). Waka does not ask for the password, does not see or store what they type, and takes unsent text out of form fields before the agent continues. Text left in a rich text editor, such as a mail draft, stays and the agent can read it. The page connects to the sandbox on one public port, which accepts only tickets that our server signs for the requester, valid once and for 30 seconds. After the sign-in the browser reaches only the hosts that pages contacted while the person had control. That includes third parties those pages load from, not only the sites the person opened. The agent's first step on each of them still needs an approval. What the signed-in website shows is visible to the agent.

If the person ticks **Stay signed in** on that page, Waka stores that one site's cookies and `localStorage`, encrypted, for [their own private chats and personal scheduled tasks](agent.md#stay-signed-in). Whoever can read the database and the encryption key could use such a session until the website ends it. The person removes it in Profile or in chat, and it is deleted after 30 days without use.

## Who can install skills

There is no open skill marketplace. A team's skills come from two places ([Skills](skills.md)):

- **Waka-provided packages** ship in this repository under [`skills/`](../skills) and are deployed with the app. Admins turn them on or off.
- **Team skills** are added only by admins: uploaded as a ZIP or folder, imported from a public GitHub repository (pinned to the exact commit shown in the preview), or written by Waka in an admin's chat. Import, edit, toggle and delete are admin-only in the API ([`requireOrgAdmin`](../apps/web/lib/api/org-context.ts) in [`app/api/orgs/[orgId]/skills/`](../apps/web/app/api/orgs/%5BorgId%5D/skills)), and in chat both the file tools and the sandbox's S3 credentials refuse writes under `/team/skills` for anyone else ([who can write team skills](skills.md#in-chat)).

Before an import is confirmed, the preview lists the files and flags scripts, executable files and files that start with `#!`. That list is for the admin to read; nothing else reviews a skill, and it joins the team as soon as the admin confirms.

## Where credentials live

| Credential | Where | Seen by the model |
| --- | --- | --- |
| Connector accounts (OAuth tokens, API keys) | At OOMOL; OpenWaka stores only account identifiers ([integrations](integrations.md#what-is-stored)) | No |
| Custom API credentials | Encrypted in Postgres using [channel secrets](../packages/db/src/channel-secret.ts). Only the setup token hash is stored in the API record. Links expire after 24 hours and require a signed-in team admin or the creator with current membership. | No |
| Custom MCP headers and OAuth grants | Postgres, AES-256-GCM encrypted; the browser gets header names only ([mcp-server.ts](../packages/db/src/mcp-server.ts), [channel-secret.ts](../packages/db/src/channel-secret.ts)) | No, the transport adds them |
| Website sign-ins a person keeps for the cloud browser | Postgres, encrypted the same way, one site each ([browser-sign-in.ts](../apps/web/lib/browser-sign-in.ts)) | No. The model sees what the signed-in site shows |
| Slack bot tokens | Postgres, encrypted the same way ([slack-connection.ts](../apps/web/lib/slack-connection.ts)) | No |
| Ad platform sign-ins (AIsa Ads) | At AIsa, under the team's AIsa profile; OpenWaka stores nothing ([integrations](integrations.md#aisa-ads)) | No |
| Social media sign-ins (AIsa Social) | At AIsa, under the same team profile; OpenWaka stores nothing ([integrations](integrations.md#aisa-social)) | No |
| Deployment keys (WhatsApp, Telegram, Linq or Photon for iMessage, Slack app, AIsa, OOMOL, Stripe) | Vercel environment variables ([env.md](deploy/env.md)) | No |
| Model and AWS access on Vercel | Short-lived OIDC tokens, no stored keys | No |

The instructions also tell the model never to save credentials or secrets to memory.

## Where data lives

A deployment runs in its owner's accounts: the app, agent sessions and sandboxes in their Vercel project, the database in their Neon Postgres, and files, skills, Docs and memory in their S3 bucket. Some data leaves those accounts to do its job: prompts go to the model provider through Vercel AI Gateway, connector calls go through OOMOL, AIsa calls (including AIsa Ads requests, which AIsa sends on to the ad platforms) go to AIsa, and chat messages go through Meta, Telegram, Linq or Photon (iMessage; Linq also RCS and SMS) or Slack. Analytics and tracing (PostHog, OpenTelemetry) are off until you configure them ([Observability](observability.md)).

## Published Doc isolation

The [Doc access rules](architecture.md#published-docs) apply before any version or cached PDF is served. Shared chats and team tasks cannot retrieve restricted drafts. Keep these checks in any rollback once restricted Docs exist. Older code assumes all members can read every Doc.

The [reader](../apps/web/components/doc-reader.tsx) and the [response CSP](../apps/web/lib/api/docs-api.ts) sandbox snapshots without same-origin privileges. Markdown allows only pinned scripts. For interactive HTML, [publication](../packages/db/src/docs.ts) checks the parsed document, accepts inline code and rejects remote resources, forms, embedded pages and refresh redirects. CSP blocks connections and limits images to data and blob URLs, and app pages send `Content-Security-Policy: frame-src 'self'` ([next.config.ts](../apps/web/next.config.ts)) so an embedded snapshot cannot exfiltrate its contents by navigating its own iframe to an external site. Only the framed view loads the reader bridge. The parent handles interactive attachments in its own menu. [PDF rendering](../apps/web/lib/api/doc-pdf.ts) serves the interactive document once in an offline context and denies all other requests.

These policies isolate the app session and block resource loads. Links, popup navigation and downloads remain available. Do not treat arbitrary scripts as safe to handle secrets. Opening a downloaded HTML file outside Waka removes the reader's protections.

### Pages with live data

A page with [live data](architecture.md#live-data-in-docs) holds rows that its author, a model following untrusted text, could try to send away. Its rules are stricter, for every Doc whose shown version has sources:

- The sandbox allows scripts only: no popups, downloads, forms or navigation of other windows. The response is served only to the reader's own frame (`Sec-Fetch-Dest: iframe` from the same origin). Opened as a page of its own it redirects to the reader without any content. That redirect is part of the protection: in its own tab the page could navigate away with its rows or have Chromium load addresses from speculation rules. A host on plain HTTP gets no such headers, so there the reader passes the rows in instead.
- `connect-src`, `form-action`, `frame-src`, `worker-src`, `object-src` and `base-uri` are `'none'`, images are data and blob URLs, and the reader page's `frame-src 'self'` stops the frame from navigating elsewhere.
- A content policy does not cover everything. WebRTC ignores it in Chromium and Firefox, and Chromium prerenders and preconnects for a `<link>` without asking it. [The first script in the page](../packages/db/src/doc-data.ts) removes the WebRTC constructors and keeps the page from ever holding a `link`, `iframe`, `frame`, `object`, `embed` or `fencedframe`: methods that create elements by name throw, customized built-in elements are off, a Trusted Types policy drops HTML with such a tag, and newer HTML methods outside that policy are deleted. `document.write` and `javascript:` addresses are refused. Publication rejects a page that contains one of these tags, also in its script text. A browser without Trusted Types gets no rows.
- A link cannot open anything. The [reader](../apps/web/components/doc-live-data.tsx) shows the whole address after a click and opens it only when the viewer agrees. That address can carry rows, so the viewer is the last check.
- When a page sets its own `location`, the policy stops the navigation, but Chromium has already looked up the host and opened a connection. The host name can carry data, and a page that repeats this quickly could send most of a table. The response header [`Connection-Allowlist`](https://developer.chrome.com/blog/connection-allowlist-announcement) prevents it from Chromium 152. It names only the reader's own script. Older Chromium browsers get a notice instead of the page. Firefox and WebKit do not connect for a navigation the policy stops.
- Only PDF can be downloaded. A saved HTML file has no response headers, so nothing would stop those connections.
- PDF export runs the page in an offline browser with the same policy.

The [canary test](testing.md#live-data-in-docs) runs a page that tries each way out we know against a local server. It cannot prove that there is no other. The rows themselves reach everyone who can open the page, including the fields the page does not draw.
AIsa Social requests go to AIsa as well, which sends them on to the social media platforms ([privacy](privacy.md)).

## How is this different from OpenClaw's security problems?

OpenClaw's publicly reported problems included malicious skills published to its open skill marketplace and a series of CVEs in the assistant itself. OpenWaka has no open marketplace: each team's skills are added by its admins or ship in this repository, and each deployment is self-hosted in its owner's accounts. Outgoing and destructive connector actions, MCP tools that are not read-only, ad changes, social media posts and changes, larger paid calls and new scheduled tasks wait for a member's approval, tool and web results are marked untrusted, and commands run in a per-session sandbox whose file mounts cover only its own team's and member's files.
