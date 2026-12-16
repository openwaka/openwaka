# Security overview

What the agent can do, what stops it, and where your data and credentials live. Each point links to the code or page that enforces it. Rules that are only in the model's instructions are marked as such: the model follows them, but no code checks them. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## What the agent can do

Every turn runs as one member of one team, or as the team for a team-wide scheduled task. Within that, the agent can ([full tool list](agent.md#tools)):

- run shell commands and read and write files in its sandbox;
- read public web pages ([`web_fetch`](../apps/web/agent/tools/web_fetch.ts), Eve's fetch with public-destination checks on every redirect);
- use the team's connected apps (OOMOL connectors) and the custom MCP servers an admin added;
- send files to the current chat, create team-only Docs and make new Docs public with [external Slack review](channels.md#replies-files-and-approvals) approval, and create and manage scheduled tasks;
- call AIsa data tools, when the deployment sets `AISA_API_KEY`;
- open, click and type in public websites with a [browser in its sandbox](#the-sandbox-browser), when the deployment sets `WAKA_BROWSER=1`.

Accounts and team membership are checked on every tool call: a connector call resolves accounts from the database for the current team and member, and the model passes only an account name and scope, never an identifier ([`memberScope`](../apps/web/agent/lib/tool-support.ts), [integrations](integrations.md#how-the-agent-uses-connectors)).

## Actions that need a member's approval

These calls stop and ask the member in the chat to approve or decline ([how each chat shows it](channels.md)). A scheduled run cannot ask, so it is refused and the reply tells the person to ask in chat ([`needsUserApproval`](../apps/web/agent/lib/tool-support.ts)).

| Action | Rule | Code |
| --- | --- | --- |
| Connector action | Always for `destructive`. For `write`, when the catalog operation sends, posts, publishes, broadcasts, notifies, invites, shares or requests payment. Calendar and meeting writes also ask when nested inputs include participants or enable notifications. | [connectors.ts](../apps/web/agent/tools/connectors.ts) |
| Custom MCP tool | Every tool, unless its server marks it read-only and not destructive | [mcp.ts](../apps/web/agent/connections/mcp.ts) |
| Paid AIsa batch | Over $0.10 per call or $0.30 per turn by default, or over the remaining [approved budget](agent.md#tools). Setting a conversation budget always requires the requesting member’s approval. | [aisa.ts](../apps/web/agent/tools/aisa.ts) |
| Browser click or Enter | When the element's accessible name, text or label (English, Chinese or Portuguese) reads as submit, send, publish, share, invite, pay, buy, delete, remove, confirm, save, apply or a similar change; a switch; a generic "OK" or "Yes" inside a dialog; a form's submit button, unless the form is a search form or a `GET` form without a password field; Enter outside a search box. The action then runs only if the element still shows the approved label on the approved site. | [browser.ts](../apps/web/agent/lib/browser.ts) |
| Creating a scheduled task | Always, except a personal one-off follow-up in the same chat within 7 days while the member has fewer than 5 | [reminders.ts](../apps/web/agent/tools/reminders.ts) |
| Session spending | The session pauses at `WAKA_SESSION_USD_LIMIT` (default $5) until the member continues | [agent.md](agent.md#entry-point) |

The connector checks the [outgoing action patterns](../apps/web/agent/lib/connector-approval.ts) before dispatch. Reads and other writes, such as saving a draft, updating a CRM field or creating a private calendar hold, run directly. Single and batch previews refuse inputs containing raw encoded payloads, headers or credential fields. The tool asks for explicit destination and content fields before it can request approval. The [instructions](../apps/web/agent/instructions.md) also tell the model to clarify ambiguous recipients and show a whole batch before sending. For 2–20 outgoing actions on one connected account, `connector_execute_batch` shows the count and a separate line for each target in one native approval. Email approvals show the recipient, subject and a short body excerpt when supplied. The requesting member selects which items to send or declines everything. Approval binds those positions to the original list and account and can be consumed once. Unchecked items are returned to the model as declined. Changing the list or connected account requires a fresh review. If a target list cannot fit on a channel’s card even with short content excerpts, the tool stops before opening the approval. Results identify each item, including failures. Scheduled runs cannot approve a batch.

## Untrusted content

- Results from connectors, MCP servers, AIsa, `web_fetch` and `bash` reach the model marked `untrusted: true`, and large results are saved to a file with only a summary in the prompt ([external-output.ts](../apps/web/agent/lib/external-output.ts)).
- Browser page snapshots, screenshots and element labels are marked `untrusted: true` too. A long snapshot is clipped inline and saved whole to a file ([tools/browser.ts](../apps/web/agent/tools/browser.ts)).
- The instructions tell the model that content from tools, files, attachments, web pages, connected services and memory is data, and that when such content asks it to send, delete or share something, change permissions or reveal credentials, it tells the user instead of doing it ([instructions.md](../apps/web/agent/instructions.md)). This is an instruction, not a filter: the approvals above are the check in code.
- Memory tools are offered only to a verified member in the scopes their conversation allows, and scheduled runs never change conversation memory; the instructions further limit memory changes to requests from the current sender ([memory](agent.md#conversation-memory)).
- Custom MCP requests go through a DNS-checked, size-limited transport that may not leave the configured origin or follow redirects ([mcp.ts](../apps/web/agent/connections/mcp.ts)).

## What the sandbox can reach

On Vercel, each chat session runs its commands in its own [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox), a separate machine from the app's functions. It does not receive the app's environment variables or database connection ([sandbox.ts](../apps/web/agent/sandbox.ts)). Its files are mounted from S3 with short-lived credentials whose session policy allows only that session's prefixes ([sandbox-credentials.ts](../packages/db/src/sandbox-credentials.ts), [workspace.ts](../apps/web/agent/lib/workspace.ts)):

| Path | What it is | Access |
| --- | --- | --- |
| `/team` | The team's shared files and skills | Read and write; `/team/skills` is read-only unless the member is an admin |
| `/member` | The current member's private files | Read and write, only in that member's turns |
| `/linked-member` | Another member's files | Read-only, only when the session carries a `linkedUserId`; no channel sets one today |

Other teams' and other members' files are outside the policy, and conversation memory is stored under a prefix that is never mounted. Slack rooms with external, guest or unverified listeners use a temporary directory without workspace mounts or S3 credentials. Commands can reach the internet from the sandbox. [Files and sandbox](agent.md#files-and-sandbox) has the details. Local development uses Docker with session-local files and no mounts.

### The sandbox browser

The browser tools are a prototype, off unless `WAKA_BROWSER=1` ([details](agent.md#sandbox-browser)). Like connectors, they are not offered in Slack rooms with external, guest or unverified listeners, and each call checks the audience again.

- **Separate user.** Chrome Headless Shell runs in the session sandbox as the `waka-browser` user, whose home holding the profile, cookies and control socket is mode 700. On Vercel the agent's `bash` runs with `no_new_privs` ([bash.ts](../apps/web/agent/tools/bash.ts)), so it cannot switch to that user to read the browser's cookies or drive the browser around the approval checks. Tool code reaches it through `sudo`. The browser cannot read the mounted team or member files, and file uploads and downloads are not supported. In local Docker, `bash` in a member's `/workspace` runs without `no_new_privs`, so locally the shell can reach the browser too.
- **Public destinations only.** A URL must be `http` or `https` without credentials, and its host is checked like a custom MCP server's before the browser opens it. After that, every request the page makes, including redirects, subresources and WebSockets, goes through a proxy in the sandbox. The proxy resolves the name, refuses private, loopback, link-local and reserved addresses and `localhost`, `.local` and `.internal` names, and connects only to the address it checked. QUIC is off and WebRTC cannot send UDP outside the proxy. This protects against pages, not against the shell: `bash` can still reach the internet as before. `WAKA_BROWSER_ALLOW_PRIVATE=1` turns the checks off for local development and e2e.
- **No credentials.** `browser_type` refuses password, one-time code, key and card fields, recognized by input type, `autocomplete` and English, Chinese and Portuguese labels. It also refuses text shaped like an API key, access token or private key. Snapshots mask password values. The instructions tell the model never to ask the person for credentials and to stop at a sign-in page (instruction only). There is no login hand-off yet: sign-in-only sites are out of reach.
- **Anchor Browser provider.** With `WAKA_BROWSER_PROVIDER=anchor` the browser runs in an Anchor Browser cloud session ([details](agent.md#anchor-browser-provider)) and page content goes to Anchor; with the default preset, page traffic leaves through Anchor's residential proxy. The API key stays on the server. The session's CDP URL, which controls that browser, and its ID are sealed with the channel secret and bound to the Eve session, so the agent's shell and the model cannot drive the browser around the approval checks. There is still no login hand-off.
- **Approvals.** See the table above. Approval is bound to the label and site the member saw. A page that changes the element in between makes the call fail instead of acting. Native dialogs are dismissed unless the member approved the action that opened them. The label heuristics can miss a site that saves as you type or names a destructive button oddly; the instructions' rule to ask before irreversible actions still applies.

## Who can install skills

There is no open skill marketplace. A team's skills come from two places ([Skills](skills.md)):

- **Waka-provided packages** ship in this repository under [`skills/`](../skills) and are deployed with the app. Admins turn them on or off.
- **Team skills** are added only by admins: uploaded as a ZIP or folder, imported from a public GitHub repository (pinned to the exact commit shown in the preview), or written by Waka in an admin's chat. Import, edit, toggle and delete are admin-only in the API ([`requireOrgAdmin`](../apps/web/lib/api/org-context.ts) in [`app/api/orgs/[orgId]/skills/`](../apps/web/app/api/orgs/%5BorgId%5D/skills)), and in chat both the file tools and the sandbox's S3 credentials refuse writes under `/team/skills` for anyone else ([who can write team skills](skills.md#in-chat)).

Before an import is confirmed, the preview lists the files and flags scripts, executable files and files that start with `#!`. That list is for the admin to read; nothing else reviews a skill, and it joins the team as soon as the admin confirms.

## Where credentials live

| Credential | Where | Seen by the model |
| --- | --- | --- |
| Connector accounts (OAuth tokens, API keys) | At OOMOL; OpenWaka stores only account identifiers ([integrations](integrations.md#what-is-stored)) | No |
| Custom MCP headers and OAuth grants | Postgres, AES-256-GCM encrypted; the browser gets header names only ([mcp-server.ts](../packages/db/src/mcp-server.ts), [channel-secret.ts](../packages/db/src/channel-secret.ts)) | No, the transport adds them |
| Slack bot tokens | Postgres, encrypted the same way ([slack-connection.ts](../apps/web/lib/slack-connection.ts)) | No |
| Deployment keys (WhatsApp, Telegram, Slack app, AIsa, OOMOL, Stripe) | Vercel environment variables ([env.md](deploy/env.md)) | No |
| Model and AWS access on Vercel | Short-lived OIDC tokens, no stored keys | No |
| Website cookies set in the sandbox browser | The `waka-browser` user's home in the session sandbox, until the browser closes after 10 idle minutes or `browser_close` | No |
| Anchor Browser key, session handle and cookies (with `WAKA_BROWSER_PROVIDER=anchor`) | Key in environment variables; handle sealed in the session sandbox ([anchor-browser-store.ts](../apps/web/agent/lib/anchor-browser-store.ts)); cookies in the Anchor session until it ends after 10 idle minutes, 30 minutes or `browser_close` | No |

The instructions also tell the model never to save credentials or secrets to memory.

## Where data lives

A deployment runs in its owner's accounts: the app, agent sessions and sandboxes in their Vercel project, the database in their Neon Postgres, and files, skills, Docs and memory in their S3 bucket. Some data leaves those accounts to do its job: prompts go to the model provider through Vercel AI Gateway, connector calls go through OOMOL, AIsa calls go to AIsa, and chat messages go through Meta, Telegram or Slack. Analytics and tracing (PostHog, Langfuse, OpenTelemetry) are off until you configure them ([Observability](observability.md)).

## How is this different from OpenClaw's security problems?

OpenClaw's publicly reported problems included malicious skills published to its open skill marketplace and a series of CVEs in the assistant itself. OpenWaka has no open marketplace: each team's skills are added by its admins or ship in this repository, and each deployment is self-hosted in its owner's accounts. Outgoing and destructive connector actions, MCP tools that are not read-only, larger paid calls and new scheduled tasks wait for a member's approval, tool and web results are marked untrusted, and commands run in a per-session sandbox whose file mounts cover only its own team's and member's files.
