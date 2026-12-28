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

In [Slack](channel-slack.md) rooms, teammates share thread history and results. Only requesters approve cards. Cross-posts include names; muting keeps history. Relayed DM questions retain both names and the source thread until answered or 30 days. The recipient decides to send the answer.

Private, even from admins:

- Direct chats and your [Activity](activity.md) page. If you leave, admins can read and [take over](slack-goals.md) your unfinished web goals.
- Slack listeners, private automations, files and memory. Only direct chats use personal memory.
- Accounts you have not [shared](connected-accounts.md).
- Requests [waiting for credits](top-ups.md), up to 24 hours. Others see only how many.

Shared with your team:

- Your picture in your teams' web app. Waka stores a small square without metadata. Provider pictures are ignored; public Docs and invitations keep initials. Remove it in Profile or delete your account. Chat app pictures stay unchanged.
- Webhooks, team automations, files, skills, ad, social and other accounts, memory, instructions, brand kit.
- Docs default to team access. Waka notes for 30 days when one was last opened, never by whom, and for 14 days who asked for access and the answer. Restricted Docs are for the creator, admins and selected teammates. Public links, including approved Slack drafts, let anyone read.
- [Sites](sites.md) show approved fields from an account. In [sites with sign-in](sites-with-sign-in.md), teammates with access see all data, clients only their own.
- Members lists names, emails, roles, join dates and WhatsApp/Telegram/iMessage link status (never numbers or usernames).
- The [directory](team-members-and-roles.md) shows names, emails and Slack IDs in verified internal chats and automations, also Slack members outside Waka. Teams shows only names and emails from rooms you share.

## Availability and prerequisites

Files and memory need storage.

See openwaka.com’s Privacy Policy or your operator's notice. Self-hosted analytics and telemetry exports default to off.

Product analytics measures usage, approvals, delivery and billing. Events carry categories, counts and timings, never chat text, filenames or credentials.

With consent, Waka can link sign-up, new subscriptions and manual top-ups to a Google or Meta ad click for up to 90 days.

## How to use it

- Use private files, personal memory or a private account on Integrations.
- Share files, memory, Docs or an account. Its users see what you see there, such as in [SharePoint](sharepoint.md).
- “Forget my report format” removes that memory everywhere.
- Cancel or delete automations, your Docs and site data (admins can delete any). Disconnect accounts in Integrations or chat, and WhatsApp, Telegram or iMessage in Chat apps or private chat.
- Leave a team on Profile. An admin can remove you on Members. Both remove your WhatsApp, Telegram and iMessage links for it.
- To delete a team, an admin chooses Delete team on Team, types its name and verifies. This uninstalls Slack and removes Slack-only accounts exclusive to that team.
- On Profile, choose Delete account, review the impact and verify. Kept teams erase your private chats, files, memory, automations, connections, pending Slack reviews and unchanged draft Docs. Shared Docs, skills and group chats remain, anonymized. Teams with no other console member are deleted.
- Deletion is immediate and permanent. Verify with a 6-digit email code (except WhatsApp-only accounts), your password if set without email, or a sign-in within 15 minutes (plus DELETE for accounts).

## Limits and boundaries

- After removal, exit or account deletion, teams keep your lowercase email to block Slack auto-join until readmission or team deletion.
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
- Waka can’t erase messages sent to chat apps, or external telemetry.
- Use Integrations or private links. Never send passwords in chat. Waka keeps [API](custom-integrations.md) credentials encrypted, outside memory. [Website sign-ins](use-websites.md) are kept only if you choose.

## Common misconceptions

- "Admins see everything." Only team settings, shared resources and departed members' goals.
- "Leaving deletes team files." They stay.
