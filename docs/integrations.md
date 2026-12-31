# Integrations

Setall reaches outside services in these ways, all managed on the console's **Integrations** page (`/connector`):

| | What it is | Who configures it | Where the agent sees it |
| --- | --- | --- | --- |
| [Connectors](#connectors) | Accounts at third-party services (a catalog run by OOMOL), each connected once | Any member for the accounts they add, which they can share; an admin for any team account | [`integration_*` tools](#integration-tools), with the service's own action IDs |
| [Custom REST APIs](#custom-rest-apis) | HTTPS endpoints with stored credentials (team-wide or **Only me** personal) | Admins for team APIs; any member for personal APIs when `allowMemberCustomTools` is on | The same tools, one action per allowed HTTP method |
| [Custom MCP servers](#custom-mcp-servers) | Remote MCP servers added by URL (team-wide or **Only me** personal) | Admins for team servers; any member for personal servers when `allowMemberCustomTools` is on | The same tools, one action per tool that the server lists |
| [Asaas](#asaas) (flag, off by default) | The team's own Asaas account in Brazil, for Pix charges | Admins | The same tools, as `asaas:<action>` |

The built-in AIsa data tools are independent. They need no connection and no account, only the deployment's `AISA_API_KEY`; see [agent.md](agent.md). [AIsa Ads](#aisa-ads) and [AIsa Social](#aisa-social) use the same key to manage the team's ad and social media accounts, which [any full member of the company](#who-may-connect-and-who-may-manage) connects on the Integrations page or from chat. The agent reaches them through the same `integration_*` tools.

## Integration tools

[Five tools](../apps/web/agent/tools/integrations.ts) cover connectors, Social, Ads, custom MCP servers and custom REST APIs. Scheduled runs get the first three. Each source has a [module](../apps/web/agent/integrations) with its own handlers and rules, and a call is routed to one of them by its action ID or `source`. The AIsa data tools keep their own interface.

- `integration_search` lists visible accounts and finds actions. `integration_describe` returns inputs, rules and permissions for up to 20 action IDs. App action IDs that the catalog does not have come back in `unknownActionIds`, with the other actions still described. Apps retain their service IDs. Social and Ads use `social:<operationId>` and `ads:<operationId>`, an MCP tool uses `mcp:<serverId>:<toolName>` and a REST API method uses `api:<apiId>:<METHOD>`. A server or API can be named in `service`. A server that does not answer within 10 seconds is listed as `unreachable`, and the other results still come back. Results never include an MCP server's address, header names or credentials.
- `integration_execute` sends the inputs through the approval and execution handlers of the source, for one `actionId` or a batch of `items`. Scheduled tasks approve app actions by the same action IDs. The tool description names the tools that older tasks may mention, so their instructions keep working. Social and Ads writes stay unavailable to them. [MCP](#how-tools-reach-a-turn) and [REST](#custom-rest-apis) calls read the server or API, the membership, the chat and the permission again before they are sent.
- `integration_connect` prefers the dedicated [social and advertising providers](../apps/web/agent/integrations/routing.ts) for new sign-ins. TikTok Shop and Reddit posts use the app catalog. Existing accounts keep their provider. The app catalog's AIsa entry is hidden. With `source: "custom_api"` it makes the inactive draft of a [custom REST API](#custom-rest-apis) and its private link. MCP servers are added in the console. Without `AISA_API_KEY`, asking for `social` or `ads` says that they are not configured on this deployment.
- `integration_manage` renames and shares app accounts and changes tool permissions. Social and ad accounts retain provider names and team access. Members can inspect team tool settings for these accounts, MCP servers and REST APIs. Admins can change team tool settings, and in direct chats owners can inspect and change tool settings for their own personal MCP servers and REST APIs (while `allowMemberCustomTools` is on), after reviewing the exact account and changes. The card warns when external channels may use a team server or API. The same services validate console edits ([MCP, Social and Ads](../apps/web/lib/api/service-tools.ts), [REST](../apps/web/lib/api/custom-api-permissions.ts)).
- For Social and Ads, the approval rules below are defaults. Off on any affected account blocks execution. Ask requires a card even for reads. Explicit Auto on every affected account allows a change only after an affirmative check that the member requested it or a card approval. Admin-only changes still require an admin's card approval. Execution checks permissions again. A profile-wide read respects all overrides for that operation.

The console shows the same sources on one page.

- **Catalog.** [`unifyCatalog`](../apps/web/lib/unified-catalog.ts) adds the built-in AIsa card, which stays first, and the team's custom integrations to the [catalog list](#catalog-list). Services that belong to one platform in [`PLATFORMS`](../apps/web/lib/integration-platforms.ts) share one card, with the accounts of every provider added up. The app catalog's AIsa entry is left out. TikTok Shop and Reddit posts keep their own cards. **Connected** counts AIsa and working custom integrations too. When a source does not answer within 10 seconds, the page shows the rest with an error and a retry.
- **Platform page.** [`/connector/{service}`](../apps/web/components/unified-integrations.tsx) lists all of a platform's accounts under **Team**, **Shared** and **Private**, for any service ID of that platform. App accounts still open their own page, where they are renamed, shared, reconnected or disconnected. **Add account** makes a social account first, or an ad account where the platform has only that or the person picks it. Every member sees the button. New app accounts of these platforms can no longer be added here, personal ones included.
- **Social and ad accounts.** `/connector/social/{id}` and `/connector/ads/{id}` show who can use the account and its tools. Everyone on the team can look. Only a team admin can change tools, reconnect or disconnect.
- **MCP servers.** The **Tools** area of `/connector/mcp/{id}` sets each tool to Auto, Ask or Off, or resets them all. Admins manage team servers; owners manage their own personal servers while `allowMemberCustomTools` is on (teammates and admins cannot see personal servers). When the server does not answer, it shows the error and only the tools with a saved setting, which can then only be reset.
- **AIsa.** `/connector/aisa` shows what AIsa does and its [automatic spending limit](deploy/env.md#model-and-agent). It has no accounts.
- **Without `AISA_API_KEY`** the platforms and their pages stay with the app catalog. Without the app catalog, AIsa and its platforms still show.

A sign-in starts with [`POST …/integrations/{source}/connect`](../apps/web/app/api/orgs/[orgId]/integrations/[source]/connect/route.ts), which makes the same AIsa request as the [chat tools](#connecting-and-disconnecting) and returns `authorizationUrl`, `sessionId` and `expiresAt`. AIsa does not send the browser back, so the page polls `GET …/connect/{sessionId}` every 3 seconds for `pending`, `connected` or `failed`. An account outside the team's profile counts as failed. The sign-in is [kept and followed](#following-a-sign-in-and-telling-the-admins) like one from chat, so it also completes when the page is closed. Only the person who started it can ask how it went. [`DELETE …/integrations/{source}/{targetId}`](../apps/web/app/api/orgs/[orgId]/integrations/[source]/[targetId]/route.ts) disconnects an account of the team. Connecting needs a [full member](#who-may-connect-and-who-may-manage), signing in again to an account (`reconnectId`) and disconnecting a team admin ([service-connect.ts](../apps/web/lib/api/service-connect.ts)).

[GET /api/orgs/{orgId}/integrations](../apps/web/app/api/orgs/[orgId]/integrations/route.ts) lists visible accounts (team plus the caller's own personal MCP/API when enabled), `canManage`, the automatic AIsa limit and any unavailable sources. [GET and PATCH /api/orgs/{orgId}/integrations/{source}/{targetId}/tools](../apps/web/app/api/orgs/[orgId]/integrations/[source]/[targetId]/tools/route.ts) use the connector tools format below with unprefixed operation IDs. [GET and PATCH /api/orgs/{orgId}/mcp-servers/{id}/tools](../apps/web/app/api/orgs/[orgId]/mcp-servers/[id]/tools/route.ts) do the same for an MCP server, with the bare tool name as `actionId`. When the server cannot be reached, GET adds `probeError` and lists only the saved overrides, and PATCH refuses a new mode with 502 but still accepts a reset. Admins write team server policies; owners write their own personal server policies while `allowMemberCustomTools` is on.

The [policy store](../packages/db/src/service-tool-policy.ts) keeps every tool setting in one table, `service_tool_policy`, by team, source, target and action. The target is a connected account, a REST API, an MCP server, or a social or ad account at AIsa, so it has no foreign key. Deleting an account, API or server deletes its settings in the same transaction, and deleting a team removes all of them. An MCP tool that its server renames starts without a setting.

## Connectors

[Approval copy](../apps/web/agent/lib/connector-approval-copy.ts) labels replies in the original email thread. It shows the recipient and subject when supplied, without a separate mailbox read. A Google Calendar event identifies the default calendar or names a specific one. The [notification setting](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) distinguishes all guests, guests who do not use Google Calendar, and none. This is independent of the outside-company warning. Only the review text changes. Selection, approval matching and execution still use the full inputs.

A nested input keeps the name of the field it belongs to and its own, such as `desconto: valor: 10`. Each entry of a list stays on one line with its fields separated by `|`, such as `itens: descricao: Camiseta | quantidade: 3 | valor: 89.9`, so a quantity cannot be taken for a price. A value that contains `|` itself is quoted. An object that holds only an ID shows it under the object's name. The names are the ones the service uses.

A connector is an authorized account at a service such as a shop platform, an ad network or a SaaS app. The service catalog, the sign-in flows and the action execution all run on OOMOL's hosted [OpenConnector](https://github.com/oomol-lab/open-connector) service (`https://connector.oomol.com`). Setall keeps the list of accounts per team, decides who may use each one, and calls OOMOL when the agent runs an action.

### Setup

Connectors are optional and switched on by environment variables (full list in [deploy/env.md](deploy/env.md)):

| Variable | Purpose |
| --- | --- |
| `OOMOL_PERSONAL_API_KEY` | Team key. Reads the service catalog and action schemas, and manages provider configs. Without it connectors are off. |
| `OOMOL_PROJECT_API_KEY`, `OOMOL_PROJECT_ID` | Project credentials. Connect and disconnect accounts, and execute actions. Execution needs both of these and the team key. |
| `OOMOL_ORGANIZATION_NAME` | Optional. The deployer's OOMOL team name. |
| `OOMOL_CONNECTOR_BASE_URL` | Optional. Defaults to `https://connector.oomol.com`. |
| `WAKA_CONNECTOR_OAUTH_APPS` | Optional. OAuth apps the deployment provides for services without a hosted client; see [Apps provided by the deployment](#apps-provided-by-the-deployment). |

The OAuth return address is built from the app's public URL (`BETTER_AUTH_URL`). In production a deployment without it cannot start an OAuth sign-in.

When the team key is missing, the Integrations page shows "The integration catalog isn't set up on this deployment", the account endpoints answer `503 connector_runtime_unconfigured`, and the agent finds no app actions. Custom REST APIs and MCP servers are unaffected. With the team key but not the project credentials, the catalog can be browsed but accounts cannot be connected, and the agent can search the catalog but cannot execute actions.

### Catalog list

The public [directory](../apps/web/components/landing/integration-directory.tsx) filters a featured list in the browser. Choosing a service opens a localized draft in web chat through the existing login destination. The user sends the request and completes authorization separately. The directory needs no access to the team catalog or connected accounts.

`GET /api/orgs/:orgId/connectors` returns the full catalog visible to the member in one response. A service appears if it can be connected or the member can see an existing account for it. Third-party chat-app connectors (`slack`, `slackbot`, `telegram`, `imessage`, `microsoft_teams`, `microsoft_teams_bot`, `whatsapp`, `chat_api_for_whatsapp`) are hidden from the catalog, quick sign-in lists, new-connection flows and unconnected agent discovery because Setall connects those platforms directly through **Chat apps** (`/channels`); an already-connected legacy account stays visible so its owner or an admin can disconnect it, without allowing new connections or reconnects. The disconnect confirmation links to [steps for removing access in the other service](../knowledge/manual/old-chat-connections.md). The response includes category totals, search aliases and account counts. The console handles search, filtering and sorting from that list, and adds cards as the member scrolls.

Services arrive in Popular order, the same for every team. [connector-popularity.ts](../apps/web/lib/connector-popularity.ts) lists the most used services by hand, because the catalog carries no popularity; the rest follow by name. Edit that list to move a service. Connected services keep their place in **All** and have their own tab.

Each service includes totals for active, reconnecting and expired accounts, broken down by scope in `accounts.team` and `accounts.personal`. The [catalog](../apps/web/components/connector-view.tsx) shows active counts on one card per service in both **All** and **Connected**. The [service page](../apps/web/components/connector-accounts.tsx) groups all visible accounts by scope, including expired and reconnecting accounts, newest first within each group.

Instances share the OOMOL summaries and connectability results in the Next.js Data Cache with one-hour revalidation. The list reads account counts for the current member on each request. See [catalog-connection.ts](../apps/web/lib/api/catalog-connection.ts).

### Who can use an account

Every account belongs to one team. Its owner chooses who can use it on the account's **Access** tab:

| | Only me | Specific teammates | Whole team |
| --- | --- | --- | --- |
| `accessScope` | `personal` | `shared` | `team` |
| Stored as | `ownerMemberId` set, no grants | `ownerMemberId` set, 1 to 50 `connection_member_access` rows | `ownerMemberId` null, no grants |
| Who sees and uses it | The owner | The owner and the chosen teammates | Every member |
| Direct chats and personal scheduled tasks | Yes | Yes | Yes |
| Verified internal Slack channels and group DMs, interactive | Yes, for the requester | Yes, for the owner or a grantee when team accounts are enabled | Yes, when enabled |
| Other shared rooms and scheduled team tasks | No | No | Subject to room policy and external access settings |
| Who renames, reconnects, disconnects it or sets its tool permissions | The owner | The owner | Admins and the member who connected it (`connectedByUserId`) |
| Who can change access | The owner, to any of the three | The owner, to any of the three | The same people, to any of the three; the account becomes their own |
| Who can allow external Slack channels | — | — | Admins |

`scope` in the API and the agent tools is the ownership, `personal` or `team`: a shared account is still its owner's personal account, and changing access never changes the sign-in it uses. `accessScope` is derived by [`connectionAccessScope`](../packages/db/src/connector.ts) and never stored.

- **Management.** [`canManageAccount`](../apps/web/lib/api/org-role.ts) is the one rule for the console and the chat tools, checked again under lock before a save. Other members get `canManage: false` on a team account, a read-only Tools tab and no Settings tab. Management calls return 403.
- **Visibility.** [`visibleConnectionWhere`](../packages/db/src/connector.ts) is the one filter for the console, the agent and scheduled runs. Accounts outside it return 404, to admins as well.
- **Before sharing.** [`accountContentNotice`](../apps/web/lib/mailbox-services.ts) picks the sentence that says teammates can see everything in the account. For a mailbox it also names sign-in codes and password resets. The Access tab, the connect dialog, the page behind a chat's sign-in link and the approval card of a share in chat all show it.
- **Shared with a teammate.** The teammate gets `canManage: false`, the owner's name in `sharedBy`, a read-only Tools tab and no Settings tab. Management calls return 403. They never learn who else has access. They can leave the list, and only the owner can add them again.
- **Revoking.** Each tool call and each scheduled run reads the grants again. A removed teammate's next call, an approval that was still open and their next scheduled run all fail.
- **Giving an account to the team.** Any member can do this with an account they own. The grants are deleted in the same transaction, and the sign-in and tool permissions are kept. The member who connected the account keeps managing it alongside the admins until an admin reconnects it.
- **Reconnecting.** Whoever starts a reconnect becomes `connectedByUserId`, on the console and from a chat link alike, because that step already revokes the previous sign-in. If an admin reconnects a member's team account, the member can no longer manage it or take it back, even if the admin does not finish signing in. Reconnecting pauses [app event handlers](scheduled-tasks.md#connected-app-events) until explicitly resumed. A reconnect by another person also deletes the account's [live data sources](architecture.md#live-data-in-docs). Renaming, tool permissions and access changes leave `connectedByUserId` as it is.
- **Taking a team account back.** Whoever switches it to personal or shared becomes its owner, and `allowExternalChannels` is reset. If an admin does this, the member who connected it loses access unless the admin shares it with them.

[The account endpoint](../apps/web/app/api/orgs/[orgId]/connectors/[service]/accounts/[id]/route.ts) accepts one of these changes per PATCH:

| Body | Effect |
| --- | --- |
| `{ scope, expectedScope }` | Moves the account to `personal` or `team`. `expectedScope` is the `accessScope` the page showed; 409 if it changed, or if ownership would change during a sign-in |
| `{ sharedMemberIds }` | Replaces the whole list. An empty list makes the account personal. 400 for more than 50 members, or for one who is not on this team or has a Slack-only or Teams-only membership. On a team account, the caller also becomes its owner; 409 during a sign-in |
| `{ leaveShared: true }` | The caller gives up an account shared with them |

A service can have several accounts (for example two shops). Each has an account name, 1 to 40 characters, unique per team and service across all of them. The agent picks an account by name and scope, and asks when more than one matches.

An account is **active** when it can run actions, **reconnecting** while a sign-in is in progress (an attempt is abandoned after one hour), and **expired** when the service rejected the sign-in or the attempt did not finish. An expired account is reconnected from the console; the account name and scope are kept.

In a [shared web goal](security.md#shared-web-goals) a colleague can use only team accounts. The owner's first interactive use of a personal account asks for consent and warns that everyone in the conversation can see the result. The owner's next message after a change to the group asks again. Automatic checks use team accounts and the personal accounts [approved for the goal](scheduled-tasks.md#goals).

### Connecting an account

The service page offers the sign-in modes the service supports:

- **One-click authorization (OAuth).** The console opens a popup to the service. After approval OOMOL returns to `/connector/callback` (`apps/web/app/(app)/connector/callback/page.tsx`), which tells the opener and closes the popup; if the popup was not used, it goes back to the service page. The page then confirms the attempt with OOMOL. The [native client](channels.md#native-client) starts with `?from=app`, and OOMOL returns to `/connect/app` (`apps/web/app/(app)/connect/app/page.tsx`), which shows the result and a button back to the app. The address only picks the text: the client polls the service's accounts, and only an active account counts as connected.
- **API key** and **entered credentials.** The values are sent to OOMOL and are not stored by Setall. When the service refuses them, or answers 404 because the account address is wrong, [the save handler](../apps/web/lib/api/catalog-connection.ts) can include a short, single-line reason in the 422 response to the submitting form. The Integrations dialog and the page opened from chat show it below the usual message. Generic errors and messages that echo a submitted value are omitted. The reason stays out of chat, logs, analytics and storage.

Adding an account (not reconnecting one) to a service in [`app-event-examples.ts`](../apps/web/lib/app-event-examples.ts) offers what Setall can watch it for, once. The list holds services whose [app events](scheduled-tasks.md#connected-app-events) are polled, and GitHub, which pushes them. Other push services are left out until delivery of their events is confirmed. Without [webhook setup](deploy/env.md#app-events), neither place offers anything.

- **On the service page**, a panel above the accounts lists example requests. Each opens web chat with the request in the composer and sends nothing. The panel is page state: dismissing it or loading the page again removes it.
- **In a chat**, the result of the tool call that added the account carries a `note` for the model: finish the request first, then it may offer this in one sentence, and never set it up unasked. The note is left out wherever no event handler could be set up: scheduled and event runs, members without a console account in Teams, rooms with outsiders or that cannot be verified, and a personal account in a shared room.

**From a chat** (web chat, Slack, Microsoft Teams, and private Telegram, WhatsApp and iMessage chats). For a missing account, reconnect or explicit request, [the connector handlers](../apps/web/agent/integrations/connectors.ts) validate the service against [SERVICE_ID_RE](../apps/web/lib/connector-connect-mode.ts) before authorization, including during catalog outages. For team OAuth they check the requester's current admin role. Other members get the admins’ names and the link of the service’s page, and no challenge. [Redemption](../apps/web/lib/api/chat-connect.ts) checks the role again.

For eligible requests the chat shows a private sign-in link and the turn waits for it (eve's interactive sign-in, [connector-sign-in.ts](../apps/web/agent/lib/connector-sign-in.ts)):

1. The link `/connect/<token>` is encrypted ([connect-link.ts](../apps/web/lib/connect-link.ts)): team, member, service, scope, the account to reconnect if any, eve's callback URL and a one-hour expiry. The connection page shows the target team, including for personal accounts and reconnects. Opening that page starts nothing, so a link preview uses nothing up. For a new account the page always stops, even for the requester. Everything on it is prefilled, so one button goes on: they name the account (1 to 40 characters; a name already in use comes back to the field), and can use one that already works instead. When the person asked in a direct chat or a verified internal Slack room without saying personal or team, the link carries `chooseScope` and the page also asks who can use the account, with **Only me** selected (**Team** for an admin who asked in a room). A picked scope is accepted only on such a link and passes the same checks as a team link. Team accounts are listed there only when the requester is signed in. A browser already signed in to the service can approve without showing anything, so this page is where the person sees what is about to be connected. A new account asked for in a verified internal Slack room can be the person's own, so its link also carries the room's session as `roomSession` and the page says above its sign-in button that everyone in that channel sees the results. With nothing to choose (a reconnect of one named account whose sign-in expired, or a [chat app](channels.md)) and the browser signed in as the requester, the page skips itself on the server: it redirects to `GET /api/connect/start?token=…`, which checks the same again and starts the sign-in (anyone else, and any request that is not a top-level GET of a document, such as a prefetch, prerender, `HEAD` or embed, is sent back to the page with `?stay=1` and uses nothing up). An account that works but lacks a permission stops at the page: a new sign-in replaces the current one, and the page says to approve every permission, or to enter a key that has it. Adding a team account, or reconnecting one they connected, needs the requester signed in to the web app, unless they are a [Slack-only or Teams-only member](auth-and-teams.md) without a web login. Reconnecting one that someone else connected needs a signed-in admin. A browser signed in to another account gets a button that signs it out and leads back to the link after sign-in. When the person the link is for is no admin and an admin is needed, no sign-in would open it, so the page only says to ask an admin to connect or reconnect it in the web app.
2. **Continue** posts to `/api/connect/start`, which starts the OAuth sign-in with the return address `/connect/callback` and keeps the attempt, with the chosen name, in an HttpOnly cookie, one per attempt.
3. `/connect/callback` confirms the attempt with OOMOL, then posts the result to eve's callback, which resumes the turn. eve answers 404 both when the turn stopped waiting and when it could not take the result, so a 404 is retried; the account stays saved either way. A turn also stops waiting when the person writes something else, stops the reply or lets an hour pass, while the link still works. [connect-origin.ts](../apps/web/lib/connect-origin.ts) therefore keeps the asking chat beside each link, and [a hook](../apps/web/agent/hooks/connect-origin.ts) marks it when the turn moves on. An account connected after that is announced once by [a short turn in that chat](../apps/web/agent/channels/connect-follow-up.ts), which asks whether to go on with the earlier request and does nothing with the account before the person answers. A turn that only waits for the same sign-in again (the same service, scope and account) goes on with that message instead. A chat busy with anything else, or whose history takes longer than 10 seconds to read, gets a fixed reply once it is done, so a waiting approval stays open. Who reads a goal’s conversation is looked up again first, because it may have been shared or made private since. A connection that a delegated task asked for is announced in the chat, not in the task's own session. If the chat cannot be written to, or Slack or Teams did not answer who is in it, the asking chat is kept and tried again up to twice. Every try has the same idempotency key, so the chat hears about it once. If none works, the page says to go back to the chat. When the link carries `roomSession` and the person connected the account as **Only me**, [reads with it in that thread](#how-the-agent-uses-connectors) are recorded as agreed to before the chat is told. The page and both start endpoints require a different signed-in member to switch accounts before choosing an existing account, signing in or saving credentials. The page shows the result; while OOMOL has not reported yet it checks again every few seconds.
4. The account is usable at once, Private or Team, and the resumed turn continues the original request. In Slack, sign-in started in a DM stays in that DM thread. In internal rooms the card stays in the thread, names the member it waits for and holds no link: Slack says who pressed it, and only that member gets a dialog with the link. In [rooms requiring review](channels.md#slack) the card goes to the requester’s DM. Setall updates the card via `chat.update` when sign-in finishes or is cancelled. Only a failed post falls back to a requester-only ephemeral card, replaced via the captured `response_url`. Telegram edits the card in place and web chat replaces the button with the settled status. WhatsApp and iMessage get the link as text and one more message when the sign-in ends. A card whose turn moved on keeps its button. A failed or expired one says to ask again for a new link and, except in a shared room, links to the service’s page. In Microsoft Teams the card goes to the private chat, except for a [team account asked for in an internal room](channels.md#connecting-a-team-account-in-a-teams-room). A Private link is shown only to the requester, works once and expires in an hour. A signed-out visitor can still use a personal link. A signed-in visitor must match the requester.

A service that needs an API key or entered credentials uses the same link and page. The page shows the [fields the service declares](#connecting-an-account) instead of the button to its sign-in, and posts them to [`/api/connect/credentials`](../apps/web/app/api/connect/credentials/route.ts), which checks them like the service page does, saves the account and resumes the turn. A refused value is reported on the page and leaves the link usable. The values never reach the chat, a log or the model. When the team must first add its own OAuth app, no link is shown: the tool names the admins, or tells an admin where to set it up. A scheduled run never shows a sign-in link; its result links to the service’s page.

### The tools page of a Slack invitation

**Get started** in [Setall's invitation](channels.md#slack-invitations) opens a phone page where a colleague says where they work and connects their own tools, without signing in to Setall. It is also at `/connect/<token>`. The encrypted link names the team, the Slack workspace and the Slack user, works any number of times for 30 days, and is only sent to that person's DM. The `phone-onboarding` [flag](observability.md#feature-flags) puts the button there and is off by default. A link that was sent works either way.

The page shows one of three screens: the question where they work until it is answered or skipped ([invitee-page.tsx](../apps/web/app/%28app%29/connect/invitee-page.tsx)), then the tools ([tools-view.tsx](../apps/web/app/%28app%29/connect/tools-view.tsx)), or, once they asked Setall to stop, a way back. Every answer is a form that posts to `/api/connect/start`.

- **Where they work.** The answer is their [department](auth-and-teams.md#account-settings), saved by the same service as in Profile. The tools that suit it come first. **Skip for now** saves `other`, so the page does not ask again.
- **Stopping.** **Stop messages from Setall**, below the question and below the tools, and **Undo** change [what Setall may send them by itself](channels.md#slack-invitations).
- **Joining.** Opening the page adds nobody to the team, so link previews are safe, and stopping adds nobody either. Answering or skipping the question does, and so does choosing a service, under the same rules as [writing to Setall in Slack](channels.md#identity). A guest or a person who was removed from the team gets the expired-link page instead, as does everyone once the team disconnects that workspace.
- **Sign-in.** Choosing a service goes to its sign-in in the same window, because the browsers inside chat apps can block popups. `/connect/callback` returns to the page. `?failed=<service>` names a service that did not connect.
- **Accounts.** The page connects one Private account per service: a service with a working account is shown as connected, and an expired account is signed in to again. It says by name who can use the accounts and whom the link is for, because anyone else who gets the link and signs in gives their account to that person.
- **What it lists.** `listSignInServices` in [catalog-connection.ts](../apps/web/lib/api/catalog-connection.ts) returns the services that a sign-in alone connects for this team: hosted by OOMOL, [provided by the deployment](#apps-provided-by-the-deployment) or with the team's own app. Services that need a key are left out.
- **The first update.** A tool that connects plans a personal, one-off [scheduled task](scheduled-tasks.md) two minutes later in the person's own Slack DM, in the page's language and their Slack time zone ([first-update.ts](../apps/web/agent/lib/first-update.ts)). Setall does not ask Slack for `im:write`, so when it knows no DM with the person yet, a message that the update is on its way opens one. The update reads all their Private accounts. Another tool in the meantime moves it back, and one after that brings another update from the same task. Setall plans none for people who have automations of their own, deleted this one, or already get it every weekday. The result has a button that turns the task into one that runs Monday to Friday at 8:30. Only its reader can press it. A task counts as this update while its instruction is the original one, so rewording it makes it an ordinary task.

### The first steps after an ad

An ad opens a phone page of its own, `/for/shops`, `/for/agencies` or `/for/software` ([page.tsx](../apps/web/app/%28landing%29/[locale]/for/[page]/page.tsx), out of search engines and the sitemap). **Continue with Slack** is a [direct install](channels.md#slack) with `?from=start`; email and Google go through `/login`. Everyone arrives at `/start`, which works for any signed-in member. The `phone-onboarding` [flag](observability.md#feature-flags) opens all of this and is off by default: `/for/{page}` is then not found, and `/start` and its pages lead to `/chat`.

1. **Connect a tool.** The page asks for a tool that the company uses. Each row stands for an update from [`start-updates.ts`](../apps/web/lib/start-updates.ts): it names the services that know it and says what Setall finds there. An update appears when `listSignInServices` returns one of its services. The one that needs no tool goes by its own name and comes last. Choosing a row posts `update` and `service` to `/api/connect/start`, which signs the member in to a Private account as on the tools page, and returns to `/start/<update>`. `?failed=<service>` names a service that did not connect.
2. **The first report.** `/start/<update>?job=<id>` ([report-view.tsx](../apps/web/app/%28app%29/start/[update]/report-view.tsx)) asks for the report as the `quiet` first message of a [job](channels.md#jobs) and polls that conversation. The message and the job have the same ID, so opening the page again follows the request that is under way and sends no second one. A reply without a level-1 heading is no report: the page goes on to `/chat?job=<id>`, where Setall's question can be answered.
3. **Every morning.** Once the first report is there, the page creates a personal [automation](scheduled-tasks.md) for 8:30, daily or on Mondays, in the member's [own Slack DM](scheduled-tasks.md#destination), and sends this first report there too. `?task=<id>` then names it, so opening the page again creates and sends nothing. The page can change its time or turn it off. When Slack cannot be used, the page says why and offers the same automation in web chat.
4. **Inviting.** `/start/invite` lets an admin whose team has Slack [write to colleagues](channels.md#slack-invitations). Everyone is chosen at first, and the admin can leave people out before sending. Others go on to `/chat`.

**While new teams need an approved application.** With [early access](auth-and-teams.md#early-access-applications) on, `/for/{page}` has the application button of the other public pages in place of its sign-in buttons. The addresses behind them open no other way in: the direct install with `?from=start` ends on `/apply` like any other and leaves no account, team or installed app, and `/start` leads someone without a team to the notice on `/onboarding/org`. Colleagues who are invited join a team that exists, so nothing changes for them.

**In another app's browser.** Google signs nobody in inside apps such as Instagram ([in-app-browser.ts](../apps/web/lib/in-app-browser.ts)). There, Google and its services lead to **Open in Safari** (or the phone's own browser) and **Copy link**. From `/start` that link is a [handoff link](auth-and-teams.md#going-on-in-another-browser), because the other browser does not know the member.

`/api/connector-oauth/callback` is the redirect URI given to a service's OAuth app. It redirects (302) to OOMOL's own callback with the query string unchanged ([proxy.ts](../apps/web/proxy.ts)). The answer to a [Microsoft approval link](#microsoft-administrator-approval) arrives there too and goes to Setall's result page instead.

Some services have no OAuth client hosted by OOMOL, or need one per team. For those an admin registers the team's own OAuth app on the service page: client ID, client secret and the requested permissions, using the callback URL the page shows. Each team can register one app per service; members then authorize their own accounts against it. The app lives only in OOMOL, as a provider config whose slug is derived from the team and service; Setall keeps no copy of the secret. The deployment can also [provide an app](#apps-provided-by-the-deployment) for such a service, so teams can connect without registering their own; a team's own app takes precedence over it.

`/api/orgs/:orgId/connectors/:service/oauth-application` manages the app, admins only ([route](../apps/web/app/api/orgs/%5BorgId%5D/connectors/%5Bservice%5D/oauth-application/route.ts), `saveOAuthApplication` and `deleteOAuthApplication` in [catalog-connection.ts](../apps/web/lib/api/catalog-connection.ts)):

| Method | Body | Result |
| --- | --- | --- |
| `POST` | `{ clientId, clientSecret, scopes, extra?, secretExtra? }` | Creates the app. `409 oauth_application_exists` if the team already has one. |
| `PUT` | Same as `POST` | Replaces the app. `404 not_found` if the team has none. |
| `DELETE` | None | Removes the app. `404 not_found` if the team has none. The service then uses the deployment's app if it provides one, otherwise OOMOL's hosted client if it has one, and otherwise needs setup again. |

The form uses the provider's non-`connectOnly` `clientConfigFields` and pre-fills public defaults. For example, QuickBooks Online defaults to `extra.environment = "production"`. A `connectOnly` field belongs to an individual sign-in: optional `connectOnly` fields are omitted from app setup (using provider defaults at sign-in), while a required `connectOnly` field or an unsupported field declaration blocks app setup with `409 oauth_fields_unsupported`. Hosted clients still use provider defaults for optional fields.

[Field validation](../apps/web/lib/connector-connect-mode.ts) runs before replacement. Both objects accept only keys declared for that location. Values are trimmed strings up to 4,096 characters, including JSON supplied as valid JSON text. Only `extra` accepts string arrays (up to 32 nonempty items, one per line in the form). Empty optional values are omitted. Unknown keys, missing required values and violations of provider limits return `400 invalid_input`.

The form and server reject masked values for the client secret, password inputs and all `secretExtra` fields with `400 oauth_client_secret_masked`. [`maskedOAuthSecret`](../apps/web/lib/connector-oauth-scopes.ts) detects values made only of mask characters or containing a run of four or more (such as `*`, `•` or `·`). Saving does not otherwise verify the secret.

OOMOL provider configs cannot be edited, so `PUT` deletes the old config and creates a new one with the same slug. Before either `PUT` or `DELETE` touches OOMOL, every account authorized through the old app, Private ones included, becomes **expired** with its OOMOL identifiers cleared: the trigger queues their revocation, and a reconnect uses the team's current app (or the deployment's app, or the hosted client) instead of failing with `oauth_application_missing`. Unnamed sign-in attempts on the old app are deleted. Setall then asks OOMOL to disconnect those accounts (best effort) and delete the config. If that delete fails, the app stays and the expired accounts reconnect against it; if creating the replacement fails, the team has no app until an admin saves one. Accounts authorized through the deployment's app are not touched by either.

Where OOMOL declares selectable permissions, the page lists them as options. Each option has a label, a risk level (standard, sensitive or destructive), and may be required, selected by default, or depend on another option. Dependencies are added automatically, required options cannot be cleared, and at most 256 scopes of up to 256 characters are accepted ([connector-oauth-scopes.ts](../apps/web/lib/connector-oauth-scopes.ts)). A service can also declare only extra permissions on top of its ordinary ones, as [SharePoint](#sharepoint) does. The page then lists the ordinary ones too, selected, under their raw names, because a saved selection replaces the service's defaults.

### Microsoft administrator approval

Many Microsoft organizations let only an administrator approve an app that reads files or mail. The member then stops on a Microsoft page, and OOMOL reports the sign-in as unfinished without a reason. So [microsoft-approval.ts](../apps/web/lib/microsoft-approval.ts) gives the Microsoft services in the catalog an `adminApproval` value, on the account list and on the chat sign-in page. Each account has its own value there, because a reconnect can keep another app than a new account gets:

- **The sign-in uses the deployment's app.** `url` is Microsoft's organization-wide consent link with that app's client ID and permissions, and `/api/connector-oauth/callback` as the return address, which the app already has. Without `scopes`, and when the catalog lists no permissions for the service, the link asks for `.default`: only the permissions registered on the Entra app, so register every permission the sign-in asks for. A specific `extra.tenant` is used as is, and `common` becomes `organizations`. With `consumers` there is no administrator, so nothing is offered.
- **It uses the team's own app or OOMOL's hosted client.** `url` is null. An administrator connects their own account first and consents for the organization on Microsoft's page.

The service page shows this after a sign-in window closes without connecting. The chat sign-in page shows it below the button, because a person stopped by Microsoft does not come back to Setall. `/connect/admin-approval` is a public page that shows Microsoft's answer. That answer is unsigned, so nothing is stored or unlocked from it: members connect as usual afterwards.

An app used outside its own Microsoft organization also needs [publisher verification](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview), or Microsoft can refuse members there.

### Apps provided by the deployment

A deployment can provide an OAuth app for a service, typically one without a hosted client, so any team can connect it without registering its own app. The operator registers the app at the service with the redirect URI `<BETTER_AUTH_URL>/api/connector-oauth/callback`, then sets `WAKA_CONNECTOR_OAUTH_APPS` to a JSON object keyed by service ID (the last part of the service page URL, `/connector/<service>`), read by [connector-oauth-apps.ts](../apps/web/lib/connector-oauth-apps.ts):

```json
{
  "bling": { "clientId": "<client id>", "clientSecret": "<client secret>" },
  "example_erp": {
    "clientId": "<client id>",
    "clientSecret": "<client secret>",
    "scopes": ["orders:read"],
    "extra": { "environment": "production" },
    "secretExtra": { "partnerKey": "<partner key>" }
  }
}
```

`clientId` and `clientSecret` are required. `scopes`, `extra` and `secretExtra` follow the same rules as a team's app above; without `scopes` the app asks for the permissions the service selects by default.

A new sign-in uses, in order, the team's own app, the deployment's app, OOMOL's hosted client; with none of them the service needs setup. A reconnect keeps the app the account was authorized with, unless that was an earlier version of the deployment's app (see below). This applies on the console and to chat sign-in links alike.

On the service page an admin sees "Using the OAuth application provided by this deployment" instead of the setup form, and can still register the team's own app; removing it returns the team to the deployment's app. The secret never leaves the server: the console and the API learn that the deployment provides an app (`deploymentAvailable` in the account list's `oauthSettings`) and, for a Microsoft service, its client ID inside the [approval link](#microsoft-administrator-approval).

All teams share one OOMOL provider config per deployment app, created on the first sign-in with a slug derived from the service and the app's values (`waka-deployment-<hash>`). Each team still authorizes its own accounts, as itself. Saving, replacing or removing a team's own app does not touch accounts on the deployment's app. Because the slug changes with any value, editing an entry (for example rotating the secret) creates a new config on the next sign-in: accounts on the old one keep working, and a reconnect moves them to the new one. Removing an entry stops new sign-ins through it; connected accounts keep working, and a reconnect then needs the team's own app. Setall does not delete configs it no longer uses.

The setting is checked when the web server starts and during the Vercel build, like the billing settings. Invalid JSON, a key that is not a service ID, an unknown field, a missing, blank or overlong value, a masked secret, or malformed `scopes`, `extra` or `secretExtra` stops the start with an error naming the entry and field but never a value. Rules that come from the catalog are checked when the service is used: if the service has no OAuth sign-in, needs a value per sign-in, or the entry misses a required field, sets an undeclared one or asks for permissions the service does not offer, the entry is ignored and the service behaves as if the deployment provided no app. Without the setting nothing changes.

### Privacy requests about these apps

Some store services require the owner of an app to accept data protection requests: delete a store's data after it removes the app, delete one customer's data, or report which data is held about a customer. [connector-privacy.ts](../apps/web/lib/api/connector-privacy.ts) receives them for the apps in `WAKA_CONNECTOR_OAUTH_APPS`. Register these addresses at the service:

| Request | Address |
| --- | --- |
| Store removed the app | `<BETTER_AUTH_URL>/api/connector-privacy/<service>/store-redact` |
| Delete a customer | `<BETTER_AUTH_URL>/api/connector-privacy/<service>/customer-redact` |
| Report on a customer | `<BETTER_AUTH_URL>/api/connector-privacy/<service>/customer-data-request` |

Supported service: `nuvemshop`, which signs the raw body with the app's client secret in `x-linkedstore-hmac-sha256`. An address returns 404 unless the deployment provides an app for the service and `WAKA_PRIVACY_CONTACT` is set. A missing or wrong signature returns 401, a body over 64 KB returns 413, and a body without a store ID returns 400.

A valid request goes to `WAKA_PRIVACY_CONTACT` by email with the service, the request type and the store, customer, order and request IDs. The customer's name, email, phone and tax ID are left out, and nothing is stored or logged. The service gets 200 only after the email service accepted the message, otherwise 503, so it sends the request again. A repeated request produces one email for as long as the email service remembers the key (Resend: 24 hours).

**Nothing is deleted automatically.** Setall does not store the service's store ID with a connected account, so it cannot tell which team a request belongs to. The person who receives the email finds the store's team, answers within the legal deadline and uses the deletion that exists today:

- The connected account: an admin disconnects it, which also asks for the authorization to be revoked.
- Conversations, files, memory and Docs that hold the store's or the customer's data: the team deletes them. Setall has no search across teams for a customer.
- Everything: the team or the member deletes [the account or the team](auth-and-teams.md).

A team that registered its own app with a service is the contact for that app's requests.

### SharePoint

The `sharepoint` service comes from the catalog like any other: the [generic tools](#how-the-agent-uses-connectors), [account access](#who-can-use-an-account), [tool permissions](#tool-permissions) and the [Microsoft approval link](#microsoft-administrator-approval) apply without code of its own. It acts as the signed-in work or school account through Microsoft Graph, so it reaches what that person can open, and everyone who can use the account reaches the same.

An Entra application for it, provided by the deployment or registered by a team, supports work or school accounts, has the Web redirect URI `<BETTER_AUTH_URL>/api/connector-oauth/callback` and these delegated Microsoft Graph permissions:

| Permission | Needed for |
| --- | --- |
| `User.Read`, `offline_access` | Signing in and staying signed in |
| `Files.ReadWrite` | Excel workbooks, reading included |
| `Sites.Read.All` | Finding sites, libraries and files, downloading files, reading lists |
| `Sites.ReadWrite.All` | Uploads, replacing files, folders, sharing links, list items |
| `Files.Read` | Listing Excel tables without write access. Not requested by default |
| `Sites.Manage.All` | Only creating lists. Not requested by default |

A deployment entry must set the tenant, or it is ignored:

```json
{
  "sharepoint": {
    "clientId": "<application (client) ID>",
    "clientSecret": "<client secret value>",
    "extra": { "tenant": "organizations" }
  }
}
```

Without `scopes` it requests the first five permissions. To allow creating lists, set `scopes` to those and `Sites.Manage.All`. Leaving out `Files.ReadWrite` and `Sites.ReadWrite.All` gives a read-only app that cannot read Excel cells. `Sites.*` permissions reach every site the person can open, and Microsoft's default policy for new organizations lets only an administrator approve them.

With the default tool permissions, reads run directly, and so do `upload_file`, `create_folder`, `create_list`, `create_list_item`, `update_list_item` and `add_table_rows`. `create_sharing_link` asks because it opens an item to others. The catalog marks `replace_file` and `update_range` as ordinary writes, and they ask because their descriptions say that they overwrite content. The sharing card shows the link type and who can use the link. Sharing and cell changes take only an item ID, so their cards cannot name the file.

The service has no action that deletes, moves or renames something or changes existing permissions, and no triggers, so it cannot start [app event handlers](scheduled-tasks.md#connected-app-events). Setall passes file content inside the action's input, so uploads suit small files.

### What is stored

| Where | What |
| --- | --- |
| `Connection` table | One row per account: team, `ownerMemberId` (null for a team account), `allowExternalChannels` (default `false`; team accounts only, enforced by a check constraint), account name, `provider` (the OOMOL service), `status`, who added or last reconnected it, and the OOMOL identifiers needed to execute (`connectedAccountId`, `providerConfigId`, `remoteProjectId`, plus the pending sign-in's request id). `remoteUserId` is the identity used at OOMOL: the team id for an account added as a team account, the member id of whoever added it otherwise. Changing access keeps it. |
| `connection_member_access` table | One row per teammate an account is shared with, and who granted it. A composite foreign key ties the row to an account of the same team. |
| OOMOL | The credentials and tokens themselves. |
| `ConnectorRevocation` table | When a `Connection` row is deleted or its authorization replaced, a database trigger records the remote identifiers (no credentials) so the OOMOL side can be revoked. Disconnecting from the console also asks OOMOL right away. |

Rows are tied to the team and, for accounts with an owner, to the member: deleting the member or the team deletes the accounts with their grants. Deleting a teammate deletes only the grants they had. Queries live in [connector.ts](../packages/db/src/connector.ts) and [catalog-connection.ts](../apps/web/lib/api/catalog-connection.ts); the OOMOL HTTP clients are in [packages/connector-client](../packages/connector-client/src/index.ts).

Nothing in the app reads `ConnectorRevocation` rows back to retry a failed remote revoke; the rows are the record of what still has to be revoked.

### Tool permissions

Open a connected account’s [Tools tab](../apps/web/components/tool-policy-table.tsx) to search by name, description or action ID. Whoever can use an account can view its settings. Only [its managers](#who-can-use-an-account) can edit them. The settings apply to everyone using the account and stay the same when its access changes.

The [account tools endpoint](../apps/web/app/api/orgs/[orgId]/connectors/[service]/accounts/[id]/tools/route.ts) joins the service catalog to the [saved choices](../packages/db/src/connector-tool-policy.ts). GET returns `canManage` and each tool’s empty-input default, nullable override and effective mode. Removed actions remain visible for reset. PATCH accepts one action and mode, up to 500 distinct updates, or `resetAll: true`. A null mode restores a single default. New settings must match the catalog. A management check under lock protects each save. Removing an account deletes its overrides. Renaming, reconnecting or changing scope retains them. Removing the last editor clears the editor reference.

- **No setting** follows [what a tool does](#when-a-tool-asks). It considers the actual inputs. Adding attendees or enabling notifications can turn a calendar update into a request for approval. The Tools tab shows the default for an empty input.
- **Ask** requires an interactive approval even for a read. A scheduled run can use such a tool only when it was [approved with the task](scheduled-tasks.md#actions-approved-with-the-task) or its creator [approves the call](scheduled-tasks.md#steps-a-run-asks-about) during the run.
- **Auto** runs what the person asked for without a prompt. Reads and ordinary changes run directly. In a member's own chat, [anything else](#when-a-tool-asks) first needs one answer from the decision model: did this person ask for exactly this? It does not ask whether the action reaches outsiders, moves money or can be undone, because someone who manages the account allowed that. Scheduled runs use an Auto tool without a check. The first personal action in an internal Slack thread still needs consent, unless it is a read with an account [connected from that thread](#how-the-agent-uses-connectors).
- **Off** blocks it everywhere. Both approval and execution check the current policy, using the canonical action ID first. Batch review remains mandatory and a disabled item blocks the whole batch.
- A person can ask to approve one action first. The model then sets `askFirst` on `integration_execute`, and the card opens even if the tool would run directly, also when it is set to Auto. The flag is not sent to the provider, changes no setting and never opens a tool that is Off. A card that opens only for this reason does not offer **Always approve this tool**. A scheduled run [asks its creator](scheduled-tasks.md#steps-a-run-asks-about) where it can and otherwise refuses the action. An MCP tool accepts the flag in a member's own chat. A custom API method accepts it too.
- Tool settings never grant access to an account, extend upstream permissions or enable an external channel. In verified internal chats a manager can approve [a single action and set its tool to Auto](channels.md#chat-sdk-controls-in-the-pinned-adapters) or request a separate change. Each change card lists the account, scope and previous and requested settings. Execution checks the exact approved changes, grant, audience and current management rights again.

### When a tool asks

There is no team-wide setting. [`needsActionApproval`](../apps/web/agent/integrations/connectors.ts) decides on each call from the tool's own setting, the action and its input. In a member's own chat, which includes the automatic checks of their [goal](scheduled-tasks.md#goals):

| Action | No setting | Auto |
| --- | --- | --- |
| Read | Runs | Runs |
| Ordinary record change, saving a message draft | Runs unless it has outside effects | Runs |
| Message to confirmed colleagues, work comment, destructive change | Runs if the person asked for it, it can be undone and it has no outside effects | Runs if the person asked for it |
| Payment, refund, purchase, public post, sharing, or an action [listed by ID](../apps/web/agent/lib/connector-approval.ts) | Asks | Runs if the person asked for it |
| External, unknown, hidden or bulk delivery | Asks | Runs if the person asked for it |

- **Ordinary changes.** With no setting, only an outward score of at least 0.5 adds a question. The number of rows in a spreadsheet does not make it a bulk send.
- **Always asks without a setting.** [Protected actions](../apps/web/agent/lib/connector-approval.ts) ask before inference. These include the listed actions, money transfers, invoices, tax documents, contracts, publishing services, campaigns, access changes, mentions of everyone, 10 or more recipients or list entries, and hidden audiences such as saved drafts, reply-all, groups and unnamed guests. Unknown operation types cannot execute.
- **Recipients.** [Audience checks](../apps/web/agent/lib/connector-reach.ts) match team email addresses or an exact match on the member's verified company domain. Placeholders and public mail domains give no domain match. With no setting, one outside recipient or an unidentified destination on a send requires approval without inference. An outside email address in any other structured field of a send also counts as a recipient. A colleague's address there does not count, because the field may hold the sender. A Slack account can read the metadata of one channel or user; a direct message is followed to its person. A shared channel, guest or workspace other than the one connected to the team requires approval. Without a connected Slack workspace, the destination is unknown. Channel metadata cannot identify individual guests, or an outside company that was invited and has not accepted yet. A failed lookup, opaque ID or phone number is unknown. A work comment with no recipient tells the model that visibility is unknown.
- **Whose request counts.** For a member's chat, the [decision](../apps/web/agent/lib/connector-judge.ts) uses the last six turns of their own messages and Setall's final text replies. For an owner's messages and automatic checks of a web, Slack or Teams [goal](scheduled-tasks.md#goals), it keeps the approved title, steps and finish line and adds later owner messages and visible replies. It omits other speakers, tools, attachments and progress notes. A [hook](../apps/web/agent/hooks/heard.ts) keeps these words in Eve's session state as they arrive, up to 4,000 characters for each person, because reading a long session takes longer than the decision may. In a session that began before the hook, an ordinary chat counts from the first message after the update, and a goal approved before it asks. A workflow step cannot read that state and uses the last 500 lines of the session. The [state builder](../apps/web/agent/lib/connector-decision.ts) keeps the newest text within 4,000 characters. It shortens only long prose fields to fit 1,500 characters of input. A reviewed call needs evidence and an input that fits. Permission comes from the person’s request or confirmation and covers only necessary steps. For sends it covers both the recipient and what goes out. Urgency, tool input and metadata cannot authorize anything.
- **One decision.** The state includes the service, action, type, up to 400 characters of catalog description, recipient counts and input. Eve asks `typesafe-ai/jev` all its questions together. With no setting, the call runs only if the probability of the exact request is at least 0.65, permanent loss at most 0.5 and outside effects at most 0.5. With Auto, only the first question is asked, with the same limit. An ordinary edit, the archive and the trash are not a permanent loss. Asking for a draft is not a request to send it. A step the person keeps for themselves or wants later is not a request either. Outside effects include publishing and committing money. Eve checkpoints the verdict for the turn, caller, call, action, account grant, setting and input. Live permissions still apply. The team [pays for the call](billing.md#what-is-billed) as part of the turn. The approval prompt can show one localized reason. When several scores fail, outside effects take priority over permanent loss, then over an unrequested action. An unavailable decision adds no reason. Logs contain service, action category, scores, audience class, decision source, reason code, outcome, duration and chat or goal check, without people, inputs or conversation.
- **Unavailable decision.** An error or the five-second timeout, which includes Slack, leaves ordinary changes alone. Of the other actions, only ordinary messages to confirmed internal recipients in a member's chat still run, with no setting and with Auto. Everything else shows a card, and goal checks wait for approval.
- **No decision model.** A deployment with a custom model endpoint (`WAKA_MODEL_BASE_URL`) or without the AI Gateway has no decision model. There, a tool set to Auto runs directly, without a check. The same applies when a call on an Auto tool cannot be reviewed (for example, an input with raw headers or a session without saved user messages). With no setting, the rules for an unavailable decision apply.
- **Runs nobody attends.** Scheduled tasks and event runs use no decision model. With no setting, reads and ordinary changes run and the rest needs an approval: one [given with the task](scheduled-tasks.md#actions-approved-with-the-task), or the creator's answer when a run in their private chat [asks](scheduled-tasks.md#steps-a-run-asks-about). An Auto tool runs directly.
- **Google comments and shared goals.** [Requests in Google comments](google-comments.md) and a colleague's turn in a [shared web goal](security.md#shared-web-goals) use no decision model either, and an Auto tool runs there directly. With no setting, a request in a comment asks before every change, and a colleague's turn follows the rules for runs nobody attends.
- A reply that [continues a stopped run](scheduled-tasks.md#continuing-a-stopped-run) is an ordinary message of the person who wrote it, so the rules for their own chat apply.
- Batch review, the first personal action in a Slack thread and external rooms keep their own cards. An external room asks for everything outside reads and ordinary changes, also with Auto.
- **Setall's own messages.** [Slack DMs](channels.md#slack), changes to internal Slack channels and [Teams messages](channels.md) use the [same decision](../apps/web/agent/lib/connector-judge.ts) (`checkOwnTool`) as an action with no setting. These tools resolve and verify the people first and refuse anyone outside the company, so the model gets the resolved names. Adding or removing 10 or more channel members always asks. Execution checks the saved verdict again. When the decision is unavailable, a requested message still runs and a channel change waits for approval. The same check covers [team settings, instructions and Docs](agent.md#settings-from-chat).

### How the agent uses connectors

[connectors.ts](../apps/web/agent/integrations/connectors.ts) handles the calls for connected accounts, according to the [chat and task context](agent.md#tool--context-availability-matrix):

| Call | Does |
| --- | --- |
| `integration_search` | Searches the catalog by keyword, or lists a service's actions, and reports which accounts the person can use for each hit. A keyword search also shows each action's [arguments](#arguments-and-tips-in-search-results) |
| `integration_describe` | Reads an action's schema and operation type (`read`, `write` or `destructive`) |
| `integration_execute` with `items` | Shows one approval for 2–20 outgoing actions or file changes in one GitHub repository on the same service, account and scope. Reports each outcome |
| `integration_execute` with `actionId` | Runs an action with the chosen account; requests sign-in for missing or expired accounts when the requester can authorize them |
| `integration_manage`, `list_permissions` | Searches a visible account’s tools and returns their permissions in an internal interactive chat |
| `integration_manage`, `update_permissions` | Requests a manager’s approval for changes to one explicitly named account and scope |
| `integration_manage`, `rename_account` | As the requester [asked](agent.md#settings-from-chat), or after they confirm: renames 1–20 accounts of one service, including accounts with expired sign-in |
| `integration_manage`, `share_account` | Under the same condition, by its `sharing` value: shares the requester's own account with specific teammates (`share`), removes a teammate's shared account from the requester's list (`leave_shared`), changes team ownership, removes a teammate, changes external access, or switches [requests in Google comments](google-comments.md) for the requester's own Google Drive account (`comment_requests`) |
| `integration_connect`, `disconnect` | Requests confirmation before disconnecting an account |
| `integration_connect`, `connect` or `reconnect` | Connects or reconnects an account when the person asks |

For single actions and batches, the [execution tool](../apps/web/agent/tools/integrations.ts) warns the model that Gmail can silently replace an unverified `fromEmail` with the mailbox address. The connector exposes that address through `gmail.get_profile` but cannot list verified aliases. If the requested sender is uncertain, the model should name the fallback and ask the person to choose before requesting approval. This is guidance for the model. The connector does not validate senders.

Rules enforced in code:

- Accounts are resolved from the database for the current team and member; the model passes only the account name and scope, never an identifier. An account shared by a teammate has scope `personal` and a `sharedBy` name, which approval cards show as well.
- In verified internal interactive chats, [account managers](#who-can-use-an-account) can rename team accounts. Personal account management, including permission tools, renaming and disconnecting, requires a direct chat. Asked in a room, the tool returns [the link to the person’s own chat with Setall](../apps/web/agent/lib/private-chat.ts) and to Integrations. Each entry must change the name. The card shows every current name, scope and new name. Execution rechecks access, account identity, authorization and names under lock and uses [the same rename operation as Integrations](../apps/web/lib/api/catalog-connection.ts). All changes commit together, including name swaps. A conflict or stale approval leaves every name unchanged.
- Sharing and leaving work in direct chats only. `share` adds teammates and never removes anyone. The card names the account, the new teammates and those who already have access. Execution refuses when the authorization or the access list changed. In direct chat owners can use `remove_teammate` or `share_team`. Managers can take a team account back with `make_personal`. Admins use `open_external_access` and `close_external_access` for team accounts.
- Admins can test a custom MCP server, and rename an MCP server or [custom REST API](#custom-rest-apis), turn it on or off, or change external access in chat with [`workspace_settings`](agent.md#settings-from-chat). The card warns about external access. A separate change sets or resets one allowed API method’s permission. Credentials stay in Integrations.
- Asked to connect a service by name alone, the tool ignores accounts shared by teammates and, in a direct chat, team accounts the person does not manage, and starts the person’s own sign-in. When a shared account’s sign-in has expired, the tool names the owner who can reconnect it. For a team account the person does not manage, it names whoever connected it, or the admins once that person has left, and links to the service’s page.
- When anyone asks to connect a new service from a direct chat or a verified internal [Slack room](channels.md#chats) (or runs an action with no account yet) without specifying `personal` or `team`, the sign-in link opens with that choice on its page; the agent does not ask first. In a room the page starts on team for an admin and on **Only me** for other members.
- [Batches](../apps/web/agent/integrations/connectors.ts) require a scope. In direct and internal chats, the account label is optional when exactly one visible account matches the service and scope. It must be active. If several match, the tool lists the choices for that scope. External channels and event-source calls still require a label.
- Interactive Slack actions resolve accounts for the current speaker and recheck them at execution. An omitted scope prefers a matching team account, falling back to the speaker's own or a teammate's grant. Only a choice between several personal accounts reveals their labels. Personal approval cards identify the service, action and owner and warn that everyone in the channel can see the result. After the requester approves and the pinned grant is verified, Eve remembers consent for that user and connection in this thread. Connecting a new account as **Only me** from the thread's own sign-in card covers its reads in that thread for 30 days, because the page said who sees the results. The first change still shows the card, and so does an account that was connected earlier, reconnected or shared by a teammate. Denial and stale approvals give no consent. Subsequent calls still apply the current policy and batches always ask.
- Enabled Slack Connect rooms can only use active `team` accounts with `allowExternalChannels = true` (off by default); they never fall back to personal accounts, get no `integration_connect` or `integration_manage`, and no connector actions when no external-enabled active team account exists. Unverified rooms have no connector access. In direct chats an unspecified scope is picked on the sign-in page, and reconnecting an existing account reuses its existing scope.
- The [rules above](#when-a-tool-asks) decide which actions wait for the person's [approval](security.md#actions-that-need-a-members-approval). Scheduled runs can use single actions that run without asking, those [approved with their task](scheduled-tasks.md#actions-approved-with-the-task) and those their creator [approves when asked](scheduled-tasks.md#steps-a-run-asks-about).
- When connecting by service alone, the selected scope's sole expired account (in either scope when the person left it open) is reconnected with its original ID and label. Multiple expired accounts require a choice. Active or reconnecting accounts take precedence. Setting `another` explicitly starts a new connection. On resume, the tool checks both new-account and reconnect authorization keys for the same call.
- If OOMOL reports the sign-in as expired, the account is marked expired. The next attempt requests a reconnect from an eligible user. When email is configured, the call that marks it expired also emails the account's owner (a personal or shared account) or the team's admins (a team account) a link to that service's accounts (`/connector/{service}`), where it can be reconnected.
- A [repository batch](../apps/web/agent/lib/connector-approval-copy.ts) accepts only `github.create_or_update_file` and `github.delete_file` in one repository. Each selected path runs serially as its own commit. The preview distinguishes creation, replacement (existing file SHA) and deletion. It omits file content, including Base64, but the approval pins the complete input. Non-message batches show common fields once and differences on each row.
- Before sign-in, review or execution, catalog actions check required top-level input fields, unexpected keys in closed objects, and fields that the action's schema does not allow together, also inside a request body. A batch identifies the first invalid item by position. Open and pattern-defined keys remain available. Local rejections do not emit a provider execution outcome.
- A missing permission returns the declared action scopes when available and what helps this requester: a sign-in link from the chat (`integration_connect` with `missingPermission`, which signs in again to an account that otherwise works), the person who can reconnect it, or, where no link can be shown, the service’s page. A new sign-in is worth one try, because a permission may have been left unticked. If the action fails the same way after it, the app does not request the permission. With the team’s own OAuth app, an admin then enables it in the service’s connection settings, which signs out every account on that app, and [the account’s managers](#who-can-use-an-account) reconnect. Otherwise a team admin can register such an app, or whoever runs the deployment adds the permission to theirs. The account must then be added again as a new one, because [a reconnect keeps its app](#apps-provided-by-the-deployment). That is also the first advice when the team already has its own app and the account signed in with another. An account connected with a key needs a new key that has the permission, and hears nothing about apps. A room with people from outside hears neither names nor the page’s address.
- When a catalog write fails with 403 or 404 without an explicit permission error, [the connector](../apps/web/agent/integrations/connectors.ts) keeps the public error code, status and sanitized detail. A wrong or missing target can look the same. For the default app, Setall can compare the requested change with a bounded list of [permissions the app skips by default](../apps/web/lib/connector-oauth-scopes.ts). This list does not show actual grants. Permissions are unknown for custom apps, keys or catalogs without options. If the catalog lookup fails, the original error stands. Setall can offer another account, the content for a manual change or the team's own app. Signing in again cannot add a permission the app never requests.
- For a provider rejection such as HTTP 400 or 422, the action result includes the public error code and up to 500 characters of sanitized diagnostic text when available. The model can use a named field or validation error to correct its arguments.
- A write whose outcome is unknown (timeout, network error) is reported as unknown so the model checks the effect before retrying.
- Results are marked untrusted, and results over 8,000 characters (12,000 for a search) are offloaded to the sandbox for reading.

#### Arguments and tips in search results

[connector-search.ts](../apps/web/agent/lib/connector-search.ts) adds hints to the connected-app actions that `integration_search` finds by keyword, so the model does not have to guess argument names:

- **`required`** lists the top-level arguments an action cannot run without and their types, such as `issue_id: string`. When an action accepts alternative input forms, only the arguments that all forms require are listed.
- **`other`** lists the names of all other top-level arguments. An alternative form may still require some of them.
- **`tip`** warns about a rule that the schema does not state and that models kept breaking in real use. Tips are written by hand in `ACTION_TIPS`, currently only for `posthog.run_query`. `integration_describe` returns the tip too, because scheduled tasks often start there without a search. It stays in view when a large schema is saved to a file.

When a hit carries no input schema, the arguments come from OOMOL's `GET /v1/actions?service=`. Each process reads that list once per service and keeps the names for an hour. Search waits up to 2 seconds for the lists. If one fails, its hits come back without arguments, nobody is told, and the list is read again after a minute at the earliest. A slow list still serves the next search. Missing arguments therefore do not prove that an action takes none.

Full schemas never reach the model through search; `integration_describe` returns them. If the result would exceed the 12,000 characters shown inline, `other` is dropped first, then `tip`, then `required`. In a room with outsiders, hits of services the room cannot use are removed first, so no hint mentions them.

## Custom REST APIs

Admins use **Integrations → Add custom → API** to add **Team** or **Only me** personal APIs, and regular members can add **Only me** personal APIs when the team switch `organization.allowMemberCustomTools` is on (default `true`, toggled by admins in **Members → Settings** or `workspace_settings`). The **Custom** tab lists team APIs plus the caller's own personal APIs alongside MCP servers even without a catalog. Members can inspect team APIs at `/connector/api/{id}` and manage their own personal APIs; teammates and team admins cannot see or access another member's personal APIs. If an admin turns `allowMemberCustomTools` off, existing personal APIs pause immediately in runtime, editing and permission updates while remaining visible to their owner so they can still view or delete them. Only admins manage team APIs and external access (personal APIs reject `allowExternalChannels = true` in both API validation and a DB check constraint). The page and chat save through [`editCustomApi`](../apps/web/lib/api/custom-api-config.ts).

The [organization endpoints](../apps/web/app/api/orgs/%5BorgId%5D/custom-apis/route.ts) support list/create, read/patch/delete by ID and read/patch at `/{id}/tools`. Names are unique per team for team APIs and per owner for personal APIs, so a personal API can share a name with a team API. The tools route accepts the same action updates and reset as connector tools, using the uppercase method as `actionId`. Removing a method clears its override. Deletion cascades to all overrides and deletes the sealed credential, and member removal/account deletion deletes the member's personal APIs and policies. Disabling keeps both. Blank credentials preserve an existing secret for an unchanged target and auth configuration. Changes to the base URL or authentication require a replacement.

[`integration_connect`](../apps/web/agent/integrations/api-requests.ts) with `source: "custom_api"` creates an inactive draft: admins can create team drafts (`scope: "team"`, default for admins) in verified internal interactive chats or personal drafts (`scope: "personal"`) in direct chats; regular members can create personal drafts in direct chats while `allowMemberCustomTools` is on. Its single-use link opens `/connect-api/{token}`. The [setup endpoint](../apps/web/app/api/connect-api/%5Btoken%5D/route.ts) requires the signed-in creator with current membership or a team admin for team drafts, and strictly the owner (with `allowMemberCustomTools` on) for personal drafts. GET only previews the destination. POST takes `secret` and, for Basic, `username`. A conditional [database update](../packages/db/src/custom-api.ts) checks the hash, membership, ownership/role, expiry and unused state. Expired or consumed links return 410. Saving assumes no upstream validation. Once the credentials are saved, the chat that asked for the API [goes on by itself](../apps/web/agent/channels/connect-follow-up.ts).

The [configuration schema](../apps/web/lib/api/custom-api-config.ts) accepts a public HTTPS base, allowed methods, optional documentation URL, name and auth type. The non-secret metadata is empty for bearer and Basic. Use `headerName` for header keys, `queryParam` for query keys and `hmacHeader` plus `hmacAlgorithm` (`sha256` or `sha512`) for a lowercase hex HMAC of the exact JSON body bytes or an empty string. The [transport](../apps/web/agent/lib/custom-api-request.ts) accepts a relative path, optional string query map and optional JSON body string except for GET. It refuses redirects, non-public addresses and paths outside the configured base. The timeout is 20 seconds and the response limit is 64 KiB. Errors after dispatch can have unknown outcomes and must not be replayed automatically.

Enabled APIs with credentials offer one action per allowed method ([custom-api.ts](../apps/web/agent/integrations/custom-api.ts)). GET defaults to Auto and runs. DELETE defaults to Ask. A POST, PUT or PATCH with no setting runs without a card once the [same check](#when-a-tool-asks) as for connector actions passes: the person asked for it, nobody outside the company is reached, no money moves and nothing is lost for good. The check sees the path, the query and the body, so a request that does not show what it does asks. A path that names a payment or a publication, and an address outside the company, ask without the model. A method someone set to Auto, including DELETE, needs only the person's request. Off blocks calls even after approval. Scheduled runs cannot grant approval. Slack Connect requires both team access and explicit API access. Writes there require approval even with Auto. The agent rechecks audience, membership, API version, method and current policy before dispatch.

## Asaas

With the `asaas-pix` flag ([`WAKA_FLAG_ASAAS_PIX`](deploy/env.md#integrations)), a team can create Pix charges in its own [Asaas](https://docs.asaas.com) account. Payers pay that account. Setall never holds the money and has no action that sends money out or refunds it. Tests run against a [local fake](../apps/web/lib/asaas/asaas-fixture.ts). The flow was also run by hand against the Asaas sandbox, where Asaas refused to make a Pix code for any charge, so the code and its image are tested only against the fake. The production API is untested.

**Connecting.** An admin enters an API key and its environment on `/connector/asaas`, never in chat. The [endpoint](../apps/web/app/api/orgs/%5BorgId%5D/asaas/route.ts) checks that the key can read the account, customers and payments, and refuses one that can also read transfers, bill payments, Pix transactions or mobile phone recharges, because such a key could move money out ([`checkAsaasKey`](../apps/web/lib/asaas/connection.ts)). Reads cannot prove that the key may write. The Asaas documentation [describes permissions per resource](https://docs.asaas.com/docs/gerenciamento-de-permissões-de-chaves-de-api): the key needs `CUSTOMER` and `PAYMENT` to read and write, and `ACCOUNT_INFO` to read. The sandbox console offered only one choice in December 2026, whether the key may withdraw through the API. A key made with that off passes the check, and can also read things Setall does not use, such as the balance and Pix keys. We have not checked what the production console offers. The key is sealed in a reserved, disabled `custom_api` row with the slug `waka:asaas`. Every list, tool and endpoint of [custom REST APIs](#custom-rest-apis) skips that row. Disconnecting deletes it and leaves the charges in Asaas. It also works while the flag is off.

**Actions.** [asaas.ts](../apps/web/agent/integrations/asaas.ts) offers `find_payer`, `create_payer`, `create_charge`, `get_charge`, `get_pix_code`, `list_charges` and `cancel_charge`, for charges of the type `PIX` only. Any member of the team can use them, including reading payers' names and charges, and approves their own changes. They work in web chat, WhatsApp, Telegram, iMessage and internal Slack chats. This version does not offer them in email, Microsoft Teams or Slack channels with people from outside, and Slack guests and external people cannot use them. Scheduled runs can only read.

**Approval.** Creating a payer, creating a charge and cancelling one always need a card. No setting, check or automation replaces it, and `integration_manage` has no permissions for Asaas. The card for a charge shows the receiving account, the payer, the amount, the due date and the purpose, and warns about unpaid charges for the same payer and amount. The approval is bound to a digest of all of it and of the connection, so a changed name, key, limit or amount needs a new card.

**No second charge.** Asaas has no idempotency key. The external reference is a hash of the team, payer, amount, due date and order number. Before a charge is created, Setall looks for one with this reference. A [15-minute record](../apps/web/lib/asaas/attempts.ts) of the attempt covers two approvals at the same time, and the time before a new charge can be found by a search. When Asaas does not answer, the charge is looked up once. If it is not found, the result is `outcome_unknown` and the same charge is refused until the record expires or the charge appears. After that, the lookup by reference is the only protection. A cancelled charge does not count: Asaas marks it `deleted`, keeps its status and leaves it out of searches, so the same request makes a new charge.

**No Pix key.** Asaas can create a charge and then refuse to make its code because the account has no Pix key for receiving charges. The result is then `no_pix_key` with the charge, and a repeat returns the same charge. Setall does not check for a key before it creates a charge: in the sandbox Asaas refused although its list showed active keys, and its documentation says that a code can be made without one.

**Paid.** `paid` is true only for the status `RECEIVED`. `CONFIRMED` can still be held for a risk check, which the sandbox also does to some simulated payments, and `RECEIVED_IN_CASH` was marked by a person.

**Amounts and personal data.** Amounts are decimal strings, handled as whole cents. One charge may be at most R$ 5,000.00. An admin can raise or lower this on the same page, and an empty field goes back to the default. The page and every refusal state the limit in force. Cards and results show only the last digits of a CPF or CNPJ. Exported [traces](observability.md#agent-traces) leave out CPF and CNPJ numbers and Pix codes. A number that someone types in a chat stays in that conversation.

## Bank accounts (Plaid)

Members can connect a US bank through [Plaid](https://plaid.com/docs/) and ask about its balances and transactions. The app catalog has no Plaid, so Setall calls Plaid itself. It is one more service of the catalog: accounts, sharing, tool permissions, sign-in links, reconnecting, disconnecting and deletion are those of [Connectors](#connectors).

The feature is absent unless `PLAID_CLIENT_ID`, `PLAID_SECRET` and `PLAID_ENV` are set ([env.md](deploy/env.md#integrations)), the [connectors are set up](#setup) and the [flag](observability.md#feature-flags) `bank-accounts` is on for the team. With the flag off nothing can be connected or read, and accounts that exist can still be disconnected. Turn the flag off rather than removing the variables while accounts exist: without the keys Setall cannot remove them at Plaid.

- **Reads only.** Plaid is asked for Transactions, which also allows balances. Account and routing numbers, identity and transfers are never requested, and no action can move money. The [three actions](../apps/web/lib/plaid/actions.ts) are `plaid.list_accounts`, `plaid.get_balances` and `plaid.list_transactions`. Their results name each field they return, and an account number is only the last digits Plaid gives.
- **Who can use it.** An account is private unless the member picks the team. In a room that allows only team accounts, the agent asks who the account is for instead of assuming the team. Bank data cannot become [live data in a Doc or Site](security.md#pages-with-live-data).
- **Connecting.** Setall opens [Hosted Link](https://plaid.com/docs/link/hosted-link/), a page at Plaid. It has no Chinese, so it opens in English. Both connect screens first say what is read, and that bank data goes to the model provider when somebody asks. The native app says so in the service description. The link in chat never skips that page. The [connector](../apps/web/lib/plaid/connector.ts) reads the result from Plaid when the browser returns or the page polls, so no webhook is needed. Bank logins are typed at Plaid or the bank and never reach Setall.
- **Signing in again.** When Plaid reports `ITEM_LOGIN_REQUIRED`, the account is marked expired and the [usual link](#connecting-an-account) opens Plaid's update mode, which keeps the same connection at Plaid. If Plaid no longer has it, or somebody else reconnects a team account, the bank is connected as new and the old one is removed.
- **Transactions.** `/transactions/get` reads a date range page by page (up to 500 per page, up to 730 days back). Setall stores no transactions and no cursor. `amount` is never negative and `direction` says `in` or `out`. A pending transaction gets a new ID when it posts and then names the old one. Right after connecting, Plaid is still loading them and the agent is told to wait. It loads the last 30 days first, and `/transactions/get` then answers without saying that older ones are missing. A range that starts more than 28 days ago therefore asks `/transactions/sync` for its status before the first page, and gets the same answer to wait until the whole history is loaded.
- **Balances.** `/accounts/balance/get` asks the bank. Plaid allows a few calls an hour for each bank. A rate limit is reported to the agent and never retried.
- **The access token** is encrypted with the [channel secret](../packages/db/src/channel-secret.ts) and stored in `chat_state_cache` under the Plaid Item ID ([tokens.ts](../apps/web/lib/plaid/tokens.ts)). It never reaches the browser, the model or the logs. The `Connection` row holds only the Item ID.
- **Removal.** Disconnecting calls `/item/remove`, which ends Plaid's monthly fee for that bank. When an account, a member or a team is deleted, the `ConnectorRevocation` row makes the reminder schedule remove the Item, and try again every hour until Plaid confirms. The token is deleted after that.

Connecting the same bank twice makes two connections at Plaid, each with its own fee.

## AIsa Ads

When the deployment sets `AISA_API_KEY`, members can manage the team's ad accounts on Meta (Facebook and Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit and Microsoft Advertising through AIsa Ads, from chat ([ads.ts](../apps/web/agent/integrations/ads.ts)). `AISA_API_URL` changes the API origin (default `https://api.aisa.one`; HTTPS, or plain HTTP on a loopback host for tests).

### Team isolation

One deployment key serves every team, so each team gets its own AIsa social profile named `waka-org-<organization id>` ([aisa-api.ts](../apps/web/agent/lib/aisa-api.ts)). The same profile holds the team's [AIsa Social](#aisa-social) accounts:

- The profile is found by name. Only connecting an account creates it, so reads and searches by a team that never connected an ad or social media account leave nothing at AIsa. If two exist (two instances created one at the same moment), every instance uses the oldest. AIsa's default profile is never used.
- Setall stores no table or column for it. The profile ID is cached in memory for 10 minutes.
- Every connection the agent uses is read back from AIsa and must belong to the team's profile. Another team's connection is refused before anything is sent. The list shows only the team's connections, without disconnected ones.
- The model passes only a connection ID (`adc_...`), never a profile ID or the platform's account owner. Inputs that the operation does not declare are refused, and so are `.` and `..` as path parameters; the final URL must keep the declared path.

### Tools

| Tool | Does |
| --- | --- |
| `integration_search` | Lists the team's connected ad accounts and searches the AIsa Ads operations by keyword and shows whether each reads, writes or can spend |
| `integration_describe` | Reads one operation's inputs and rules |
| `integration_execute` | Runs `ads:<operationId>` on one of the team's connections, named by `targetId` |
| `integration_connect` | Team admins only, in a direct chat or an internal Slack room: shows a connect button for an ad platform and waits for the sign-in, or disconnects a connection after approval |

The operations come from the public AIsa Ads OpenAPI document (`/info/openapi/aisa-ads.json`), fetched without the key and cached in memory for an hour; a stale copy is used while a refresh fails ([ads-catalog.ts](../apps/web/agent/lib/ads-catalog.ts)). Only operations that take a `connectionId` are offered. Account-wide operations are left out, and connecting and disconnecting go through `integration_connect`.

### Approvals and spend

Each operation declares the scope it needs (`x-aisa-capabilities.required_scope`). That scope, not the model, decides what happens:

| Scope | In a member's chat | In a scheduled run |
| --- | --- | --- |
| `ads:read` | Runs | Runs |
| `ads:write` | Waits for the requester's approval, except for new material no ad uses yet | Refused |
| `ads:spend`, or a status change that turns delivery on | Waits for approval, then sends `X-Aisa-Confirm: spend` | Refused |

- A new creative, image, video, label or negative-keyword list (`createsUnused`) goes through the [same check](#when-a-tool-asks) as Setall's own messages and runs without a card when the member asked for it. Changes to what exists name it only by ID, so the check cannot verify the target and the card stays.
- Campaigns, ad sets and ads are created paused unless the member asked to start delivery (`startDelivery`). A status that turns delivery on without it is refused before any approval opens.
- A spend operation with `validateOnly: true` only checks the request. It runs without approval or the confirmation header.
- The approval shows the platform and connection, the operation, budgets and bids with the ad account's currency, the schedule with the ad account's time zone, the status and whether delivery starts. Every other input is listed in full under its API name, including nested settings, list items and values the change clears; for an uploaded image or video the card names the amount of file data instead ([approval-card-fields.ts](../apps/web/agent/lib/approval-card-fields.ts)). The card is written in the person's language (English, Chinese, Portuguese or German). Nothing is shortened: if it does not fit the chat's message limit, it is refused with a pointer to web chat.
- Approving pins the exact request (operation, path, query, body, effect and connection) to the call ([connector-approval-target.ts](../apps/web/lib/connector-approval-target.ts)). Only the requester's own answer on the card marks the pin as approved, so a policy recheck on resume cannot run it. A different request after approval is refused and nothing is sent. A withdrawn or declined approval clears its pin ([ads-approval.ts](../apps/web/agent/hooks/ads-approval.ts)).
- Only the member who asked can approve, and changes always need a member's own chat. Ad tools are not offered in Slack Connect channels, for members or guests: unlike connected accounts and custom MCP servers, ad accounts have no External switch ([channels.md](channels.md#slack-connect-permissions)).
- Two kinds of change are for team admins only: who can use or manage an ad account or Page (people, email invitations and Google manager links), and the ad account itself (creating one, its settings and spend cap, its billing, and its default conversion goals). Campaign, ad set, ad, creative and audience changes stay with every member, each with their own approval. The role and the audience are checked when the card opens and again when the change runs.
- AIsa's `409 confirmation_required` answer is returned to the model as "nothing was sent". Setall never adds the confirmation header on its own.
- `outcome_unknown`, a server error or a timeout on a change is reported as unknown and never retried. Setall sends no idempotency key, so the model checks the current state with a read first.
- Money amounts are whole units of the ad account's currency (50 means 50.00), and dates without an offset are in the ad account's time zone. The tool descriptions tell the model this; AIsa validates the values.

### Connecting and disconnecting

[Any full member of the company](#who-may-connect-and-who-may-manage) connects ad accounts, and only team admins disconnect them. Connecting starts AIsa's hosted sign-in under the team's profile and shows the same [private card](#connecting-an-account) as other services, in an internal Slack room as a button without a link. Its `/connect/<token>` link opens AIsa's page only for the person who asked, in their signed-in browser, or from the private link for a [Slack-only member](auth-and-teams.md) without a web login. Whether they may connect is checked again there.

AIsa does not send the browser back to Setall, so [aisa-sign-in.ts](../apps/web/agent/lib/aisa-sign-in.ts) keeps each open sign-in in `chat_state_cache` and asks AIsa how it went: every 3 seconds while the request that opened the link lasts (up to 50 seconds), then with each tick of the [reminder schedule](scheduled-tasks.md#how-runs-are-triggered). The person can close the browser as soon as they approved access. A finished connection must belong to the team's profile; then the waiting turn resumes and names it. A sign-in that failed, or that AIsa did not settle within 5 minutes after its page expired, ends the wait with a reason. Disconnecting asks the admin to approve first. Campaigns keep running on the ad platform after a disconnect.

#### Who may connect and who may manage

One function, `teamAccountAccess` in [team-account-access.ts](../apps/web/agent/lib/team-account-access.ts), decides both for AIsa Ads and AIsa Social. The chat tools, the sign-in link, the Integrations page, a finished sign-in and the Disconnect button in Slack and web chat all call it. It reads the database and Slack on every call.

- **Connect:** a current member of the team. When the team has Slack connected, Slack must also confirm that they are a full member of the workspace, by the Slack account they write from or else by their email address. A Slack guest, a deactivated account or someone from another workspace is refused, even with a Setall membership and from web chat. If Slack does not answer, the person is refused with `membership_unverified`. Someone Slack does not know counts by their Setall membership. Team admins pass by their role. The job role people pick for themselves is not read.
- **Manage:** team admins, by their role at that moment. This covers disconnecting, billing, access, ad account settings, reconnecting a social account and the Page an account posts as.

#### Following a sign-in and telling the admins

A new account works for the team as soon as AIsa's sign-in ends. So each open sign-in, from chat or from the Integrations page, also keeps who started it, from which Slack account, and which accounts the team already had. When it ends:

- The permission is checked again. If the person has left the team or become a guest, a new account is disconnected at once and the sign-in fails with `not_full_member`. An account the team already had stays. If Slack does not answer, the check is repeated until 5 minutes after the sign-in page expired; then the account stays and the admins are told.
- [team-account-connect.ts](../apps/web/agent/lib/team-account-connect.ts) queues one notice in `chat_state_cache`, in the same transaction that settles the sign-in. The next tick of the [reminder schedule](scheduled-tasks.md#how-runs-are-triggered) sends it ([team-account-notices.ts](../apps/web/agent/lib/team-account-notices.ts)) to every team admin except the person who connected the account: a card in web chat, and a Slack DM or else an email to a verified address. A notice that reached nobody is tried again for up to 24 hours. Signing in again to an account the team already had says so.
- The Disconnect button in Slack (`waka_account_disconnect`) and in web chat disconnects with one click and no second question, through the same function as the Integrations page. The server reads who clicked and their role again, and that the account is on the team's profile.

The source is available only when `AISA_API_KEY` is set, for a member's turn or a team scheduled run in a chat with team access; Slack rooms limited to personal accounts do not get it. Scheduled runs cannot connect or disconnect. Results are marked untrusted, and large ones are offloaded to the sandbox (`drafts/ads/`). AIsa's error text is cut to one line and stripped of the key.

## AIsa Social

When the deployment sets `AISA_API_KEY`, members can work with the team's social media accounts on X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest and Google Business Profile through AIsa Social, from chat ([social.ts](../apps/web/agent/integrations/social.ts)): list accounts, read posts, comments, messages and analytics, and draft, schedule or publish posts. It uses the same key, API origin and [team profile](#team-isolation) as AIsa Ads.

### Team isolation

- Every account (`acc_...`) and post (`pst_...`) a call names, anywhere in its path, query or body, is read back from AIsa and must belong to the team's profile ([social-client.ts](../apps/web/agent/lib/social-client.ts)). Another team's account or post is refused before anything is sent. The account list shows only the team's accounts, without disconnected ones.
- The model never passes a profile ID. Setall adds the team's profile to every operation that takes one, because many AIsa Social reads otherwise fall back to the AIsa account's default profile. Another profile ID anywhere in the request is refused.
- A call must name the team's profile, account or post. A platform's own post ID (for example a comment reply on X) also needs the team account it belongs to, and a `platforms` entry must match its account's platform.
- Uploaded media IDs (`med_...`) cannot be checked against a team, so media is passed as a public HTTPS URL of the file.
- As with AIsa Ads, undeclared inputs and `.` or `..` as path parameters are refused.

### Tools

| Tool | Does |
| --- | --- |
| `integration_search` | Lists the team's connected social media accounts and searches the AIsa Social operations by keyword and shows whether each reads or makes a change, and its price |
| `integration_describe` | Reads one operation's inputs, price and rules |
| `integration_execute` | Runs `social:<operationId>` for the team's accounts |
| `integration_connect` | In a direct chat or an internal Slack room: shows a full member of the company a connect button for a social media account and waits for the sign-in. Team admins also sign in again to an account, or disconnect one after approval |

The operations come from the public AIsa Social OpenAPI document (`/info/openapi/aisa-social.json`), fetched without the key and cached in memory for an hour; a stale copy is used while a refresh fails ([social-catalog.ts](../apps/web/agent/lib/social-catalog.ts)). Only operations that take the team's profile, an account or a post are offered. Operations on the whole AIsa account (profiles, account groups, contacts, queues, webhooks, media uploads, public lookups) and services that are not social accounts are left out, and listing accounts goes through `integration_search`, connecting and disconnecting through `integration_connect`. Assigning a Google Business Profile location to another profile is left out too, because it adds an account without a sign-in.

### Approvals and prices

Each operation declares the scope it needs (`x-aisa-capabilities.required_scope`). That scope, not the model, decides what happens:

| Scope | In a member's chat | In a scheduled run |
| --- | --- | --- |
| `social:read` | Runs | Runs |
| `social:draft`, `social:publish` | Waits for the requester's approval | Refused |

- Drafts, scheduled posts, edits, deletes, comment replies, likes, follows and every other change wait for the card. The exception is a free draft the person asked for, or a change to a stored draft that stays one: it runs once the [same check](#when-a-tool-asks) as for Setall's own messages passes. A post is published now only when the request says so (`publishNow`), otherwise it is scheduled or kept as a draft. A time without an offset needs an IANA time zone, and an unknown zone is refused before any approval opens.
- The card names the action, the team's accounts with their platform, the full text (and any per-platform text, first comment or poll options), a link to every media file, when it publishes in words with the time zone, and the price. Every other input is listed in full under its API name, including nested settings, list items and lists or values the change clears ([approval-card-fields.ts](../apps/web/agent/lib/approval-card-fields.ts)). Publishing, updating or retrying a stored post shows its stored text, media, first comment and platform options too. When an update replaces the post's platform entries, it must name every option the stored post has for that account, so none is dropped or kept unseen, and the card lists the stored accounts it leaves out as removed from the post. It is written in the person's language (English, Chinese, Portuguese or German), and the buttons follow the card's heading, not the language of the post. Nothing is cut: a card that does not fit the chat's message limit is refused with a pointer to web chat.
- Prices come from the operation's `x-aisa-pricing`. Publishing is charged per platform once a target publishes: the card shows the most it can cost (an X post with a link in its text costs more), and deleting a live X post shows the removal price. Drafts and most changes are free. Setall sends the approved price as `X-AISA-Max-Price-USD`, so AIsa cannot charge more for that request. If AIsa expects to charge more, nothing is sent; the model tells the member the price and asks again with a new card only if they agree. With [billing](billing.md#what-is-billed) on, the team pays from its credits, so the card shows the price in credits. Without billing the card shows US$, and AIsa bills the deployment.
- Approving pins the exact request and the accounts and posts it names as read back from AIsa ([connector-approval-target.ts](../apps/web/lib/connector-approval-target.ts)). Only the requester's own answer on the card marks the pin as approved. A different request, or a post (including its first comment, options and media) or account that changed in between, is refused after approval and nothing is sent. A withdrawn or declined approval clears its pin ([social-approval.ts](../apps/web/agent/hooks/social-approval.ts)).
- Only the member who asked can approve, and changes always need a member's own chat. Social actions are not offered in Slack Connect channels, for members or guests, because social accounts have no External switch ([channels.md](channels.md#slack-connect-permissions)).
- `outcome_unknown`, a server error or a timeout on a change is reported as unknown and never retried. Setall sends no idempotency key, so the model checks the post or account with a read first. Publishing answers before every platform has finished; the model reads the post to report each platform's outcome.

### Connecting and disconnecting

[Any full member of the company](#who-may-connect-and-who-may-manage) connects social media accounts, and only team admins disconnect or reconnect them. Connecting works [as for ad accounts](#connecting-and-disconnecting): the same private card, the same notice to the other admins, the same check that AIsa's result belongs to the team's profile, and the same resumed turn. The card tells the person to check which account the browser is signed in to, since that account is connected and the whole team can post with it. For X, the card and the connect dialog on the Integrations page also say that X asks for access to direct messages, likes, bookmarks, follows and hiding replies. An account that needs reconnecting keeps its ID and history (`reconnectAccountId`, which must be the team's). Only admins may do that, because it can change the login and the Page behind an account others use. Reddit and Snapchat are not offered yet, and Bluesky and Telegram need credentials instead of a sign-in. Disconnecting asks the admin to approve first. Posts already published stay on the platform.

Changing which Facebook Page, LinkedIn profile or organization, or Google Business Profile location a connected account acts as affects every later post by the team, and so does setting its default Pinterest board, subreddit or YouTube playlist. Only a team admin can do either (`PUT` on the account's `facebook-page`, `linkedin-organization`, `gmb-locations`, `pinterest-boards`, `reddit-subreddits` or `youtube-playlists`), after approving the card. Creating a board or a playlist stays with every member. The role and the audience are checked when the card opens and again before the change runs. Any member can list the choices, which is a read.

The source is available only when `AISA_API_KEY` is set, for a member's turn or a team scheduled run in a chat with team access; Slack Connect channels and Slack rooms limited to personal accounts do not get it. Scheduled runs cannot connect or disconnect. Results are marked untrusted, and large ones are offloaded to the sandbox (`drafts/social/`). AIsa's error text is cut to one line and stripped of the key.

## Custom MCP servers

[Services declared by plugins](skills.md#plugin-service-ownership) belong to their installation. They are separate from the standalone team and personal servers described here. If a team service name is already in use by a plugin, the create and rename forms identify the plugin for an admin with plugin preview enabled. Personal names remain separate.

Team admins can add shared **Team** [MCP](https://modelcontextprotocol.io) servers whose tools are available to every member's turns in that team. When `organization.allowMemberCustomTools` is on (default `true` for new teams, while existing teams are backfilled to `false` by `20261230122207_personal_custom_tools` until enabled after old-deployment sessions finish; toggled by admins in **Members → Settings** or `workspace_settings`), any member can also add private **Only me** personal MCP servers that only they can see and use, strictly in verified 1:1 direct chats and personal scheduled tasks delivering to their own 1:1 direct chat (excluded from channels, external channels, Goals, event triggers and live data in Docs/Sites).

### Adding and managing

Choose **Add custom → MCP server** in Integrations. Saved servers appear under **Custom**.

| Action | Who |
| --- | --- |
| See team servers and their tools; run **Test connection** on a saved team server | Any member (members see only a team server's origin, not the full URL, and probe errors without server details) |
| Add, edit, enable or disable, delete, authorize team servers; test unsaved team values; toggle `allowExternalChannels` | Admins |
| Add, view, edit, enable or disable, authorize, test, configure tool policies and delete own personal (**Only me**) servers | The owner (while `allowMemberCustomTools` is on; when turned off by an admin, existing personal servers pause immediately in runtime/editing/testing while remaining visible and deletable by their owner). Teammates and admins cannot see or access another member's personal servers. |

A server has a name (1 to 40 characters, unique per team for team servers and per owner for personal servers, so a personal server may share a name with a team server), a URL, and an auth type. Constraints, from [mcp.ts](../packages/connector-client/src/mcp.ts) and [mcp-servers.ts](../apps/web/lib/api/mcp-servers.ts):

- **Transport:** Streamable HTTP only. The URL must be `https://`, at most 2048 characters, with no embedded username or password.
- **Auth:** one of
  - none;
  - a Bearer token (sent as `Authorization: Bearer ...`);
  - custom headers, up to 10, for API keys such as `X-API-Key` (names must be valid HTTP tokens, values at most 4096 characters, reserved transport headers are refused);
  - OAuth.
- **Credentials are write-only.** After saving, the browser gets the auth type and header names, never the values. Editing auth replaces the old credentials entirely. Changing a static-auth server's host requires entering the credentials again; changing an OAuth server's URL discards its grant and it must be authorized again.
- **Test connection** performs the MCP handshake, lists the tools (up to 500) and shows the server's declared name and version. Responses are capped at 4 MiB and each test times out at 15 seconds. The detail page tests when it opens.
- **Icons:** a custom server has only a URL, so the page tries the icon the server declares, then the favicon of its host and registrable domain, then a generic icon ([mcp-icon.ts](../apps/web/lib/mcp-icon.ts)).

### OAuth

For a server that uses OAuth, an admin presses **Authorize** on its detail page. Setall registers itself with the server's authorization server, or presents its client metadata document at `/oauth/mcp-client` on HTTPS deployments, and uses PKCE. The authorization server returns to `/api/mcp-oauth/callback`, which exchanges the code, stores the grant and sends the popup to `/connector/callback`. Only [plugin service setup](skills.md#plugin-service-sign-in) accepts an app registered by hand. The admin enters its Client ID and Client Secret on the plugin page. The secret stays in the encrypted grant record and is never returned to the page or put in the authorization URL.

Each flow has its own encrypted, ten-minute `HttpOnly` cookie binding the verifier and state to the admin and server. Other tabs can authorize different servers. Starting again for the same server supersedes its previous pending state. Starts and edits lock the server before reading its URL and authentication. The callback checks the pending state and URL in the existing encrypted OAuth record under lock before exchanging a code.

When a server's grant is lost, because a refresh is refused or an access token without a refresh token runs out, the team's admins get one email for a team server — or the owner alone gets one email for a personal server — with the link of the server's page, if email is configured. Until authorized again, [the turn's context](agent.md) lists the server as waiting for a sign-in, with that link (for personal servers, only in the owner's eligible direct turns).

Setup, connection summaries and turns count only enabled servers. OAuth also requires a usable or refreshable grant. Saving a server or starting authorization alone does not connect it. Access tokens are refreshed when a turn needs them, under a row lock so concurrent refreshes do not spend a rotated refresh token twice ([mcp-oauth.ts](../apps/web/lib/api/mcp-oauth.ts), [mcp-server.ts](../packages/db/src/mcp-server.ts)).

### Storage and encryption

The `McpServer` table holds one row per server: name, URL, `ownerMemberId` (`null` for team servers; `FK -> member(id) ON DELETE CASCADE` for personal servers), `enabled`, `allowExternalChannels` (default `false`; team servers only, enforced by a check constraint), the creator, and at most one credential column. `headersCiphertext` holds the static headers as one JSON object; `oauthCiphertext` holds the OAuth client, endpoints and tokens, and the ID of the member who signed in last. New headers, or a sign-in by another member, delete the server's [live data sources](architecture.md#live-data-in-docs). A check constraint refuses a row with both. Removing a member or deleting an account deletes their personal MCP servers and tool policies, and merging a member renames any colliding personal server/API names.

Both columns are AES-256-GCM ciphertext. The key comes from `CHANNEL_SECRET_KEY`; if it is unset, the deployment falls back to `BETTER_AUTH_SECRET` and then to a key derived from the database secret ([channel-secret.ts](../packages/db/src/channel-secret.ts)). Changing the key makes existing credentials unreadable, so those servers must be re-entered. See [deploy/env.md](deploy/env.md).

### Network safety

Every connection, not only the one at save time, resolves DNS and refuses private, loopback, link-local and reserved addresses. This also blocks DNS rebinding. Redirects are refused and responses are size-limited. Credentials are redacted from anything the server echoes back, including errors and tool results. An unterminated final event of a stream is discarded. A rate limit gives the model a safe explanation in place of the upstream error body, and nothing is tried again.

`WAKA_MCP_ALLOW_PRIVATE=1` lifts the HTTPS and private-address rules. It is for local development and end-to-end tests only; do not set it on a deployment that accepts servers from users.

### How tools reach a turn

For each turn, [mcp.ts](../apps/web/agent/integrations/mcp.ts) lists the team's [ready servers](#oauth) — plus the caller's own ready personal servers only when [`personalCustomToolsMember`](../apps/web/agent/lib/chat-audience.ts) admits the turn (verified 1:1 direct chat or personal direct-chat scheduled task, not a Goal or event trigger, while `allowMemberCustomTools` is on) — and only team servers with `allowExternalChannels = true` in enabled Slack Connect channels and [external Teams rooms](channels.md#external-teams-text-preview). `integration_search` connects to a server when it is asked for by name, when `source` is `mcp`, or to match a query, and lists its tools. `integration_execute` calls one as `mcp:<serverId>:<toolName>`. Each connection reads the server, the membership, the admin switch (for personal servers) and the chat again, and a server that was moved, turned off or paused since the turn began is refused. See [agent.md](agent.md).

- Only the turn's own team's servers are used, and the member must still belong to the team.
- The server's annotations give the [default](../apps/web/lib/mcp-tool-policy.ts), Ask for a tool with `destructiveHint: true` and Auto for any other, and a team's setting replaces it. The hints are the author's claims.
  - **Off** hides the tool from search and refuses it, also after an approval.
  - **Ask** needs a card, even for a read.
  - **Auto** by default runs a tool with `readOnlyHint: true`. In a member's own chat and goal checks, it sends other tools through the protections and questions for [connector actions with no setting](#when-a-tool-asks), plus a read-only check so clearly read-only internal calls can run without a card; no answer means a card. Elsewhere those tools need an approval, so they cannot run on a schedule. An explicit Auto also covers a destructive tool. In a member's own chat it runs when the person asked for it, or—for non-destructive tools—when the call is judged strictly read-only with no permanent loss or outside effects; elsewhere, scheduled tasks included, the tool runs without a card.
  - In external channels every tool that is not a read needs a card, whatever the setting.
  - An explicit `askFirst` always asks.
  - The card shows the server, the tool and its arguments. A long value is cut, and the card says so. In Slack a request that does not fit is refused.
  - [Live data in Docs](architecture.md#live-data-in-docs) can no longer read a tool set to Ask or Off.
- The check sees the team's server name, the bare tool name, input, annotations and up to 400 characters of the redacted tool description as untrusted author claims. For non-destructive tools without `readOnlyHint: true`, it also asks whether the call is strictly read-only (at least 0.8), which still requires passing the permanent-loss and outside-effects checks. Logs omit server and tool names.
- Results are marked untrusted, and results over 20 KB are offloaded to the sandbox (`drafts/mcp/`).
- A disabled server is skipped but keeps its configuration. A server that fails mid-turn returns a failed tool call to the model; no connection status is stored.
