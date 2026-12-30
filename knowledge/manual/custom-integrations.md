---
id: custom-integrations
title: Custom REST APIs
summary: Connect a team service by its public HTTPS address, enter credentials privately and decide which requests run automatically or need approval.
category: integrations
visibility: public
status: shipped
coversTools: [integration_connect, integration_execute]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

An admin can connect a service the team uses, such as an order system outside the catalog. Members can then ask Setall to look up an order or update it using the same team access.

## Availability and prerequisites

Open **Integrations → Custom**. Only admins add, change or delete APIs. Ask the provider for a public HTTPS base address, the methods you need and a credential with only the necessary permissions. Keep credentials out of addresses, names, documentation links and chat.

## How to use it

1. Choose **Add Custom → API**. Enter a unique name and base address without a query or fragment. Select at least one method. Enter a bearer token or an API key and its header name. You can add a documentation link.
2. Alternatively, ask Setall in an internal chat to add the API. This also supports a username and password, a key in a query parameter or a signing key (HMAC). Open the single-use link within 24 hours. Sign in, check the address and methods, then enter the credentials. Setall then goes on in the chat where you asked. Only the creator while still a member or a team admin can finish. An admin can also finish an expired setup in **Settings → Edit API**.
3. Open **Tools**. DELETE starts on **Ask**, all others on **Auto**. A change you ask for runs directly. Unless you choose **Auto** yourself, Setall still [asks](approval-modes.md) before it moves money, reaches people outside the company, loses something for good or sends a request that does not show what it does. Choose **Ask** to be asked every time. **Off** blocks the method everywhere. **Reset to defaults** removes all overrides.
4. In **Settings**, leave credentials blank to keep them. A change to the destination or authentication requires new credentials. Disabling keeps the settings. Admins can also rename an API, or turn it on or off [in chat](change-settings-in-chat.md). Deleting permanently removes the configuration, credentials and permissions.

Admins can ask Setall to allow or block use in external channels. Check the connection before approving. People outside the team may see results. Ask to change one method to Ask, Auto, Off or its default.

## Limits and boundaries

Automations can read with GET. They can use another method only if an admin sets it to Auto. Access from external Slack Connect channels and [Teams chats](channel-teams.md) starts off. Even when an admin enables it, writes still need approval there. Only public addresses work. Redirects are refused.

## Common misconceptions

Saving credentials does not test them. If a request fails, check the provider’s permissions and address. Each allowed method covers all paths under the base address. Use a narrow base address to limit access.
