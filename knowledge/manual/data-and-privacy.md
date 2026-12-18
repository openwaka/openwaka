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

Waka keeps a personal space for each member and a shared space for the team, and keeps each team apart from every other team.

Private to you (teammates and admins cannot open it):

- Private conversations and pending approvals. In Slack or Teams, others see posted replies. Check whether shared channels require private review.
- Your private files.
- Your private connected accounts.
- Your personal memory, which Waka uses only in your one-to-one chats.
- Your personal scheduled tasks.

Shared with the whole team:

- Team files, team skills and team connected accounts.
- Team memory, which Waka can read in every internal team chat.
- Team scheduled tasks.
- New Docs stay team-only until the creator or an admin shares them publicly, including by approving a Slack or Teams draft. Anyone with the link can then read them.
- The Members page: each member's name, email, role, join date and whether they linked WhatsApp, Telegram or iMessage (yes or no only, never the number or username).

## Availability and prerequisites

These rules apply in web chat, WhatsApp, Telegram, iMessage, Slack and Microsoft Teams. Keeping files and memory between sessions needs storage set up on your installation.

The hosted service at openwaka.com is covered by its Privacy Policy, linked from the site. If your organization runs its own installation, external analytics and telemetry exports are off by default until that installation's administrator configures them, and the administrator is responsible for your data under their own privacy notice.

## How to use it

- Keep something private: ask Waka to save it in your private files or personal memory, or connect a private account on the Integrations page.
- Share something: ask Waka to save it in the team files or team memory, publish it as a Doc, or have an admin add a team account.
- Forget a memory: "Forget my report format." Removing it in one chat removes it everywhere that memory applies.
- Remove other things: cancel scheduled tasks, delete Docs you created (admins can delete any Doc), disconnect private accounts on Integrations or from chat (with your confirmation), and unlink WhatsApp, Telegram or iMessage on Chat apps.
- Leave a team on Profile. An admin can also remove you from Members. Either way, your WhatsApp, Telegram and iMessage links for that team are removed.
- Admins can delete a team on **Team** by confirming its name and verifying their identity. Waka uninstalls Slack, disconnects Teams and removes Slack-only and Teams-only accounts exclusive to that team.
- To delete your account, review the impact on **Profile** and verify your identity. Teams with no other console member are deleted. Others remove your private chats, files, memory, tasks, connections, pending Slack and Teams reviews and unapproved Slack Docs. Other shared Docs, skills and group chats retain anonymous authorship.
- Deletion is immediate and permanent. Secondary verification uses a 6-digit email code when email is set up (except WhatsApp-only accounts), your password when email is not set up and you have one, or signing in within the last 15 minutes otherwise (for account deletion, this third mode also requires typing DELETE).

## Limits and boundaries

- After you leave or are removed, Waka keeps your email and known Teams identity to block automatic rejoining. Team deletion clears these records.
- If your account received starter credits, Waka keeps an irreversible marker of your verified email or sign-in after account deletion, only to stop repeat starter-credit claims, not the email or sign-in ID itself.
- Team admins manage the team, not your private space; they cannot open your private files, accounts, personal memory, or conversations.
- Everyone in a Slack channel sees your posts there. Waka can read earlier messages and threads in that channel for context. History never grants approval. Use a DM for private requests.
- Slack and Teams channels never use personal memory. Enabled [Slack Connect channels](channel-slack.md) can use team resources, including reading and updating team memory.
- Scheduled team tasks run as the team and never access personal files or accounts.
- Team memory is readable in every internal team chat, so keep private details out of it.
- Unlinking or moving a WhatsApp account or iMessage number deletes its stored chat history. Disconnecting Slack deletes stored Slack workspace access.
- Sole admins of teams with other console members cannot delete their account until they promote another admin on Members or delete the team on Team.
- Deleting a team (or an account that deletes a solo team) is blocked while a pending or active Stripe subscription (including cancel-at-period-end) or unpaid Pix upgrade invoice exists; cancel on Billing first. If Stripe is unreachable, try again later. Confirmed deletion expires open Checkout sessions and voids unpaid top-up invoices before rechecking subscriptions.
- Messages already sent to Slack, Teams, WhatsApp, Telegram, or iMessage, and telemetry forwarded to operator-configured external services, cannot be deleted retroactively by Waka.
- Do not send passwords in chat. Connect accounts on Integrations or via private chat links; Waka never saves passwords to memory.

## Common misconceptions

- "An admin can see everything." No. Admin rights cover team settings and shared resources only.
- "My web chat is visible to my team." No. Each member's conversation is private; only what is saved to the team space, team memory or a Doc is shared.
- "Leaving a team deletes what I put in the team files." No. Shared files and Docs stay with the team.
- "Data from one team can show up in another." No. Each team has its own files, memory, skills, connections and conversations, even if you belong to several teams.
