---
id: connect-your-tools
title: Connect your tools
summary: Connect accounts at outside services on the Integrations page so Waka can read and act in them when you ask in chat.
category: integrations
visibility: public
status: shipped
coversTools: [connector_search_actions, connector_list_actions, connector_get_action, connector_connect, connector_disconnect]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Once an account is connected, Waka can work inside outside services such as shops, ad networks and business apps. When you ask for something, it finds the right action in the service, checks what the action needs, and runs it with an account you can use.

## Availability and prerequisites

Open Integrations in the web console. If you see "The integration catalog isn't set up on this deployment", catalog services are unavailable. Custom MCP servers and [custom REST APIs](custom-integrations.md) still work without it.

Any member can connect a private account and later share it with specific teammates or the whole team. Only admins can connect a team account directly. See [Private, shared and team accounts](connected-accounts.md).

## How to use it

You can also start from Integrations on the public website. Choosing a service opens a draft request in web chat after sign-in. Edit or discard it. Waka can use your account only after you authorize access.

1. Open Integrations in the web console. Search for the service, or narrow the list by category (such as E-commerce, Marketing or Finance) and sort by Popular or by name. Services you already use appear under Connected.
2. Open the service and choose Add account. Pick who can use it (only you, or the whole team if you are an admin) and give the account a name.
3. Connect it in one of the ways the service offers:
   - One-click authorization: approve access in the window that opens at the service. If your browser blocks it, use the link the page shows.
   - API key: paste a key from the service.
   - Enter credentials: fill in the fields the service asks for.
4. Ask Waka in web chat, for example “Check yesterday’s orders in our shop.” After you add an account for an app such as Gmail or Notion, the page suggests events Waka can [watch for](event-triggers.md). Choose one to edit and send in web chat. In chat, Waka may offer this once.

In web chat, Slack, Telegram or WhatsApp, ask to connect a service. Verified internal Slack rooms default to team accounts. Enabled Slack Connect rooms use only team accounts marked **External** (off by default, unavailable with **Team accounts in Slack channels** off) and cannot connect or disconnect accounts. Other external, guest or unverified rooms have no access. To add a team account, other members are asked to contact an admin and get no link. If the only account of the chosen type has expired, Waka reconnects it unless you ask to add another. Your private sign-in link works for one hour and arrives by DM in Slack rooms with reply review. Open it, check the prefilled name and approve access at the service. The page also offers accounts that already work. In direct chats, admins who did not say private or team pick who can use the account there. Reconnecting an account while signed in as yourself skips that page. The card updates on completion or cancellation. Connected accounts work immediately and Waka resumes your request.

You can also disconnect an integration from chat (for example "disconnect my Linear account"). Waka asks you to confirm first, showing the service, account name and whether it is personal or team. Only the person who asked can confirm. You can disconnect accounts you manage; team admins can disconnect any team account. Disconnecting revokes Waka's access at the service. Chat apps (WhatsApp, Telegram, iMessage and Slack) are disconnected on the Chat apps page.

Some services need an app registered with the service for one-click authorization. If the deployment provides one, the service's settings say "Using the OAuth application provided by this deployment" and anyone can connect. Otherwise, or to use the team's own app, an admin enters its client ID and secret in the service's settings, using the callback address shown there, and picks the permissions to request. Members then authorize their own accounts. Until then members see "Please contact a team administrator". Copy the full secret. One masked with asterisks or dots is refused. Later an admin can choose Replace application or Remove application. Without the team's app, the service uses the deployment's or the platform's app if any, or needs this setup again. Either way, accounts connected through the old app, private ones included, show "Sign-in expired" until reconnected.

Fill in any other app settings the service requests. For QuickBooks Online, keep Environment set to `production` with Production keys or enter `sandbox` with Development keys. Enter lists one item per line. When replacing an app, enter its secrets again.

In [Teams](channel-teams.md), use private chat for sign-in and personal accounts. Verified internal channels and groups can use existing team accounts. External rooms and scheduled room posts cannot use accounts.

## Limits and boundaries

- Catalog services that need an API key or entered credentials are connected on the Integrations page; a chat link cannot add them.
- If Waka cannot identify the service, check its name in Integrations. Ask for a fresh link if yours expired or was used. Scheduled tasks never send sign-in links.
- Only actions offered by the service are available. Outgoing and destructive actions ask by default. Check each [account’s tool permissions](connected-accounts.md).
- If a change times out, Waka cannot tell whether it happened. It checks the result before trying again.
- For catalog services, API keys and credentials go to the integration provider that runs the sign-in and actions. Waka does not keep them.

## Common misconceptions

- "To connect from the chat, I send Waka my password or key." The chat only gives you a link: you sign in at the service itself, and keys are entered on the Integrations page, never in chat.
- "Every service in the catalog is ready to use." A service works only after someone connects an account for it.
- "Connected services and custom MCP servers are the same thing." Custom MCP servers are added separately by admins, under Add Custom.
