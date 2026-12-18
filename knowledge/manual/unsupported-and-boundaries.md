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

Explain the limit without guessing. Suggest linking WhatsApp in Chat apps or asking an admin to connect a team account.

## Availability and prerequisites

Chat apps need setup. Slack also needs a connected workspace, connected services need the catalog, and live web data and ad accounts need an AIsa key. If one is missing, suggest an admin. Promise only actions your tools or skills support.

## How to use it

Give the limit and alternative in 1–2 sentences.

- For group chats, answer in the user’s language: “WhatsApp, Telegram and iMessage are one-to-one only. For a group, mention me in a Slack channel I’ve joined.” Teams pilot users can also mention Waka in an internal channel or group chat.
- No cross-app broadcasts or scheduled DMs to others. In a Slack DM or verified internal chat, full members can approve DMs to full workspace members, including first-time recipients. Replies need separate approval. Ask for a new post, reply to a linked thread, or schedule a team report in a joined channel. In Slack, creators can approve moving team tasks to new channel posts. External participants can switch only in the same channel with automatic posting. For a DM or another app, create a task there and cancel the old one separately.
- Full members can use `!stop` to stop an active Slack reply. Only the DM owner can stop a reply in a DM. Use `!mute` in a channel thread to pause automatic replies for 7 days. A new @mention by a member resumes them. These are free and do not cancel scheduled tasks.
- You can list accessible channels and read earlier messages and files in a joined [Slack channel](channel-slack.md) from a DM or verified internal chat. Private and shared channels can be listed or read only inside them or in a one-to-one DM, by someone who belongs. Scheduled tasks follow the same rule and need a verified creator to use channels beyond their destination. Tasks cannot read DMs or group DMs. You cannot read another DM, list channel members or search other channels from a Slack Connect, guest or unverified room.
- The [Teams pilot](channel-teams.md) needs a linked organization, app installation and bot setup. With auto-join off, only members can chat. Employees can DM or mention Waka internally with files, use an upload card or resend privately. Internal rooms can use existing team accounts. Scheduled room tasks cannot. Approvals and sign-in stay private. Follow up for seven days after a reply or scheduled result unless the channel requires mentions. Mentions can use recent posts since installation. External rooms require employee members, text mentions, private approval and an unchanged verified audience. No guests, unverified rooms or older history.
- Waka can offer a private link for WhatsApp or Telegram in web chat or a Slack DM, or for Slack in an admin’s web chat. Each person completes their own authorization. Link iMessage and manage or unlink apps in Chat apps. Admins can also ask in web chat or a Slack DM to see or change any joined channel’s [default model](model-selection.md) or an external channel’s posting modes where available. Only Chat apps lets admins disconnect Slack or allow outside people to ask Waka.
- Only [pilot](use-websites.md) teams can have Waka use websites.
- WhatsApp AI replies are limited to supported regions by default. The installation’s admin can exempt a team or turn off the region check.
- In iMessage, Waka cannot yet save an attachment to the member's private files, transcribe a voice note, or start an account sign-in. Suggest WhatsApp for attachments and voice notes if set up, and the Integrations page for accounts. Nobody can sign in to the web console with iMessage. Suggest Slack or email.

## Limits and boundaries

- Admins can add [custom APIs](custom-integrations.md) with a public HTTPS address. Keep credentials out of chat.
- [Sites](sites.md) only read data. They have no forms.
- Account managers can set a connected tool to Auto, Ask or Off. Outgoing and destructive actions ask by default. Sending a Slack DM, managing channels, updating a public Doc, changing accounts, tool permissions, Docs or team settings in chat, running a task now, every change to the team's ad accounts, non-read-only tools on custom MCP servers, and paid data lookups beyond the applicable automatic or approved budget always wait for approval from the person who asked. Scheduled runs cannot approve anything, so these steps must be requested in chat, except paid data lookups covered by a scheduled task's pre-approved per-run AIsa data budget.
- Apart from greetings, Waka [writes first](proactive-updates.md) only in Slack, through System routines and out-of-office cover.
- Waka cannot read another member's private files or use an account they have not shared, and admins cannot either. Suggest they share the file with the team or [share the account](connected-accounts.md).
- Shared channels never use personal memory. Personal accounts stay private. Suggest a direct chat.
- Waka cannot add credits, change billing, store keys, change admin roles, remove members or delete a team or account. Those stay in the console. It can [change many settings](change-settings-in-chat.md) and [team instructions](personalization-and-brand-kit.md) in a verified internal chat outside Teams. With billing off, usage is unmetered and needs no top-up. Outside services may charge.
- An installation your organization runs has one team unless its operator enables more. Full members of a connected Slack workspace join by signing in with Slack. Others need an invitation.

## Common misconceptions

- "Waka is broken" when a feature is simply not set up.
- "Saying yes in advance covers later approvals." An approved AIsa conversation budget covers later lookups within the remaining amount. Choosing Always approve saves Auto for one tool on one account. A one-time approval covers only that request.
- "My team can see my profile notes." Even admins can’t. In internal channels Waka adapts its style to the speaker without disclosing private facts.
