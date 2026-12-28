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

Use the sidebar for work and Settings at its bottom (on phones, the gear by your name).

Main pages:

- Chat: your private web conversation with Waka in this team.
- [Activity](activity.md): your approvals, failed scheduled automations and more.
- [Goals](slack-goals.md): ongoing work toward a result.
- Chat apps: connect your own WhatsApp, Telegram or iMessage, and open the team's Slack or Teams chat.
- [Automations](scheduled-tasks.md): your and team automations in a list, and scheduled ones in a calendar. Filter by schedule or event. New automation offers [templates](automation-templates.md) or your own. Edit, duplicate, pause, resume or cancel scheduled ones; pause, resume or delete event ones.
- Integrations: connect outside services, choose who can use each account, and see custom APIs and MCP servers. Admins connect ad and social media accounts there or in chat; see [Ad campaigns](ad-campaigns.md) and [Social media posts](social-media.md).
- Docs: the online Docs, [sites](sites.md) and [sites with sign-in](sites-with-sign-in.md) your team has published. Search, open, download or share them.
- Skills: browse and download built-in and team skills. Admins see recent usage. Open My preferences to see your private memories and profile notes.

Settings pages:

- Team: the team's name and avatar, the name Waka uses in chats, its reply language and the team time zone. Set the [communication style and workspace instructions or start a brand kit](personalization-and-brand-kit.md).
- Members: everyone on the team, with role, join date and linked chat apps.
- Billing: the team's credits, plan and [stopped requests](top-ups.md), if billing is on.
- Profile: manage your name, email, language, time zone and teams, connect the Microsoft account you use in Teams (if shown), and remove [websites](use-websites.md) you stay signed in to. Leave a team, delete your account or sign out.

New teams start on Setup. Add Waka to Slack, [Microsoft Teams](channel-teams.md) or another chat app, connect a tool and invite teammates. Where the first two steps are required, admins see locks on Chat, Automations, Docs and Skills and no personal chat apps until setup. Click Set up Waka in the sidebar for progress and credits. Hide it with × if setup is optional. See [Getting started](getting-started.md).

In New automation, choose When something happens for a [webhook](event-triggers.md). Ask in chat to watch apps, Slack or a [page](watch-pages.md). Filter by [System routines](proactive-updates.md) for Waka’s own checks.

## Availability and prerequisites

Console members can view all pages. Teams-only members can use Continue with Microsoft Teams, if shown. Slack-only members can join with Continue with Slack, an invitation or an invite link. Chat apps require setup, only catalog services need the integration catalog and Billing must be enabled.

Switch or create teams (where allowed) from the top menu. Your picture below opens credits when enabled, Profile, language and Sign out.

## How to use it

- Chat apps: everyone connects and disconnects only their own accounts. Only admins connect Slack. **Manage** has settings and Disconnect.
- In Chat apps, a Waka admin who is a Microsoft Teams or Global admin can connect one organization and download the [Teams pilot](channel-teams.md) package. Configure the bot. Install or update asks consent for message access. Install or update the personal app for private files. Admins manage shared files, auto-join (on by default), Teams access and channel models.
- Automations: everyone manages their own personal ones and can pause a scheduled team one. Other changes to a team automation need its creator or an admin.
- Integrations: everyone can add accounts, share them with teammates or the team, and manage their own. Only admins manage custom APIs, MCP servers and all team accounts.
- Docs: the creator of a Doc or an admin can rename it, delete it or change who can see it.
- Skills: only admins add, edit, delete or turn skills on or off, and publish [submitted ones](skill-submissions.md).
- In Team, choose a [personal model](model-selection.md) if unlocked. Only admins change shared settings, transfer admin or delete the team.
- Members: everyone sees the list. Only admins invite or remove people, manage invites and links, change roles and turn on [cover](proactive-updates.md) or [websites](use-websites.md).
- Billing: everyone sees the balance and the current plan, and members can ask an admin for more credits. Only admins change the plan, buy credits, set up automatic top-ups and see invoices. Usage shows your own usage there, and the whole team’s for admins.
- Profile → Personal context: edit notes for your requests in this team. In internal channels Waka adapts its style without revealing private details. Teammates and admins can’t view your notes. Usage shows your own activity when billing is on. You can also [change settings in chat](change-settings-in-chat.md).

## Limits and boundaries

- Web chat takes text and files up to 100 MB each. Voice recordings are transcribed only in WhatsApp.
- You see only the current team.
- Whoever runs your installation sets up WhatsApp, Telegram, iMessage and the Slack app outside the console. When an app is not set up, members see "Not available yet — ask your admin".
- Deleting a team from the Team page or deleting your account from Profile is immediate and permanent and requires secondary verification; see [Data and privacy](data-and-privacy.md).

## Common misconceptions

- Admins have the same pages with extra controls.
- Docs lists published Docs. Ask Waka in chat for other files.
- Waka replies in the language of your latest message. If it has none (like an emoji), Waka keeps the chat's. So do reminders and other automations that continue a chat. Team ones and those run separately (except scripts) use the team reply language, or their own if none is set. Fixed Slack messages and new chats with no clear language use the team's, then yours.
