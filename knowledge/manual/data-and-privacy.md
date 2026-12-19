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

Each team has a shared space and each member a private one.

Private to you:

- Your chats and pending approvals. Everyone in a Slack channel sees posts and replies. In shared rooms, check if replies need DM review or post automatically.
- Your private files, connected accounts, scheduled tasks and personal memory. Waka uses personal memory only in one-to-one chats.

Shared with your team:

- Team files, skills, connected accounts, scheduled tasks and memory. Waka can read team memory in every internal chat.
- Every Doc starts team-only, including during Slack review. Anyone with the link can read it after the creator or an admin makes it public, including via the approval button in Slack.
- The Members page: each member's name, email, role, join date and whether they linked WhatsApp, Telegram or iMessage (yes or no only, never the number or username).
- In verified internal chats, the [directory](team-members-and-roles.md) can show colleagues’ names, emails and Slack IDs, including full Slack workspace members who haven’t joined Waka.

## Availability and prerequisites

These rules apply across chat apps. Files and memory need storage.

See the Privacy Policy at openwaka.com. If you self-host, your admin manages data under your organization’s privacy notice. External analytics and telemetry exports default to off.

Ad measurement is optional. With consent, Waka can link sign-up, new subscriptions and manual top-ups to a Google ad click for up to 90 days.

## How to use it

- Keep something private: ask Waka to save it in your private files or personal memory, or connect a private account on the Integrations page.
- Share something: ask Waka to save it in the team files or team memory, publish it as a Doc, or have an admin add a team account.
- Forget a memory: "Forget my report format." Removing it in one chat removes it everywhere that memory applies.
- Remove other things: cancel scheduled tasks, delete Docs you created (admins can delete any Doc), disconnect private accounts on Integrations or from chat (with your confirmation), and unlink WhatsApp, Telegram or iMessage on Chat apps.
- Leave a team on Profile. An admin can also remove you from Members. Either way, your WhatsApp, Telegram and iMessage links for that team are removed.
- Delete a team (admins only): on the Team page, choose Delete team, type the team's name, and complete secondary verification. This uninstalls any connected Slack app and cleans up Slack-only members exclusive to that team.
- Delete your account: on Profile, choose Delete account, review the impact summary, and complete secondary verification. Kept teams delete your private chats, files, memory, tasks, connections, pending Slack reviews and unchanged draft Docs. Other shared Docs, skills, and group chats remain with your authorship anonymized. Teams where you are the only console member (solo teams, or sole admin with only Slack-only members) are deleted with your account.
- Deletion is immediate and permanent. Secondary verification uses a 6-digit email code when email is set up (except WhatsApp-only accounts), your password when email is not set up and you have one, or signing in within the last 15 minutes otherwise (for account deletion, this third mode also requires typing DELETE).

## Limits and boundaries

- After removal, exit, or account deletion, teams keep your lowercase email to block Slack auto-join until readmission or team deletion.
- If your account received starter credits, Waka keeps an irreversible marker of your verified email or sign-in after account deletion, only to stop repeat starter-credit claims, not the email or sign-in ID itself.
- Even admins cannot open your private files, accounts, memory or chats.
- Use DMs for private requests. Waka can read earlier Slack channel messages and threads for context. History never grants approval.
- The AI sees Slack sender names. It sees profile emails only in one-to-one DMs and verified internal chats.
- Slack channels never use personal memory. Enabled [Slack Connect channels](channel-slack.md) can use team resources, including reading and updating team memory.
- Scheduled team tasks run as the team and never access personal files or accounts.
- Keep private details out of team memory.
- Unlinking or moving a WhatsApp account or iMessage number deletes its stored chat history. Disconnecting Slack deletes stored Slack workspace access.
- [Teams](channel-teams.md) logs org ID, installer and date. Direct reads need org-wide consent. DM files aren’t auto-saved. Uploads go to your inbox, accepted files to OneDrive. Sign in to download. Unlink or delete the team to clear links, excerpts and follow-ups. Uninstall in Teams.
- Sole admins with other console members must promote another admin or delete the team before deleting their account.
- Deleting a team (or an account that deletes a solo team) is blocked while a pending or active Stripe subscription (including cancel-at-period-end) or unpaid Pix upgrade invoice exists; cancel on Billing first. If Stripe is unreachable, try again later. Confirmed deletion expires open Checkout sessions and voids unpaid top-up invoices before rechecking subscriptions.
- Waka cannot erase messages sent to Slack, WhatsApp, Telegram or iMessage, or telemetry sent to external services.
- Do not send passwords in chat. Connect accounts on Integrations or via private chat links; Waka never saves passwords to memory.

## Common misconceptions

- "An admin can see everything." No. Admin rights cover team settings and shared resources only.
- "My web chat is visible to my team." No. Each member's conversation is private; only what is saved to the team space, team memory or a Doc is shared.
- "Leaving a team deletes what I put in the team files." No. Shared files and Docs stay with the team.
- "Data from one team can show up in another." No. Each team has its own files, memory, skills, connections and conversations, even if you belong to several teams.
