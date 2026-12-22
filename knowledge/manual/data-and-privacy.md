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
- Slack listeners, files, accounts, tasks and personal memory. Only one-to-one chats use personal memory.

Shared with your team:

- Team webhooks, files, skills, accounts, tasks, memory, workspace instructions and brand kit.
- Docs start team-only, even during Slack review. Once the creator or an admin shares a Doc publicly, including by Slack approval, anyone with the link can read it.
- Members lists names, emails, roles, join dates and link status for WhatsApp, Telegram and iMessage, never numbers or usernames.
- The [directory](team-members-and-roles.md) shows names, emails and Slack IDs in verified internal chats and tasks, including full Slack members outside Waka. Teams shows only room participants’ names and available emails.

## Availability and prerequisites

Applies across chats. Files and memory require storage.

See openwaka.com’s Privacy Policy. Self-hosting admins manage data under their own notice. Analytics and telemetry exports default to off.

Product analytics measures team usage, approvals, delivery and billing separately from tracing. Events carry categories, counts and timings, never chat text, filenames or credentials. Approval counts reflect choices even if delivery fails. Save confirmations can state the audience without quoting sensitive notes.

Ad measurement is optional. With consent, Waka can link sign-up, new subscriptions and manual top-ups to a Google or Meta ad click for up to 90 days.

## How to use it

- Use private files, personal memory or a private account on Integrations.
- Share team files, memory or Docs, or ask an admin to add a team account.
- “Forget my report format” removes that memory everywhere it applies.
- Remove other things: cancel scheduled tasks, delete Docs you created (admins can delete any Doc), disconnect private accounts on Integrations or from chat (with your confirmation), and unlink WhatsApp, Telegram or iMessage on Chat apps.
- Leave a team on Profile. An admin can also remove you from Members. Either way, your WhatsApp, Telegram and iMessage links for that team are removed.
- To delete a team, an admin chooses Delete team on the Team page, types its name and verifies. This uninstalls Slack and removes Slack-only accounts exclusive to that team.
- On Profile, choose Delete account, review the impact and verify. Kept teams erase your private chats, files, memory, tasks, connections, pending Slack reviews and unchanged draft Docs. Shared Docs, skills and group chats remain with anonymous authorship. Teams where you are the only console member are deleted.
- Deletion is immediate and permanent. Secondary verification uses a 6-digit email code when email is set up (except WhatsApp-only accounts), your password when email is not set up and you have one, or signing in within the last 15 minutes otherwise (for account deletion, this third mode also requires typing DELETE).

## Limits and boundaries

- After removal, exit, or account deletion, teams keep your lowercase email to block Slack auto-join until readmission or team deletion.
- If your account received starter credits, Waka keeps an irreversible marker of your verified email or sign-in after account deletion, only to stop repeat starter-credit claims, not the email or sign-in ID itself.
- Public Slack channel history may appear in another internal chat or scheduled report. Private and shared channel history stays there or in your DM. It never grants approval.
- The AI sees Slack sender names. It sees profile emails only in one-to-one DMs and verified internal chats.
- Slack channels never use personal memory. Enabled [Slack Connect channels](channel-slack.md) can use team resources, including reading and updating team memory.
- Scheduled team tasks run as the team and never access personal files or accounts.
- Internal chats read team memory. Keep private details out.
- Unlinking or moving a WhatsApp account or iMessage number deletes its stored chat history. Disconnecting Slack deletes stored Slack workspace access.
- [Teams](channel-teams.md) records org, installer and date. Waka checks channel members in the installed team. Direct file reads need org-wide consent. DM files aren’t auto-saved. Uploads go to your inbox, accepted files to OneDrive. Downloads require sign-in; external drafts need private review. Unlinking or deleting clears links, excerpts and follow-ups. Uninstall in Teams.
- Sole admins with other console members must promote another admin or delete the team before deleting their account.
- Deleting a team (or an account that deletes a solo team) is blocked while a pending or active Stripe subscription (including cancel-at-period-end) or unpaid Pix upgrade invoice exists; cancel on Billing first. If Stripe is unreachable, try again later. Confirmed deletion expires open Checkout sessions and voids unpaid top-up invoices before rechecking subscriptions.
- Waka cannot erase messages sent to Slack, WhatsApp, Telegram or iMessage, or telemetry sent to external services.
- Do not send passwords in chat. Connect accounts on Integrations or via private chat links; Waka never saves passwords to memory.

## Common misconceptions

- "An admin can see everything." No. Admin rights cover team settings and shared resources only.
- "My web chat is visible to my team." No. Each member's conversation is private; only what is saved to the team space, team memory or a Doc is shared.
- "Leaving a team deletes what I put in the team files." No. Shared files and Docs stay with the team.
- "Data from one team can show up in another." No. Each team has its own files, memory, skills, connections and conversations, even if you belong to several teams.
