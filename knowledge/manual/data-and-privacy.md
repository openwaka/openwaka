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

[Slack](channel-slack.md) rooms share history and results. Only requesters approve. Cross-posts name senders. Mutes keep history. DM relays retain both names and thread until answered or 30 days. Recipients decide whether to reply.

Even without mentions, Waka may save up to 20 top-level posts per joined Slack channel. Public internal channels add up to 20 replies (3 per thread, even old ones). Encrypted copies expire in 24h.

Private, even from admins:

- Department: read or clear in Profile or private chat. Deleted with membership, account or team. Analytics counts changes, never values.
- Direct chats and your [Activity](activity.md) page. If you leave, admins can read and [take over](slack-goals.md) your unfinished web goals.
- Slack listeners, private automations, files and memory. Only direct chats use personal memory.
- Accounts you have not [shared](connected-accounts.md).
- Requests [waiting for credits](top-ups.md), up to 24 hours. Others see counts only.

Shared with your team:

- Your square profile photo, no metadata or provider photos. Public Docs and invites use initials. Remove in Profile. Chat app photos stay.
- Webhooks, team automations, files, skills, ad, social and other accounts, memory, instructions, brand kit.
- Docs default to team access. Waka logs last open (no names) for 30 days and access requests, senders and decisions for 14 days. Restricted Docs allow creators, admins and selected teammates. Anyone can read public links, including approved Slack drafts.
- [Sites](sites.md) show approved fields from an account. In [sites with sign-in](sites-with-sign-in.md), teammates with access see all data, clients only their own.
- Members lists names, emails, roles, join dates and WhatsApp/Telegram/iMessage link status (never numbers or usernames).
- The [directory](team-members-and-roles.md) lists names, emails and Slack IDs in verified internal chats and automations, including non-Waka Slack members. Teams lists only names and emails from shared rooms.

## Availability and prerequisites

See the operator’s privacy notice and [application retention](early-access.md). Files need storage. Self-hosted telemetry defaults off.

Analytics tracks usage, approvals, delivery and billing by category, count and time. No chat text, filenames or credentials.

With consent, Waka links sign-up, new subscriptions and manual top-ups to Google or Meta ad clicks for up to 90 days.

## How to use it

- Use private files, personal memory or private accounts in Integrations.
- Share files, memory, Docs or an account. Its users see what you see there, such as in [SharePoint](sharepoint.md).
- “Forget my report format” clears that memory everywhere.
- Cancel or delete automations, your Docs and site data (admins: any). Disconnect accounts via Integrations or chat, WhatsApp, Telegram or iMessage via Chat apps or DM.
- Leave via Profile. Admins remove members via Members. Both clear that team’s WhatsApp, Telegram and iMessage links.
- Admins enter the team name and verify their identity. Waka uninstalls Slack and removes exclusive Slack-only accounts.
- Profile → Delete account. Can’t sign in? See **Delete account** on openwaka.com. Kept and former teams erase private chats, files, memory, automations, connections, open Slack reviews and unedited draft Docs. Team Docs, skills and group chats stay anonymized. Teams with no other console member go too.
- Deletion is immediate and final. Waka retries file and memory cleanup. Verify by email code (except WhatsApp-only accounts), password without email, or sign-in within 15 minutes (plus DELETE for accounts).

## Limits and boundaries

- After removal, exit or account deletion, teams keep your email, blocking Slack auto-join until readmission or team deletion.
- Starter checks use irreversible markers. IP checks last 24 hours. Email, company email domain, login, workspace, Teams and chat account markers survive deletion to stop repeat claims.
- Public Slack history may enter internal chats or reports. Private and shared history stays there or in your DM. History cannot approve actions.
- The AI sees Slack sender names. Member emails appear only in directory lookups; admin emails also for help, permission or contact questions.
- Enabled [Slack Connect channels](channel-slack.md) can use team resources and read or update team memory.
- Team automations run as the team, never with personal files or accounts.
- [Routines](proactive-updates.md) read only team schedules, team Docs and joined public Slack or Teams channels. Cover can read the private channel it answers in. Heartbeat uses web search.
- Internal chats read team memory. Keep private details out.
- Disconnecting or moving WhatsApp or iMessage deletes its chat history. Disconnecting Slack deletes access now, [its data](channel-slack.md) within 14 business days.
- [Teams](channel-teams.md) records org, installer and date. Waka checks channel members in its team. Direct file reads need org-wide consent. DM files aren’t auto-saved. Uploads go to your inbox, accepted files to OneDrive. Downloads need sign-in; external drafts need private review. Disconnecting or deleting clears links, access lists, excerpts and follow-ups. Uninstall in Teams.
- Sole admins with other console members must first promote one or delete the team.
- Pending or active Stripe subscriptions (even set to end) and unpaid Pix upgrades block team deletion, also via account deletion. Cancel on Billing first; retry if Stripe is down. Deletion cancels open checkouts and top-up invoices.
- Waka can’t erase chat app messages or external telemetry.
- Use Integrations or private links. Never send passwords in chat. Waka keeps [API](custom-integrations.md) credentials encrypted, outside memory. [Website sign-ins](use-websites.md) are kept only if you choose.

## Common misconceptions

- "Admins see everything." Only team settings, shared resources and departed members' goals.
- "Leaving deletes team files." They stay.
