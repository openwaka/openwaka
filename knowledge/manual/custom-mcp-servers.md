---
id: custom-mcp-servers
title: Custom MCP servers
summary: Team admins can add shared MCP servers for the whole team, and members can add their own private MCP servers for direct chats when allowed.
category: integrations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

An MCP server offers tools to AI assistants. Team servers added by an admin are available to everyone in supported chats (in Microsoft Teams, private chats and verified internal rooms). When **Members can add personal MCP servers and REST APIs** is on in **Members → Settings** (on by default for new teams; admins can turn it on for existing teams), any member can also add personal MCP servers visible only to them for one-to-one direct chats and personal scheduled automations delivered to their direct chat.

## Availability and prerequisites

Custom MCP servers are on the Custom tab of the Integrations page in the web console. They do not depend on the integration catalog used for connected services.

- **Team servers**: admins add, edit, toggle, authorize, delete and test new settings, or rename, toggle and test them [in chat](change-settings-in-chat.md). Other members can view and test saved team servers; they see only the origin address and never credentials.
- **Personal servers (Only me)**: any member can add, edit, authorize, toggle, test and delete their own personal servers while allowed by team settings. Teammates and admins cannot see them. If an admin turns that setting off, existing personal servers pause right away while staying visible so you can still view or delete them.

## How to use it

1. Choose **Add custom → MCP server**. Admins can pick **Team** or **Only me**; other members add **Only me** servers. Enter a name (1 to 40 characters, unique within your personal list or the team list) and the server's address, which must start with https://.
2. Choose how Waka signs in to the server: None, a Bearer token, custom headers (up to 10, for example an API key header), or OAuth.
3. Use Test connection. It connects to the server and lists its tools.
4. For an OAuth server, open it and choose Authorize, then approve access in the window that opens. Use Reauthorize later if needed. If the sign-in stops working, admins get one email for a team server (or the owner gets one email for a personal server) with the server's link, and Waka gives that link in chat when you need the server. You can authorize different servers in separate tabs. For the same server, finish in the newest window. If its address changes, start again. A saved server without a valid grant does not count as connected.
5. Ask Waka in chat for the task in plain words. It looks up the matching tool on the server and uses it.

A server that is turned off keeps its settings but Waka does not use it until it is turned on again. Where external permissions are enabled for the team, team MCP servers are off for external channels by default; an admin can turn on **Allow in external channels** in a team server's settings so authorized external channels can use it, and enabled team servers show an **External** badge. Personal MCP servers can never be used in shared or external channels.

Open a server to see its **Tools**. An admin chooses for each tool on a team server, and the owner chooses for each tool on a personal server, there or in chat:

- **Auto**: Waka uses the tool when you ask for it or when a non-destructive call is judged read-only without outside effects, and asks first otherwise.
- **Ask**: Waka asks every time, even before reading.
- **Off**: nobody can use the tool.

**Reset to defaults** removes these choices, and the rules below apply again. If the server does not answer, only tools with a saved choice are listed, and they can only be reset.

Admins can ask Waka to allow or block use in external channels. Check the connection before approving. People outside the team may see results.

## Limits and boundaries

- Tools marked read-only run directly. Tools marked destructive always ask. For all others, Waka checks in your chats and goal checks whether you asked for this (or whether the call is strictly read-only), who is affected and whether anything could be lost for good. When unsure, it [asks first](approval-modes.md). Automations can use only the read-only tools and those an admin set to Auto. In external channels, everything except reading asks, even on Auto.
- [Live data](sites.md) on a page only uses team MCP servers, and stops updating when an admin sets its tool to Ask or Off.
- On a team server, every member uses the credentials the admin entered or authorized. Personal servers use only the owner's credentials and work only in the owner's one-to-one direct chats and personal scheduled automations delivered to their direct chat (not in channels, external channels, goals or event-triggered automations). In authorized [Slack Connect channels](channel-slack.md) and external [Teams chats](channel-teams.md), only enabled team servers marked **External** by an admin are available.
- The address must be secure (https) and public. Private and local network addresses are refused, and redirects are not followed.
- Servers that need an app registered by hand in their developer console are not supported for OAuth.
- Credentials cannot be viewed after saving. Editing the sign-in replaces them; pointing the server at a different host means entering them again, and changing an OAuth server's address means authorizing it again.
- A test lists up to 500 tools and gives up after 15 seconds.
- If a server fails during a request, that tool call fails and Waka tells you; it does not mark the server as broken.

## Common misconceptions

- "Only admins can add a custom MCP server." Admins add team servers; any member can add personal (**Only me**) servers when allowed in team settings.
- "A custom MCP server shows up under connected services." Find team and personal servers under Custom. Team servers are shared by the whole team, while personal servers are visible only to you.
- "A read-only label always wins." If the server also marks the tool as destructive, Waka asks. An admin can also set any tool to Ask or Off.
