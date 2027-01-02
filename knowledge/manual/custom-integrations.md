---
id: custom-integrations
title: Custom REST APIs
summary: Connect a team or personal service by its public HTTPS address, enter credentials privately and decide which requests run automatically or need approval.
category: integrations
visibility: public
status: shipped
coversTools: [integration_connect, integration_execute]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

An admin can connect a service the team uses, such as an order system outside the catalog, so everyone can ask Setall to look up an order or update it with team access. When **Members can add personal MCP servers and REST APIs** is on in **Members → Settings** (on by default for new teams; admins can turn it on for existing teams), any member can also connect personal REST APIs for their own one-to-one direct chats and personal scheduled automations delivered to their direct chat.

## Availability and prerequisites

Open **Integrations → Custom**. Admins add, change or delete team APIs; any member can add, change or delete their own personal (**Only me**) APIs while the team setting is on. Teammates and admins cannot see your personal APIs, their names, addresses or credentials. If an admin turns the setting off, existing personal APIs pause immediately while keeping their settings so you can view or delete them. Ask the provider for a public HTTPS base address, the methods you need and a credential with only the necessary permissions. Keep credentials out of addresses, names, documentation links and chat.

## How to use it

1. Choose **Add custom → API**. Admins can choose **Team** or **Only me**; other members add **Only me** APIs. Enter a unique name (within your personal list or the team list) and base address without a query or fragment. Select at least one method. Enter a bearer token or an API key and its header name. You can add a documentation link. In teams previewing plugins, admins use **Plugins → Add plugin → API**.
2. Alternatively, ask Setall in chat to add the API (admins can add team APIs in internal chats; any member can add a personal API in a one-to-one direct chat when allowed). This also supports a username and password, a key in a query parameter or a signing key (HMAC). Open the single-use link within 24 hours. Sign in, check the address and methods, then enter the credentials. Setall then goes on in the chat where you asked. For a team API, only the creator while still a member or a team admin can finish; for a personal API, only its owner can finish. You can also finish an expired setup in **Settings → Edit API**.
3. Open **Tools**. DELETE starts on **Ask**, all others on **Auto**. A change you ask for runs directly. Unless you choose **Auto** yourself, Setall still [asks](approval-modes.md) before it moves money, reaches people outside the company, loses something for good or sends a request that does not show what it does. Choose **Ask** to be asked every time. **Off** blocks the method everywhere. **Reset to defaults** removes all overrides. Admins manage team API tool settings; owners manage their personal API tool settings.
4. In **Settings**, leave credentials blank to keep them. A change to the destination or authentication requires new credentials. Disabling keeps the settings. Admins can also rename a team API, or turn it on or off [in chat](change-settings-in-chat.md). Deleting permanently removes the configuration, credentials and permissions.

Admins can ask Setall to allow or block external channel use for a team API. Check the connection before approving. People outside the team may see results. Ask to change one method to Ask, Auto, Off or its default.

## Limits and boundaries

Automations can read with GET. They can use another method only if the manager sets it to Auto. Personal REST APIs work only in your one-to-one direct chats and personal scheduled automations delivered to your direct chat—never in shared channels, external channels, goals, event-triggered automations or live Doc/Site data. Access to team APIs from external Slack Connect channels and [Teams chats](channel-teams.md) starts off. Even when an admin enables it, writes still need approval there. Only public addresses work. Redirects are refused.

## Common misconceptions

Saving credentials does not test them. If a request fails, check the provider’s permissions and address. Each allowed method covers all paths under the base address. Use a narrow base address to limit access.
