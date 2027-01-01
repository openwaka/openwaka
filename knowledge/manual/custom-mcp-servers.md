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

An MCP server gives Setall tools. Team servers are shared in supported chats (in Teams, private chats and verified internal rooms). Members can add private servers when **Members can add personal MCP servers and REST APIs** is on in **Members → Settings**. New teams have this on by default.

## Availability and prerequisites

Open **Integrations → Custom** on the web. These servers are separate from the catalog.

- **Team servers**: admins add, edit, toggle, authorize, delete and test settings. They can rename, toggle and test [in chat](change-settings-in-chat.md). Members can view and test saved servers. They see the origin address without credentials.
- **Personal servers (Only me)**: while allowed, members add, edit, authorize, toggle, test and delete their own. Nobody else sees them. Turning off personal servers pauses them immediately. Owners can still view or delete them.

## How to use it

In plugin previews, check services. For **Setup needed**, ask an admin to update or reinstall. Choose an unused name. Admins check the domain and choose **Sign in now** or enter a token or API key. Registered apps need the redirect URL shown, Client ID and Client Secret. Accounts are shared. New tools and external access start off. Groups reflect service claims. Even reads can cost money. Pick **Ask** for payments, refunds or deletion. Before installing, check each service domain. Using a service sends the details needed for that action to its domain. Installation does not sign you in.

In **Choose tools**, **New** marks additions since the team last saved this list. Search names or descriptions. Bulk edits and Reset to Off affect matches only. Clear search to see all edits. Check the total. If none remain, confirm turning the service off. You stay signed in. After saving, check access or draft a question.

Before uninstalling, review skills and bundled connections. Their saved logins go too. Separate accounts stay. Tasks and goals continue, but results may change. Check links before or after removal. Name matches miss private and indirect uses.

1. Choose **Add custom → MCP server**. In preview, admins use **Add plugin → MCP server**. Admins can pick **Team** or **Only me**. Other members use **Only me**. Enter a name (1 to 40 characters, unique in that list) and a server address starting with https://.
2. Choose None, a Bearer token, up to 10 custom headers (such as an API key), or OAuth.
3. Use Test connection to list tools.
4. For OAuth, choose **Authorize** and approve in the popup. Finish in the newest window for that server. If the address changes, start again. If access expires, the team admins or personal owner get an email with a link. Setall also shares the link in chat when needed.
5. Ask in chat. Setall finds and uses the matching tool.

Turning a server off keeps its settings and stops use. If offered, **Allow in external channels** lets authorized external channels use a team server. It starts off. Servers shared this way have an **External** badge. Personal servers stay private.

Open a server to see its **Tools**. An admin chooses for each tool on a team server, and the owner chooses for each tool on a personal server, there or in chat:

- **Auto**: Setall uses the tool when you ask for it or when a non-destructive call is judged read-only without outside effects, and asks first otherwise.
- **Ask**: Setall asks every time, even before reading.
- **Off**: nobody can use the tool.

**Reset to defaults** removes these choices, and the rules below apply again. If the server does not answer, only tools with a saved choice are listed, and they can only be reset.

Admins can ask Setall to allow or block use in external channels. Check the connection before approving. People outside the team may see results.

## Limits and boundaries

- Tools marked read-only run directly. Tools marked destructive always ask. For all others, Setall checks in your chats and goal checks whether you asked for this (or whether the call is strictly read-only), who is affected and whether anything could be lost for good. When unsure, it [asks first](approval-modes.md). Automations can use only the read-only tools and those an admin set to Auto. In external channels, everything except reading asks, even on Auto.
- [Live data](sites.md) on a page only uses team MCP servers, and stops updating when an admin sets its tool to Ask or Off.
- On a team server, every member uses the credentials the admin entered or authorized. Personal servers use only the owner's credentials and work only in the owner's one-to-one direct chats and personal scheduled automations delivered to their direct chat (not in channels, external channels, goals or event-triggered automations). In authorized [Slack Connect channels](channel-slack.md) and external [Teams chats](channel-teams.md), only enabled team servers marked **External** by an admin are available.
- The address must be secure (https) and public. Private and local network addresses are refused, and redirects are not followed.
- Manual OAuth app registration is available only for plugin services. Switching plugin accounts clears the previous sign-in and tool choices.
- Credentials cannot be viewed after saving. Editing the sign-in replaces them; pointing the server at a different host means entering them again, and changing an OAuth server's address means authorizing it again.
- A test lists up to 500 tools and gives up after 15 seconds.
- If a server fails during a request, that tool call fails and Setall tells you; it does not mark the server as broken.

## Common misconceptions

- "Only admins can add a custom MCP server." Members can add personal servers when allowed.
- "A custom MCP server shows up under connected services." Look under Custom. Team servers are shared. Only you see your personal ones.
- "A read-only label always wins." If the server also marks the tool as destructive, Setall asks. An admin can also set any tool to Ask or Off.
