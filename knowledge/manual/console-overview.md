---
id: console-overview
title: The Waka console
summary: A tour of the Waka web console: each sidebar and Settings page, which language Waka replies in, and which settings only team admins can change.
category: workspace
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web]
ownerDoc: docs/architecture.md
---

## What it does

Chat with Waka in the browser and use the sidebar for daily work. The gear beside your name opens Settings for the team, members, billing and your profile. Choose Back to Waka to return.

Main pages:

- Chat: your private web conversation with Waka for the current team.
- Chat apps: link your own WhatsApp, Telegram or iMessage account, and see the team's Slack connection.
- Scheduled tasks: your and team tasks in a list or calendar. Use New task for [automation templates](automation-templates.md) or a custom task, and edit, duplicate, pause, resume or cancel tasks.
- Integrations: connect outside services, choose who can use each account, and see custom MCP servers.
- Docs: the online Docs your team has published with Waka. Search, filter, open, download or share them.
- Skills: browse the built-in and team skills and download them.

Settings pages:

- Team: the team's name and avatar, the name Waka uses in chats, its reply language and the team time zone. Set the [communication style and workspace instructions or start a brand kit](personalization-and-brand-kit.md).
- Members: everyone on the team, with their role, join date and whether they linked WhatsApp, Telegram or iMessage.
- Billing: the team's credits and plan. It appears only when billing is turned on for your installation.
- Profile: your name, email, language (English, Simplified Chinese, Brazilian Portuguese or German) and time zone, the teams you belong to, Leave team, Delete account and Sign out.

A new team starts on Setup, with three steps and what each brings: add Waka to Slack or, in the [pilot](channel-teams.md), Microsoft Teams (without either, link a chat app), connect a tool, and invite teammates. Some installations require the first two. Until then, a new team's admins see a lock on Chat, Scheduled tasks, Docs and Skills, which lead back to Setup, and no personal apps on Chat apps. While a step is left, a sidebar Set up Waka card shows progress and credits to unlock and reopens Setup. Unless the steps are required, × hides it in your browser. See [Getting started](getting-started.md).

In Scheduled tasks, choose [Event handlers](event-triggers.md) to create webhook handlers and manage them and your private Slack listeners in list view.

## Availability and prerequisites

Console members can view every page. Only admins manage team connections. Teams-only members have no console access. Slack-only members can join with Continue with Slack, an invitation or an invite link. Chat apps require setup, Integrations needs a catalog and Billing must be enabled.

The team menu at the top of the sidebar shows the current team. Use it to switch team, create a new team where your installation allows several teams, or manage your account and teams. Your account menu at the bottom shows your team's credits (when billing is on), Profile, the console language and Sign out.

## How to use it

What members can do, and what is reserved for admins:

- Chat apps: everyone links and unlinks only their own accounts. Only admins connect or disconnect the team's Slack workspace.
- In Chat apps, a Waka admin with Microsoft Global Administrator rights can link one organization and download the [Teams pilot](channel-teams.md) package. Configure the bot. Owners approve message access on install or upgrade. Install or update the personal app for private files. Admins control shared files and auto-join (on by default). Turning it off keeps members.
- Scheduled tasks: everyone manages their own personal tasks and can pause a team task. Other changes to a team task need its creator or an admin.
- Integrations: everyone can add accounts, share them with teammates or the team, and manage their own. Only admins manage custom MCP servers and all team accounts.
- Docs: the creator of a Doc or an admin can rename it, delete it or change who can see it.
- Skills: only admins add, import, edit, turn on or off, or delete team skills, and turn built-in skills on or off.
- Team lets everyone choose their [personal model](model-selection.md). Only admins change shared settings, transfer admin or delete the team.
- Members: everyone sees the list. Only admins invite people, manage invitations and the invite link, change roles and remove people.
- Billing: everyone sees the balance and the current plan, and members can ask an admin for more credits. Only admins change the plan, buy credits, set up automatic top-ups and see invoices. It also shows your own usage. Admins see team usage by member, scheduled task and channel, and can generate reports.
- Profile: always your own; each person edits only their own profile.

## Limits and boundaries

- Web chat takes text and attached files up to 25 MB each. Voice recordings are transcribed only in WhatsApp.
- Everything you see is for the current team. Switching team switches the chat, tasks, Docs, skills, members and billing shown.
- The console cannot set up WhatsApp, Telegram, iMessage or the Slack app itself; that is done by whoever runs your installation. When an app is not set up, members see "Not available yet — ask your admin".
- Deleting a team from the Team page or deleting your account from Profile is immediate and permanent and requires secondary verification; see [Data and privacy](data-and-privacy.md) for verification methods, sole-admin rules and billing blocks.

## Common misconceptions

- "Admins see a different console." Admins see the same pages, with extra controls such as Invite people, team settings and plan changes.
- "The Docs page holds all my files." It lists published Docs. Files Waka keeps for you or the team are reached through Waka in chat.
- "Changing the console language changes Waka's replies." It changes the console's language. In chat, Waka replies in the language of your latest message. The team reply language (or your own language setting, if the team has none) is used for scheduled task results, Waka's fixed Slack messages, and messages with no clear language, such as only a link, file or emoji.
