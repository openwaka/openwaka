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

Use the sidebar for work and Settings below (the gear by your name on phones).

Main pages:

- Chat: your private web conversation with Waka in this team.
- [Activity](activity.md): your approvals, failed scheduled automations and more.
- [Goals](slack-goals.md): ongoing work toward a result.
- Chat apps: connect your own WhatsApp, Telegram or iMessage, and open the team's Slack or Teams.
- [Automations](scheduled-tasks.md): your and team automations in a list, scheduled ones in a calendar. Filter by schedule or event. New automation offers [templates](automation-templates.md) or your own. Edit, duplicate, pause, resume or cancel scheduled ones; pause, resume or delete event ones.
- Integrations: connect services, choose who can use each account, and see custom APIs and MCP servers. Admins connect ad and social media accounts there or in chat; see [Ad campaigns](ad-campaigns.md) and [Social media posts](social-media.md).
- Docs: search, open, download or share published Docs, [sites](sites.md) and [sites with sign-in](sites-with-sign-in.md).
- [Files](files-and-code.md): browse and download saved attachments and finished files. **Team files** is for all members; **Only you** is private. Drafts and internal files stay out. Ask Waka for files saved elsewhere.
- Skills: browse and download skills. Admins see recent usage. My preferences: your memories and profile notes.

Settings pages:

- Team: team name and avatar, Waka's name, reply language, time zone, [style, instructions and brand kit](personalization-and-brand-kit.md).
- Members: everyone on the team, with role, join date and linked chat apps.
- Billing: the team's credits, plan and [stopped requests](top-ups.md), if billing is on.
- Profile: name, picture, email, language, time zone, teams, Microsoft account linking (if shown), [saved website sign-ins](use-websites.md), leaving a team, account deletion and sign-out.

New teams start on Setup. Add Waka to Slack, [Microsoft Teams](channel-teams.md) or another chat app, connect a tool and invite teammates. Where the first two steps are required, admins see locks on Chat, Automations, Docs, Files and Skills and no personal chat apps until setup. Click Set up Waka in the sidebar for progress and credits. Hide it with × if setup is optional. See [Getting started](getting-started.md).

In New automation, choose When something happens for a [webhook](event-triggers.md). Ask in chat to watch apps, Slack or a [page](watch-pages.md). Filter by [System routines](proactive-updates.md) for Waka’s own checks.

## Availability and prerequisites

Console members see all pages. Teams-only members can sign in with Microsoft Teams, if shown; Slack-only members with Slack, an invitation or an invite link. Chat apps require setup, catalog services need the integration catalog and Billing must be enabled.

Switch or create teams (where allowed) from the top menu. Your picture below opens credits when enabled, Profile, language and Sign out.

## How to use it

- Profile → Avatar: upload or replace a PNG, JPEG, WebP or GIF up to 10 MB and 40 million pixels. Waka makes a small centered square from the first frame. Remove restores your initial. Teammates see it in the signed-in web app. See [Data and privacy](data-and-privacy.md).
- Chat apps: everyone connects and disconnects only their own accounts. Only admins connect Slack. **Manage** has settings and Disconnect.
- In Chat apps, a Waka admin who is a Microsoft Teams or Global admin can connect one organization and download the [Teams pilot](channel-teams.md) package. Configure the bot. Install or update asks consent for message access. Install or update the personal app for private files. Admins manage shared files, auto-join (on by default), Teams access and channel models.
- Automations: everyone manages their own personal ones and can pause a scheduled team one. Other changes to a team automation need its creator or an admin.
- Integrations: everyone can add accounts, share them with teammates or the team, and manage their own. Only admins manage custom APIs, MCP servers and all team accounts.
- Docs: creators and admins can rename, delete or change access.
- Skills: only admins add, edit, delete or turn skills on or off, and publish [submitted ones](skill-submissions.md).
- In Team, choose a [personal model](model-selection.md) if unlocked. Only admins change shared settings, transfer admin or delete the team.
- Members: everyone sees the list. Only admins invite or remove people, manage invites and links, change roles and turn on [cover](proactive-updates.md) or [websites](use-websites.md).
- Billing: everyone sees balance and plan and can ask admins for credits. Only admins change plans, buy credits, set automatic top-ups and see invoices. Usage shows yours, and for admins the team's.
- Profile → Personal context: edit private notes for requests in this team. Internal channels get style guidance, never private details. Teammates and admins can’t see the notes. With billing on, Usage shows your activity. [Change settings in chat](change-settings-in-chat.md) too.

## Limits and boundaries

- Web chat takes text and files up to 100 MB each. Voice recordings are transcribed only in WhatsApp.
- You see only the current team.
- Your operator sets up WhatsApp, Telegram, iMessage and the Slack app outside the console. Unconfigured apps say "Not available yet — ask your admin".
- Deleting a team from the Team page or deleting your account from Profile is immediate and permanent and requires secondary verification; see [Data and privacy](data-and-privacy.md).

## Common misconceptions

- Admins have the same pages with extra controls.
- Waka replies in the language of your latest message. If it has none (like an emoji), Waka keeps the chat's. So do reminders and other automations that continue a chat. Team ones and those run separately (except scripts) use the team reply language, or their own if none is set. Fixed Slack messages and new chats with no clear language use the team's, then yours.
