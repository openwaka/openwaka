---
id: connect-your-tools
title: Connect your tools
summary: Connect accounts at outside services on the Integrations page so Waka can read and act in them when you ask in chat.
category: integrations
visibility: public
status: shipped
coversTools: [integration_search, integration_describe, integration_connect, connector_search_actions, connector_list_actions, connector_get_action, connector_connect, connector_disconnect]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Once an account is connected, Waka can work inside outside services such as shops, ad networks and business apps. When you ask for something, it finds the right action, checks its inputs, and runs it with an account you can use. In chat, Waka can offer a team admin sign-in for social and ad accounts; existing app accounts still work.

## Availability and prerequisites

Open Integrations in the web console. If you see "The integration catalog isn't set up on this deployment", catalog services are unavailable. Custom MCP servers and [custom REST APIs](custom-integrations.md) still work without it.

Any member can connect a private account or one for the whole team, and can share a private account later. You manage the accounts you connect. Admins manage every team account. See [Private, shared and team accounts](connected-accounts.md).

## How to use it

Choosing a service on the website opens an editable chat draft after sign-in. Access requires authorization.

1. In Integrations, search for the service or pick a category, such as E-commerce or Finance. Sort by popularity or name. Services you already use appear under Connected.
2. Open the service and choose Add account. Pick who can use it (only you, or the whole team) and give the account a name.
3. Connect it in one of the ways the service offers:
   - One-click authorization: approve access in the window that opens at the service. If your browser blocks it, use the link the page shows.
   - API key: paste a key from the service.
   - Enter credentials: fill in the fields the service asks for.
4. Ask Waka in web chat, for example “Check yesterday’s orders in our shop.” After you add an account for an app such as Gmail or Notion, the page suggests events Waka can [watch for](event-triggers.md). Choose one to edit and send in web chat. In chat, Waka may offer this once.

Ask in web chat, Slack, Teams, Telegram, WhatsApp or iMessage. In verified internal Slack rooms, the card stays in the thread and its one-hour link opens only for you. Pick there who can use the account. It starts on team for admins and on you for others. Picking yourself also lets Waka read it there, where all see results. Slack Connect allows only **External** team accounts with **Team accounts in Slack channels** on, and no connecting or disconnecting. Guest and unverified rooms have no access.

Waka reconnects a sole expired account of the chosen type unless you ask for another. Check the prefilled name and approve at the service. You can pick an existing account. Signed-in owners skip that page for expired ones. Waka then resumes your request. If you wrote something else first, it says when the account is connected and asks whether to go on. If sign-in fails or expires, say “try again”.

To disconnect, use a direct chat for personal accounts. Check the service, name and type. Only you can confirm your request. You can revoke access to accounts you manage. Admins can disconnect any team account. Disconnect chat apps on the Chat apps page.

Some services need an app registered with the service for one-click authorization. If the deployment provides one, the service's settings say "Using the OAuth application provided by this deployment" and anyone can connect. Otherwise, or to use the team's own app, an admin enters its client ID and secret in the service's settings, using the callback address shown there, and picks the permissions to request. Members then authorize their own accounts. Until then the page names the admins to ask and has **Copy link**. Copy the full secret. One masked with asterisks or dots is refused. Later an admin can choose Replace application or Remove application. Without the team's app, the service uses the deployment's or the platform's app if any, or needs this setup again. Either way, accounts connected through the old app, private ones included, show "Sign-in expired" until reconnected.

Microsoft may ask for an administrator’s approval, for example for OneDrive or [SharePoint](sharepoint.md). Close that page. The service page, or the page behind a chat sign-in link, has **Copy approval link**. Send it to your organization’s Microsoft administrator. One approval covers everyone there. Without a link, the administrator connects first and consents for the organization.

Fill in other app settings the service requests. For QuickBooks Online, keep Environment set to `production` with Production keys or enter `sandbox` with Development keys. Enter lists one item per line. When replacing an app, enter its secrets again.

In [Teams](channel-teams.md), you can connect and use team accounts in verified internal channels and groups. Automations there can too. Use private chat for personal accounts. External rooms use only **External** team accounts, once an admin allows it.

## Limits and boundaries

- If Waka cannot identify the service, check its name in Integrations. Ask for a fresh link if yours expired or was used. If the page says you are signed in to another account, switch there. Automations never send sign-in links, but link to the service’s page.
- Only actions the service offers are available. Waka [asks before risky steps](approval-modes.md). Check each [account’s tool permissions](connected-accounts.md).
- If a change times out, Waka cannot tell whether it happened. It checks the result before trying again.
- For catalog services, API keys and credentials go to the integration provider that runs the sign-in and actions. Waka does not keep them.

## Common misconceptions

- "To connect from the chat, I send Waka my password or key." The chat only gives you a link: you sign in at the service itself, or enter the key or credentials on the page it opens, never in chat.
- "Every service in the catalog is ready to use." A service works only after someone connects an account for it.
- "Connected services and custom MCP servers are the same thing." Custom MCP servers are added separately by admins, under Add Custom.
