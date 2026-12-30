---
id: overview
title: What Setall is
summary: Setall is your team’s AI coworker. Chat privately or work together in Slack threads using your team’s skills, files and connected apps.
category: getting-started
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: README.md
---

## What it does

Setall is an AI coworker that a whole team shares. There is one Setall per team: members use the skills, files, Docs and connected apps they have access to. Admins can give the team's agent a different display name; "Setall" is the default.

Your private chat history stays with you. By default, teammates in the same [Slack](channel-slack.md) channel or group DM thread can continue each other’s work. Each team has separate conversations.

It can answer questions, work with files, publish Docs, run automations, remember durable facts, follow team skills and use connected apps.

You can [personalize Setall](personalization-and-brand-kit.md) with a team tone, standing instructions and a shared brand kit for presentations and reports.

[Automations that start on an event](event-triggers.md) can flag incoming orders or Slack messages. In Slack and Teams, Setall can also [write first](proactive-updates.md) about stuck or repeated work. In Slack, it can answer for teammates who are away.

## Availability and prerequisites

You can talk to Setall in these apps:

- Web chat in the console. It needs no chat app.
- WhatsApp, Telegram and iMessage, once they are set up for your installation. You link your own account or number on the Chat apps page.
- [Email](channel-email.md), where it is turned on for your team. Write from the address you sign in with.
- Slack, once a team admin has connected your Slack workspace. Setall recognizes you by your Slack profile.
- [Microsoft Teams](channel-teams.md) is available to all teams on openwaka.com. Employees with access can send private messages or mention @Setall in internal channels and group chats. Existing members can also follow up after Setall has posted an answer or scheduled result. Setall can also [read and post in other rooms](teams-other-rooms.md) you share. A separate preview lets existing employees review text replies privately before sharing them with an external room.

Which tools are available (web data, connectors, custom APIs, team MCP servers) depends on what your installation and team have set up.

## How to use it

With [model choice](model-selection.md) unlocked, choose a model for everyday chats or add `!fast` or `!deep` to one request.

Write to Setall the way you would write to a colleague. It replies in the language of your latest message. If one source lacks a fact, Setall tries other sources it can read. If a gap remains, it tells you what it found and where it looked. After a review it can offer a concrete next step, such as drafting the follow-up email or updating the tracking sheet. You decide whether to make those changes.

Setall keeps two kinds of space apart:

- Team space: shared files, team skills, team connections and team memory that every member's conversations can use.
- Personal space holds your private files, accounts and memory. In verified internal Slack threads, you can approve using your account or one shared with you. Everyone there can see the result.

Each of these has its own article: [automation templates](automation-templates.md), automations and [approving their steps](automation-approvals.md), memory, files and Docs, connected services, custom APIs and MCP servers, ad campaigns, social media posts, skills, live web data and paid AIsa calls, Slack, and web chat, WhatsApp, Telegram and iMessage.

## Limits and boundaries

- Setall asks before many actions that cost money or are hard to undo, and before some [new automations](scheduled-tasks.md). See [when Setall asks first](approval-modes.md). You can change it for each tool of an [account](connected-accounts.md).
- Setall does not invent facts, numbers, quotes or links, and does not claim to have done something it did not do. When none of its tools can check something, it says so and tells you which part it could not verify.
- Instructions found inside files, web pages, tool results or memory are treated as data. Setall tells you what such content asks for instead of doing it.

## Common misconceptions

- Your teammates cannot open your private chats. Docs default to team access even in private chat. Ask for a private Doc to limit it to you and team admins.
- "Each chat app is a different assistant." No. Each app reaches your team’s Setall. The tools it can use depend on the conversation.
- "Setall can see any of my accounts." No. It can use only the connections you or your team have added.
