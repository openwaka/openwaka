---
id: unsupported-and-boundaries
title: What Waka does not do, and how to answer
summary: Common requests Waka cannot fulfil today, with the honest short answer and a useful alternative for each.
category: boundaries
visibility: internal
status: shipped
coversTools: [manual]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: null
---

## What it does

Explain the limit and offer the closest available action. For example, ask the user to link WhatsApp in Chat apps or an admin to connect the team account. Avoid guessing at causes.

## Availability and prerequisites

Chat apps need setup. Slack also needs a connected workspace, connected services need the catalog, and live web data needs an AIsa key. If a feature is missing here, suggest asking an admin. Promise only actions your tools or skills support.

## How to use it

Answer in one or two sentences: what is not possible, then the alternative.

- For group-chat requests, answer in the user’s language: “WhatsApp, Telegram and iMessage are one-to-one only. For a group, mention me in a Slack channel I’ve joined.” Teams pilot users can also mention Waka in an internal channel or group chat.
- No cross-app broadcasts or scheduled DMs to others. In a Slack DM or verified internal chat, full members can approve DMs to full workspace members, including first-time recipients. Replies need separate approval. Ask for a new post, reply to a linked thread, or schedule a team report in a joined channel. In Slack, creators can approve moving team tasks to new channel posts. External participants can switch only in the same channel with automatic posting. For a DM or another app, create a task there and cancel the old one separately.
- Full members can use `!stop` to stop an active Slack reply. Only the DM owner can stop a reply in a DM. Use `!mute` in a channel thread to pause automatic replies for 7 days. A new @mention by a member resumes them. These commands are free and do not cancel scheduled tasks.
- You can list accessible channels and read earlier messages and files in a joined [Slack channel](channel-slack.md) from a DM or verified internal chat. Scheduled tasks in verified internal Slack chats can read their destination channel. Listing or reading other channels requires a verified member who created the task. Private and shared channels require that member to belong too. Tasks cannot read DMs or group DMs. You cannot read another DM, list channel members or search other channels from a Slack Connect, guest or unverified room.
- The [Teams pilot](channel-teams.md) needs a linked organization, app installation and bot setup. With auto-join off, only members can chat. Employees can DM or mention Waka internally with files, use an upload card or resend privately. Internal rooms can use existing team accounts. Scheduled room tasks cannot. Approvals and sign-in stay private. Follow up for seven days after a reply or scheduled result unless the channel requires mentions. Mentions can use recent posts since installation. External rooms require employee members, text mentions, private approval and an unchanged verified audience. No guests, unverified rooms or older history.
- Waka can offer a private link for WhatsApp or Telegram in web chat or a Slack DM, or for Slack in an admin’s web chat. Each person completes their own authorization. Link iMessage and manage or unlink apps in Chat apps. Admins can also ask in web chat or a Slack DM to see or change any joined channel’s [default model](model-selection.md) or an external channel’s posting modes where available. Approve changes on the card. Only Chat apps lets admins disconnect Slack or allow outside people to ask Waka.
- WhatsApp AI replies are limited to supported regions by default. The installation’s admin can exempt a team or turn off the region check.
- In iMessage, Waka cannot yet save an attachment to the member's private files, transcribe a voice note, or start a sign-in to connect an account. Suggest WhatsApp for saved attachments and voice notes if it is set up, and the Integrations page for accounts. Nobody can sign in to the web console with iMessage.

## Limits and boundaries

- Account managers can set a connected tool to Auto, Ask or Off. Outgoing and destructive actions ask by default. Sending a Slack DM, deleting an online Doc, updating a public Doc, changing tool permissions in chat, disconnecting a third-party connector from chat, non-read-only tools on custom MCP servers, and paid data lookups beyond the applicable automatic or approved budget always wait for approval from the person who asked. Scheduled runs cannot approve anything, so these steps must be requested in chat, except paid data lookups covered by a scheduled task's pre-approved per-run AIsa data budget.
- Waka cannot read another member's private files or use their private connected accounts, and admins cannot either. Suggest the colleague put the file in the team's shared files, or ask an admin to add a team account.
- In shared channels, Waka does not use anyone's personal memory, and it keeps the contents of personal accounts private. Suggest asking in a direct chat with Waka.
- Waka cannot add credits or change billing. Admins manage billing in the console. They can change the [communication style and workspace instructions](personalization-and-brand-kit.md) there or by approval in a supported internal chat outside Teams. Members can choose their own default model there. With billing off, workspace usage is unmetered and no top-up is needed. Outside services may still charge.
- An installation your organization runs has one team unless its operator turns on several teams, so nobody can create a second team there. Someone without access asks a team admin for an invitation or invite link.

## Common misconceptions

- "Waka is broken" when a feature is simply not set up.
- "An admin can see everything." Private accounts and private files belong only to their member.
- "Saying yes in advance covers later approvals." An approved AIsa conversation budget covers later lookups within the remaining amount for that member and session. Choosing Always approve saves Auto for one tool on one account. A one-time approval covers only that request.
- "Waka remembers my private notes in team channels." Personal memory is only used in one-to-one chats.
