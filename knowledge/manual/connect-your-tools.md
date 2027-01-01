---
id: connect-your-tools
title: Connect your tools
summary: Connect accounts at outside services on the Integrations page so Setall can read and act in them when you ask in chat.
category: integrations
visibility: public
status: shipped
coversTools: [integration_search, integration_describe, integration_connect]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Setall checks inputs and uses accounts you can access in shops, ad networks and apps. Admins sign in for the team on most social and ad platforms. Existing app accounts still work.

## Availability and prerequisites

If the web console says "The integration catalog isn't set up on this deployment", custom MCP servers and [custom REST APIs](custom-integrations.md) still work.

Any member can connect a private or team account and share a private one later. Manage accounts you connect. Admins manage all team accounts. See [Private, shared and team accounts](connected-accounts.md).

## How to use it

If social or ad accounts fail to load, choose **Retry**.

Choose **Connect** on a [skill](skills.md). Admins can **Reconnect** expired social accounts, choosing one if several match.

Choosing a service online opens a draft after sign-in. Access needs approval.

1. Search Integrations by name or category. Sort by popularity or name. Connected lists your services. Preview teams see **Plugins** and **Added**. Admins install. Members can email a request or just **Copy link**. No results? Check the public GitHub folder or ZIP contents. For API or MCP, use **Add plugin**.
2. Choose **Add account**, pick private or team access and name it.
3. Approve in the popup (use the link if blocked), paste an API key or enter credentials.
4. Ask in web chat, e.g. “Check yesterday’s orders.” After connecting Gmail or Notion, choose an event to [watch](event-triggers.md), edit and send. Chat may offer this once.

In preview, apps list related skills. Social and ad accounts stay separate. Choose an account if asked. Examples open drafts in new tabs. Where supported, Gmail lists alerts like customer complaints separately. No inbox is selected. Edit and send to request setup.

If a service explains why it rejected your credentials, only you see it.

Ask in web chat, Slack, Teams, Telegram, WhatsApp or iMessage. In verified internal Slack rooms, the card stays in the thread and its one-hour link opens only for you. Pick there who can use the account. It starts on team for admins and on you for others. Picking yourself also lets Setall read it there, where all see results. Slack Connect allows only **External** team accounts, and no connecting or disconnecting. Guest and unverified rooms have no access.

For most services Setall reconnects a single expired account of the chosen type unless you ask for another. Check the name and approve. You can select an existing account. Signed-in owners skip that page for expired accounts. Setall resumes your request or asks first if you wrote again. If sign-in fails or expires, say “try again”.

Disconnect personal accounts in direct chat. Check the service, name and type. Only you can confirm. Revoke access to accounts you manage. Admins can disconnect any team account. Use Chat apps for new chat connections. Old ones in Integrations cannot be renewed once expired or restored after disconnection.

Some services need an app registered with the service for one-click authorization. If the deployment provides one, the service's settings say "Using the OAuth application provided by this deployment" and anyone can connect. Otherwise, or to use the team's own app, an admin enters its client ID and secret in the service's settings, using the callback address shown there, and picks the permissions to request. Members then authorize their own accounts. Until then the page names the admins to ask and has **Copy link**. Copy the full secret. One masked with asterisks or dots is refused. Later an admin can choose Replace application or Remove application. Without the team's app, the service uses the deployment's or the platform's app if any, or needs this setup again. Either way, accounts connected through the old app, private ones included, show "Sign-in expired" until reconnected.

Microsoft may ask for an administrator’s approval, e.g. for OneDrive or [SharePoint](sharepoint.md). Close that page. The service page, or the page behind a chat sign-in link, has **Copy approval link**. Send it to your Microsoft administrator. One approval covers everyone there. Without a link, the administrator connects first and consents for the organization.

Fill in other app settings the service requests. For QuickBooks Online, keep Environment set to `production` with Production keys or enter `sandbox` with Development keys. Enter lists one item per line. When replacing an app, enter its secrets again.

In [Teams](channel-teams.md), you can connect and use team accounts in verified internal channels and groups. Automations there can too. Use private chat for personal accounts. External rooms use only **External** team accounts, once an admin allows it.

## Limits and boundaries

- If Setall cannot identify the service, check its name in Integrations. Ask for a new link if yours expired or was used. If the page says you are signed in to another account, switch there. Automations never send sign-in links, but link to the service’s page.
- Only actions the service offers are available. Setall [asks before risky steps](approval-modes.md). Check each [account’s tool permissions](connected-accounts.md).
- If a change times out, Setall cannot tell whether it happened. It checks the result before trying again.
- For catalog services, API keys and credentials go to the integration provider that runs the sign-in and actions. Setall does not keep them.

## Common misconceptions

- "To connect from the chat, I send Setall my password or key." The chat only gives you a link: you sign in at the service itself, or enter the key or credentials on the page it opens, never in chat.
- "Every service in the catalog is ready to use." A service works only after someone connects an account for it.
- "Connected services and custom MCP servers are the same thing." Custom MCP servers are added separately under Add custom (team servers by admins, or personal servers by any member when allowed). Setall can use both.
