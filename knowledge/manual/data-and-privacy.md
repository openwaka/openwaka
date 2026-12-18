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

In [Slack](channel-slack.md) channels and group DMs, teammates share thread history and tool results by default. Cards are visible but only requesters approve. Cross-posts include your name if available. Muting keeps history. DM relays need approval.

Private to you, even from admins:

- Your one-to-one chat history.
- Slack listeners, files, tasks and personal memory. Only one-to-one chats use personal memory.
- Accounts you have not [shared](connected-accounts.md).

Shared with your team:

- Team webhooks, files, skills, connected and ad accounts, tasks, memory, workspace instructions and brand kit.
- Docs default to team access. Restricted Docs are for the creator, admins and selected teammates. Public links, including approved Slack drafts, let anyone read.
- [Sites](sites.md) show their readers approved fields from a connected account.
- Members lists names, emails, roles, join dates and WhatsApp/Telegram/iMessage link status (never numbers or usernames).
- The [directory](team-members-and-roles.md) shows names, emails and Slack IDs in verified internal chats and tasks, including full Slack members outside Waka. Teams shows only room participants’ names and available emails.

## Availability and prerequisites

Applies across chats. Files and memory need storage.

See openwaka.com’s Privacy Policy. Self-hosting admins manage data under their own notice. Analytics and telemetry exports default to off.

Product analytics measures team usage, approvals, delivery and billing separately from tracing. Events carry categories, counts and timings, never chat text, filenames or credentials. Approval counts reflect choices even if delivery fails. Save confirmations can state the audience without quoting sensitive notes.

Ad measurement is optional. With consent, Waka can link sign-up, new subscriptions and manual top-ups to a Google or Meta ad click for up to 90 days.

## How to use it

- Use private files, personal memory or a private account on Integrations.
- Share files, memory, Docs or an account.
- “Forget my report format” removes that memory everywhere.
- Cancel scheduled tasks, delete Docs you created (admins can delete any Doc), disconnect your accounts on Integrations or from chat (after you confirm), and unlink WhatsApp, Telegram or iMessage on Chat apps.
- Leave a team on Profile. An admin can remove you from Members. Either way, your WhatsApp, Telegram and iMessage links for that team are removed.
- To delete a team, an admin chooses Delete team on the Team page, types its name and verifies. This uninstalls Slack and removes Slack-only accounts exclusive to that team.
- On Profile, choose Delete account, review the impact and verify. Kept teams erase your private chats, files, memory, tasks, connections, pending Slack reviews and unchanged draft Docs. Shared Docs, skills and group chats remain, anonymized. Teams where you are the only console member are deleted.
- Deletion is immediate and permanent. Verify with a 6-digit email code (except WhatsApp-only accounts), your password if set without email, or a sign-in within 15 minutes (plus typing DELETE for accounts).

## Limits and boundaries

- After removal, exit, or account deletion, teams keep your lowercase email to block Slack auto-join until readmission or team deletion.
- If you received starter credits, Waka keeps an irreversible marker of your verified email or sign-in after account deletion, not the email or sign-in ID itself, only to stop repeat claims.
- Public Slack channel history may appear in other internal chats or scheduled reports. Private and shared channel history stays there or in your DM. It never grants approval.
- The AI sees Slack sender names. Member emails appear only in directory lookups; admin emails also appear for help, permission or admin-contact questions.
- Slack channels never use personal memory. Enabled [Slack Connect channels](channel-slack.md) can use team resources, including reading and updating team memory.
- Scheduled team tasks run as the team, never with personal files or accounts.
- [System routines](proactive-updates.md) read only team tasks, team Docs and joined public Slack channels. Cover also reads the private channel it answers in.
- Internal chats read team memory. Keep private details out.
- Unlinking or moving a WhatsApp account or iMessage number deletes its chat history. Disconnecting Slack deletes access now and [its data](channel-slack.md) within 14 business days.
- [Teams](channel-teams.md) records org, installer and date. Waka checks channel members in its team. Direct file reads need org-wide consent. DM files aren’t auto-saved. Uploads go to your inbox, accepted files to OneDrive. Downloads require sign-in; external drafts need private review. Unlinking or deleting clears links, excerpts and follow-ups. Uninstall in Teams.
- Sole admins with other console members must promote another admin or delete the team first.
- Deleting a team (or an account that deletes a solo team) is blocked while a pending or active Stripe subscription (including cancel-at-period-end) or unpaid Pix upgrade invoice exists; cancel on Billing first. If Stripe is unreachable, retry later. Confirmed deletion also cancels open checkouts and unpaid top-up invoices.
- Waka cannot erase messages sent to Slack, WhatsApp, Telegram or iMessage, or external telemetry.
- Use Integrations or private links. Never send passwords in chat. Waka keeps [API](custom-integrations.md) credentials encrypted, outside memory. In the [pilot](use-websites.md), website sign-ins are kept only if you choose.

## Common misconceptions

- "An admin can see everything." No. Admin rights cover team settings and shared resources only.
- "My web chat is visible to my team." No. Chats are private. Team files, memory and Docs are shared.
- "Leaving a team deletes what I put in the team files." No. They stay with the team.
- "Data from one team can show up in another." No. Each team has its own files, memory, chats and connections.
