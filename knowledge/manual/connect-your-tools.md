---
id: connect-your-tools
title: Connect your tools
summary: Connect accounts at outside services on the Integrations page so Waka can read and act in them when you ask in chat.
category: integrations
visibility: public
status: shipped
coversTools: [connector_search_actions, connector_list_actions, connector_get_action, connector_connect, connector_disconnect]
coversSkills: []
coversChannels: [web, whatsapp, telegram, slack]
ownerDoc: docs/integrations.md
---

## What it does

Once an account is connected, Waka can work inside outside services such as shops, ad networks and business apps. When you ask for something, it finds the right action in the service, checks what the action needs, and runs it with an account you can use.

## Availability and prerequisites

Everything is set up on the Integrations page of the Waka web console. Connected services only work if your installation has the integration catalog set up. If it does not, the Integrations page says "The integration catalog isn't set up on this deployment" and Waka cannot use any service. Custom MCP servers still work without it.

Any member can connect a private account. Only admins can connect a team account. See "Private and team accounts" for the difference.

## How to use it

You can also start from the Integrations directory on the public website. Choosing a service opens a draft request in web chat after sign-in. You can edit or discard the draft. You still need to authorize access before Waka can use your account.

1. Open Integrations in the web console. Search for the service, or narrow the list by category (such as E-commerce, Marketing or Finance) and sort by Popular or by name. Services you already use appear under Connected.
2. Open the service and choose Add account. Pick who can use it (only you, or the whole team if you are an admin) and give the account a name.
3. Connect it in one of the ways the service offers:
   - One-click authorization: a window opens at the service, you approve access there, and the window closes. If your browser blocks the window, use the authorization link the page shows.
   - API key: paste a key from the service.
   - Enter credentials: fill in the fields the service asks for.
4. Ask Waka in plain words in any chat, for example "check yesterday's orders in our shop".

You can also connect from a chat: web chat, Slack, Telegram or WhatsApp. In Slack, verified internal rooms support team accounts only. Enabled Slack Connect channels can use team accounts. Other external, guest and unverified rooms cannot use connected accounts. When a team admin asks to connect a new service in a direct chat without specifying personal or team, Waka first asks with a choice prompt whether to connect it as a personal account or a team account. When Waka needs an account you have not connected yet, or you ask it to connect one ("connect my Gmail"), it sends you a private sign-in link; in a shared Slack channel only you see it. The link works for an hour and only for you. Open it and approve access at the service. If your browser is signed in to the Waka web console as you, the link goes straight to the service; otherwise it first shows whose account it is for, and you choose Continue to (the service's name). Once the sign-in finishes or is cancelled, the connect card updates in place to show the final status. A private account connected this way works right away, and Waka picks up the request where it left off. A team account connected from a chat needs you signed in to the web console as an admin, and works right away.

You can also disconnect a connected third-party integration from chat (for example "disconnect my Linear account"). Waka always asks you to confirm first, showing the service, account name, and whether it is personal or team, and only the person who asked can confirm. Members can disconnect only their own personal accounts; only team admins can disconnect team accounts. Disconnecting revokes Waka's access at the service. Chat channels (Telegram, Slack, WhatsApp) are still disconnected on the Chat apps page.

Some services need the team's own app registered with the service before anyone can use one-click authorization. In that case an admin enters the app's client ID and secret on the service's settings, using the callback address the page shows, and picks the permissions to request; members then authorize their own accounts. Members see "Please contact a team administrator" until this is done. Copy the full secret: a masked one, such as the asterisks or dots a service's console shows for a saved secret, is refused. Later an admin can choose Replace application to enter a new client ID and secret, or Remove application; without the team's app, the service uses the platform's app if it has one and otherwise needs this setup again. Either way, every account connected through the old app, members' private accounts included, shows "Sign-in expired" until it is reconnected.

Fill in any additional app settings the service requests. For QuickBooks Online, keep Environment set to `production` with Production keys or enter `sandbox` with Development keys. Enter lists one item per line. When replacing an app, enter its secrets again.

## Limits and boundaries

- Services that need an API key or entered credentials are connected on the Integrations page; a chat link cannot add them.
- A connect link that has expired or was already used does nothing. Ask Waka again for a new one. Scheduled tasks never send connect links.
- Waka runs only actions the service offers. Waka waits for approval before outgoing actions such as sending messages, and before actions the service marks as destructive.
- If a change times out, Waka cannot tell whether it happened. It checks the result before trying again.
- API keys and credentials go to the integration provider that runs the sign-in and actions. Waka does not keep them.

## Common misconceptions

- "To connect from the chat, I send Waka my password or key." The chat only gives you a link: you sign in at the service itself, and keys are entered on the Integrations page, never in chat.
- "Every service in the catalog is ready to use." A service works only after someone connects an account for it.
- "Connected services and custom MCP servers are the same thing." Custom MCP servers are added separately by admins, on the Custom MCP tab.
