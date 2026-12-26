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

In [Slack](channel-slack.md) channels and group DMs, teammates share thread history and tool results by default. Cards are visible but only requesters approve. Cross-posts include your name if available. Muting keeps history. If you DM someone a question from a channel thread, Waka keeps it, both names and the thread’s location for up to 30 days, or until answered. They approve the answer.

Private, even from admins:

- Direct chats and your [Activity](activity.md) page. If you leave, admins can read and [take over](slack-goals.md) your unfinished web goals.
- Slack listeners, private automations, files and memory. Only direct chats use personal memory.
- Accounts you have not [shared](connected-accounts.md).
- Requests [waiting for credits](top-ups.md), up to 24 hours. Others see only how many.

Shared with your team:

- Webhooks, team automations, files, skills, ad, social and other accounts, memory, instructions, brand kit.
- Docs default to team access. Waka notes for 30 days when one was last opened, never by whom, and for 14 days who asked for access and the answer. Restricted Docs are for the creator, admins and selected teammates. Public links, including approved Slack drafts, let anyone read.
- [Sites](sites.md) show approved fields from an account. In [sites with sign-in](sites-with-sign-in.md), teammates with access see all data, clients only their own.
- Members lists names, emails, roles, join dates and WhatsApp/Telegram/iMessage link status (never numbers or usernames).
- The [directory](team-members-and-roles.md) shows names, emails and Slack IDs in verified internal chats and automations, including Slack members outside Waka. Teams shows only names and emails of people in rooms you share.

## Availability and prerequisites

Files and memory need storage.

See openwaka.com’s Privacy Policy. Self-hosting admins manage data under their own notice. Analytics and telemetry exports default to off.

Product analytics measures team usage, approvals, delivery and billing. Events carry categories, counts and timings, never chat text, filenames or credentials.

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
- To stop repeat starter credits, Waka keeps an irreversible marker, never the original, of each email, sign-in, Slack workspace, Teams organization or chat account that earned them, even after removal.
- Public Slack channel history may appear in other internal chats or scheduled reports. Private and shared channel history stays there or in your DM. It never grants approval.
- The AI sees Slack sender names. Member emails appear only in directory lookups; admin emails also for help, permission or admin-contact questions.
- Enabled [Slack Connect channels](channel-slack.md) can use team resources and read or update team memory.
- Team automations run as the team, never with personal files or accounts.
- [System routines](proactive-updates.md) read only scheduled team automations, team Docs and joined public Slack channels. Cover also reads the private channel it answers in.
- Internal chats read team memory. Keep private details out.
- Disconnecting or moving WhatsApp or iMessage deletes its chat history. Disconnecting Slack deletes access now and [its data](channel-slack.md) within 14 business days.
- [Teams](channel-teams.md) records org, installer and date. Waka checks channel members in its team. Direct file reads need org-wide consent. DM files aren’t auto-saved. Uploads go to your inbox, accepted files to OneDrive. Downloads need sign-in; external drafts need private review. Disconnecting or deleting clears links, access lists, excerpts and follow-ups. Uninstall in Teams.
- Sole admins with other console members must promote another admin or delete the team first.
- Deleting a team (or an account that deletes a solo team) is blocked by a pending or active Stripe subscription (even one set to end) or an unpaid Pix upgrade invoice. Cancel on Billing first. If Stripe is down, retry later. Deletion cancels open checkouts and top-up invoices.
- Waka can’t erase messages sent to chat apps, or external telemetry.
- Use Integrations or private links. Never send passwords in chat. Waka keeps [API](custom-integrations.md) credentials encrypted, outside memory. [Website sign-ins](use-websites.md) are kept only if you choose.

## Common misconceptions

- "An admin can see everything." No. Only team settings, shared resources and goals of people who left.
- "Leaving a team deletes what I put in the team files." No. They stay.
