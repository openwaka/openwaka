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

Use the sidebar for work and Settings below (on phones, the gear by your name).

Main pages:

- Chat: your private web chat with Waka in this team.
- [Activity](activity.md): your approvals, failed scheduled automations and more.
- [Goals](slack-goals.md): ongoing work toward a result.
- Chat apps: connect your own WhatsApp, Telegram or iMessage, [email Waka](channel-email.md) and open the team's Slack or Teams.
- [Automations](scheduled-tasks.md): your and team automations in a list, scheduled ones in a calendar. New automation offers [templates](automation-templates.md) or your own. Edit, duplicate, pause, resume or cancel scheduled ones; pause, resume or delete event ones.
- Integrations: accounts, custom APIs and MCP servers. Admins connect ad and social accounts here or in chat; see [Ad campaigns](ad-campaigns.md) and [Social media posts](social-media.md).
- Docs: search, open, download or share published Docs, [sites](sites.md) and [sites with sign-in](sites-with-sign-in.md).
- [Files](files-and-code.md): download attachments and finished files. **Team files** is for all members; **Only you** is private. Ask Waka for other files.
- Skills: browse and download skills. Admins see recent usage. My preferences: your memories and profile notes.

Settings pages:

- Team: team name and avatar, Waka's name, reply language, time zone, [style, instructions and brand kit](personalization-and-brand-kit.md).
- Members: everyone's role, join date and linked chat apps.
- Billing: the team's credits, plan and [stopped requests](top-ups.md), if billing is on.
- Profile: name, picture, email, department, language, time zone, appearance, teams, Microsoft linking (if shown), [website sign-ins](use-websites.md), team exit, account deletion and sign-out.

New teams start on Setup; approved applicants start in Chat. When setup is required, admins must connect a chat app and tool to unlock work pages. Sidebar → Set up Waka shows progress and credits; × hides it if optional. See [Getting started](getting-started.md).

In New automation, choose Webhook for a [webhook](event-triggers.md). Ask in chat to watch apps, Slack or a [page](watch-pages.md). Filter by [System routines](proactive-updates.md) for Waka’s own checks.

## Availability and prerequisites

Console members see all pages. Teams-only members can use Continue with Microsoft Teams, if shown; Slack-only members join with Continue with Slack or an invitation/link. Chat apps need setup, catalog services need the integration catalog, and Billing needs enabling.

Switch or create teams from the top menu, subject to [early access](early-access.md). Your picture opens credits, Profile, language and Sign out.

## How to use it

- Profile → Department: choose yours for this team; it saves at once. Only you can read or change it, also in one-to-one chat. It changes no access or sharing.
- Profile → Avatar: upload or replace a PNG, JPEG, WebP or GIF up to 10 MB and 40 million pixels. Waka makes a small centered square from the first frame. Teammates see it in the signed-in web app.
- Profile → Appearance: light or dark theme, or your device's; font; sidebar names; chat width. Phones offer theme and font. For this browser only.
- Chat apps: everyone connects and disconnects only their own accounts. Only admins connect Slack. **Manage** has settings and Disconnect.
- In Chat apps, a Waka admin who is a Microsoft Teams or Global admin can connect one organization and download the [Teams pilot](channel-teams.md) package. Configure the bot. Install or update asks consent for message access. Install or update the personal app for private files. Admins manage shared files, auto-join (on by default), Teams access and channel models.
- Automations: everyone manages their own personal ones and can pause a scheduled team one. Other changes to a team automation need its creator or an admin.
- Integrations: everyone can add accounts, share them with teammates or the team, and manage their own. Only admins manage custom APIs, MCP servers and all team accounts.
- Docs: creators and admins can rename, delete or change access.
- Skills: only admins add, edit, delete or turn skills on or off, and publish [submitted ones](skill-submissions.md).
- In Team, choose a [personal model](model-selection.md) if unlocked. Only admins change shared settings, transfer admin or delete the team.
- Members: everyone sees the list. Only admins invite or remove people, manage invites and links, change roles and turn on [cover](proactive-updates.md) or [websites](use-websites.md).
- Billing: everyone sees balance and plan and can ask admins for credits. Only admins change plans, buy credits, set automatic top-ups and see invoices. Usage shows yours, and for admins the team's.
- Profile → Personal context: private notes for your requests in this team. Internal channels use their style, not private details; teammates and admins can’t view them. Also [change settings in chat](change-settings-in-chat.md).

On a narrow screen, long tabs in Billing Usage and Members can wrap to keep their full labels in view.

## Limits and boundaries

- **Help and feedback**, if shown, opens the official Slack community.
- Web chat takes text and files up to 100 MB each. Voice recordings are transcribed only in WhatsApp.
- You see this team only.
- Your operator sets up WhatsApp, Telegram, iMessage and the Slack app outside the console. Unconfigured apps say "Not available yet — ask your admin".
- Deleting a team (in Team) or your account (in Profile) is immediate, permanent and needs verification; see [Data and privacy](data-and-privacy.md).

## Common misconceptions

- Admins see the same pages with more controls.
- Waka replies in the language of your latest message. If it has none (like an emoji), Waka keeps the chat's. So do reminders and other automations that continue a chat. Team ones and those run separately (except scripts) use the team reply language, or their own if none is set. Fixed Slack messages and new chats with no clear language use the team's, then yours.
