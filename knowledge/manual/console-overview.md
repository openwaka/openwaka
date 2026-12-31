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

Use the sidebar for work and the gear at its bottom for Settings.

Main pages:

- [Chat](web-chat.md): your private chats with Waka in this team, under **Recent** and **Archived**.
- [Activity](activity.md): your approvals, failed scheduled automations and more.
- [Goals](slack-goals.md): ongoing work toward a result.
- Chat apps: connect your own WhatsApp, Telegram or iMessage, [email Waka](channel-email.md) and open the team's Slack or Teams.
- [Automations](scheduled-tasks.md): your and team automations in a list, scheduled ones in a calendar. New automation offers [templates](automation-templates.md) or your own. Edit, duplicate, pause, resume or cancel scheduled ones; pause, resume or delete event ones.
- Integrations: accounts, custom APIs and MCP servers. Members connect ad and social accounts here or in chat, and admins disconnect them; see [Ad campaigns](ad-campaigns.md) and [Social media posts](social-media.md).
- Docs: search, open, download or share published Docs, [sites](sites.md) and [sites with sign-in](sites-with-sign-in.md).
- [Files](files-and-code.md): download attachments and finished files. **Team files** is for all members; **Only you** is private. Ask Waka for other files.
- Skills: browse, download and connect accounts for skills. Admins see recent usage. My preferences: your memories and profile notes.

Settings pages:

- Team: team name and avatar, Waka's name, reply language, time zone, [style, instructions and brand kit](personalization-and-brand-kit.md).
- Members: everyone's role, join date and linked chat apps.
- Billing: the team's credits, plan and [stopped requests](top-ups.md), if billing is on.
- Profile: name, picture, email, department, language, time zone, appearance, teams, Microsoft linking (if shown), [website sign-ins](use-websites.md), [signed-in devices](signed-in-devices.md), team exit, account deletion and sign-out.

New teams start on Setup; approved applicants start in Chat. When setup is required, admins must connect a chat app and tool to unlock work pages. Sidebar → Set up Waka shows progress and credits; × hides it if optional. See [Getting started](getting-started.md).

In New automation, choose Webhook for a [webhook](event-triggers.md). Ask in chat to watch apps, Slack or a [page](watch-pages.md). Filter by [System routines](proactive-updates.md) for Waka’s own checks.

## Availability and prerequisites

Console members see all pages. Teams-only members can use Continue with Microsoft Teams, if shown; Slack-only members join with Continue with Slack or an invitation/link. Chat apps need setup, catalog services need the integration catalog, and Billing needs enabling.

Switch or create teams from the top menu, subject to [early access](early-access.md). Your picture opens credits, Profile, language and Sign out.

## How to use it

- Profile → Department: choose yours for this team; it saves at once. Only you can read or change it, also in one-to-one chat. It changes no access or sharing.
- Profile → Avatar: upload or replace a PNG, JPEG, WebP or GIF up to 10 MB and 40 million pixels. Waka makes a small centered square from the first frame. Teammates see it in the signed-in web app.
- Profile → Appearance: light or dark theme, or your device's; font; a narrow, wide or icons-only sidebar; chat width. Phones offer theme and font. For this browser only.
- Chat apps: everyone connects and disconnects only their own accounts. Only admins connect Slack. **Manage** has settings and Disconnect.
- In Chat apps, a Waka admin who is a Microsoft Teams or Global admin can connect one organization and download the [Teams](channel-teams.md) package. Self-hosting requires bot setup. Install or update asks consent for message access. Install or update the personal app for private files. Admins manage shared files, auto-join (on by default), Teams access and channel models.
- Automations: everyone manages their own personal ones and can pause a scheduled team one. Other changes to a team automation need its creator or an admin.
- Integrations: everyone adds, shares and manages their own accounts, plus personal custom APIs and MCP servers when allowed in Members → Settings. Only admins manage team APIs, team MCP servers and team accounts.
- Docs: creators and admins can rename, delete or change access.
- Skills: only admins add, edit, delete or turn skills on or off, and publish [submitted ones](skill-submissions.md).
- In Team, choose a [personal model](model-selection.md) if unlocked. Only admins change shared settings, transfer admin or delete the team.
- Members: everyone sees the list. Only admins manage people, invites, links, roles, [cover](proactive-updates.md) and [websites](use-websites.md).
- Billing: everyone sees balance and plan and can ask admins for credits. Only admins change plans, buy credits, set automatic top-ups and see invoices. Usage shows yours, and for admins the team's.
- Profile → Personal context: private notes for your requests in this team (invisible to teammates and admins). Also [change settings in chat](change-settings-in-chat.md).

## Limits and boundaries

- **Help and feedback**, if shown, opens the official Slack community.
- Web chat takes text and files up to 100 MB each. Use [chat apps](files-and-code.md) for voice notes.
- You see this team only.
- Your operator configures WhatsApp, Telegram, iMessage and Slack outside the console. Unconfigured apps say "Not available yet — ask your admin".
- Deleting a team (in Team) or your account (in Profile) is immediate, permanent and needs verification; see [Data and privacy](data-and-privacy.md).

## Common misconceptions

- Admins see the same pages with more controls.
- Waka follows your message or chat language. Tasks use the language you request, else the chat's for continuations and the instructions' for separate runs. Team runs prefer the team's setting. Scripts send text unchanged. Fixed Slack messages and new chats with no clear language use the team's setting, then yours.
