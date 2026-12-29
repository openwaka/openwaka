---
id: data-and-privacy
title: Data and privacy
summary: What teammates and admins can see in Waka, how teams and personal spaces stay apart, self-hosted telemetry defaults, and how to delete your account or a team.
category: team-and-security
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/auth-and-teams.md
---

## What it does

In [Slack](channel-slack.md) rooms, teammates share history and results. Only requesters approve cards. Cross-posts name senders; muting keeps history. Relayed DM questions keep both names and the source thread until answered or 30 days. Recipients decide to send answers.

Private, even from admins:

- Department, until you [share an account with it](department-accounts.md). See Profile. Deleted with your membership. Analytics never gets it.
- Direct chats and your [Activity](activity.md) page. If you leave, admins can read and [take over](slack-goals.md) your unfinished web goals.
- Slack listeners, private automations, files and memory. Only direct chats use personal memory.
- Accounts you have not [shared](connected-accounts.md).
- Requests [waiting for credits](top-ups.md), up to 24 hours. Others see counts only.

Shared with your team:

- Your picture in your teams' web app, stored as a small square without metadata. Provider pictures are ignored; public Docs and invitations keep initials. Remove it in Profile or delete your account. Chat app pictures stay unchanged.
- Webhooks, team automations, files, skills, ad, social and other accounts, memory, instructions, brand kit.
- Docs default to team access. Waka notes for 30 days when one was last opened, never by whom, and for 14 days who asked for access and the answer. Restricted Docs are for the creator, admins and selected teammates. Public links, including approved Slack drafts, let anyone read.
- [Sites](sites.md) show approved fields from an account. In [sites with sign-in](sites-with-sign-in.md), teammates with access see all data, clients only their own.
- Members lists names, emails, roles, join dates and WhatsApp/Telegram/iMessage link status (never numbers or usernames).
- The [directory](team-members-and-roles.md) lists names, emails and Slack IDs in verified internal chats and automations, including non-Waka Slack members. Teams lists only names and emails from shared rooms.

## Availability and prerequisites

See the operator's privacy notice and [application retention](early-access.md). Files need storage. Self-hosted telemetry defaults to off.

Analytics measures usage, approvals, delivery and billing with categories, counts and timings, never chat text, filenames or credentials.

With consent, Waka links sign-up, new subscriptions and manual top-ups to Google or Meta ad clicks for up to 90 days.

## How to use it

- Use private files, personal memory or private accounts in Integrations.
- Share files, memory, Docs or an account. Its users see what you see there, such as in [SharePoint](sharepoint.md).
- “Forget my report format” removes that memory everywhere.
- Cancel or delete automations, your Docs and site data (admins can delete any). Disconnect accounts in Integrations or chat, and WhatsApp, Telegram or iMessage in Chat apps or private chat.
- Leave in Profile; admins remove members in Members. Both delete that team's WhatsApp, Telegram and iMessage links.
- Admins delete a team in Team → Delete team, type its name and verify. This uninstalls Slack and removes its exclusive Slack-only accounts.
- Profile → Delete account: review and verify. Kept teams erase your private chats, files, memory, automations, connections, pending Slack reviews and unchanged draft Docs. Shared Docs, skills and group chats remain anonymized. Teams without another console member are deleted.
- Deletion is immediate and permanent. Verify by email code (except WhatsApp-only accounts), password if set without email, or sign-in within 15 minutes (plus DELETE for accounts).

## Limits and boundaries

- After removal, exit or account deletion, teams keep your lowercase email, blocking Slack auto-join until readmission or team deletion.
- Starter checks use irreversible markers only. IP checks last 24 hours. Email, company email domain, login, workspace, Teams and chat account markers survive deletion to stop repeat claims.
- Public Slack history may enter internal chats or reports. Private and shared history stays there or in your DM. History cannot approve actions.
- The AI sees Slack sender names. Member emails appear only in directory lookups; admin emails also for help, permission or admin-contact questions.
- Enabled [Slack Connect channels](channel-slack.md) can use team resources and read or update team memory.
- Team automations run as the team, never with personal files or accounts.
- [System routines](proactive-updates.md) read only scheduled team automations, team Docs and joined public Slack channels. Cover also reads the private channel it answers in.
- Internal chats read team memory. Keep private details out.
- Disconnecting or moving WhatsApp or iMessage deletes its chat history. Disconnecting Slack deletes access now and [its data](channel-slack.md) within 14 business days.
- [Teams](channel-teams.md) records org, installer and date. Waka checks channel members in its team. Direct file reads need org-wide consent. DM files aren’t auto-saved. Uploads go to your inbox, accepted files to OneDrive. Downloads need sign-in; external drafts need private review. Disconnecting or deleting clears links, access lists, excerpts and follow-ups. Uninstall in Teams.
- Sole admins with other console members must promote another admin or delete the team first.
- Pending or active Stripe subscriptions (even set to end) and unpaid Pix upgrades block team deletion, including through account deletion. Cancel on Billing first; retry if Stripe is down. Deletion cancels open checkouts and top-up invoices.
- Waka can’t erase chat app messages or external telemetry.
- Use Integrations or private links. Never send passwords in chat. Waka keeps [API](custom-integrations.md) credentials encrypted, outside memory. [Website sign-ins](use-websites.md) are kept only if you choose.

## Common misconceptions

- "Admins see everything." Only team settings, shared resources and departed members' goals.
- "Leaving deletes team files." They stay.
