---
id: custom-mcp-servers
title: Custom MCP servers
summary: Team admins can add remote MCP servers on the Integrations page, and their tools become available to everyone on the team.
category: integrations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

An MCP server offers tools to AI assistants. When an admin adds one, members can use its tools in supported chats. In Microsoft Teams, they work in private chats and verified internal rooms.

## Availability and prerequisites

Custom MCP servers are on the Custom tab of the Integrations page in the web console. They do not depend on the integration catalog used for connected services.

- Admins add, edit, turn on or off, authorize and delete servers. Only admins can test new settings before saving them. They can also test or rename a saved server, or turn it on or off [in chat](change-settings-in-chat.md).
- Members can see the list of servers and each server's tools, and can test a saved server's connection. Members see only the server's address without its full path, and never its credentials.

## How to use it

1. As an admin, choose **Add Custom → MCP Server**. Enter a name (1 to 40 characters, unique in the team) and the server's address, which must start with https://.
2. Choose how Setall signs in to the server: None, a Bearer token, custom headers (up to 10, for example an API key header), or OAuth.
3. Use Test connection. It connects to the server and lists its tools.
4. For an OAuth server, open it and choose Authorize, then approve access in the window that opens. Use Reauthorize later if needed. If the sign-in stops working, admins get one email with the server’s link, and Setall gives that link in chat when you need the server. You can authorize different servers in separate tabs. For the same server, finish in the newest window. If its address changes, start again. A saved server without a valid grant does not count as connected.
5. Ask Setall in chat for the task in plain words. It looks up the matching tool on the server and uses it.

A server that is turned off keeps its settings but Setall does not use it until it is turned on again. Where external permissions are enabled for the team, custom MCP servers are off for external channels by default; an admin can turn on **Allow in external channels** in the server's settings so authorized external channels can use it, and enabled servers show an **External** badge.

Open a server to see its **Tools**. Everyone can look. An admin chooses for each tool, there or in chat:

- **Auto**: Setall uses the tool when you ask for it or when a non-destructive call is judged read-only without outside effects, and asks first otherwise.
- **Ask**: Setall asks every time, even before reading.
- **Off**: nobody can use the tool.

**Reset to defaults** removes these choices, and the rules below apply again. If the server does not answer, only tools with a saved choice are listed, and they can only be reset.

Admins can ask Setall to allow or block use in external channels. Check the connection before approving. People outside the team may see results.

## Limits and boundaries

- Tools marked read-only run directly. Tools marked destructive always ask. For all others, Setall checks in your chats and goal checks whether you asked for this (or whether the call is strictly read-only), who is affected and whether anything could be lost for good. When unsure, it [asks first](approval-modes.md). Automations can use only the read-only tools and those an admin set to Auto. In external channels, everything except reading asks, even on Auto.
- [Live data](sites.md) on a page stops updating when an admin sets its tool to Ask or Off.
- Every member uses a server with the same credentials the admin entered or authorized. There are no per-member accounts on a custom MCP server. In authorized [Slack Connect channels](channel-slack.md) and external [Teams chats](channel-teams.md), only enabled servers marked **External** by an admin are available.
- The address must be secure (https) and public. Private and local network addresses are refused, and redirects are not followed.
- Servers that need an app registered by hand in their developer console are not supported for OAuth.
- Credentials cannot be viewed after saving. Editing the sign-in replaces them; pointing the server at a different host means entering them again, and changing an OAuth server's address means authorizing it again.
- A test lists up to 500 tools and gives up after 15 seconds.
- If a server fails during a request, that tool call fails and Setall tells you; it does not mark the server as broken.

## Common misconceptions

- "Any member can add a custom MCP server." Only admins can.
- "A custom MCP server shows up under connected services." Find it under Custom, and its tools are shared by the whole team.
- "A read-only label always wins." If the server also marks the tool as destructive, Setall asks. An admin can also set any tool to Ask or Off.
