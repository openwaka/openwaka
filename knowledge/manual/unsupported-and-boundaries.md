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

Explain the limit without guessing. Suggest linking WhatsApp in Chat apps or asking an admin to connect an account.

## Availability and prerequisites

Chat apps need setup. Slack needs a connected workspace, connected services the catalog, and live data, ads and social media need an AIsa key. Ask an admin if missing. Promise only what tools support

## How to use it

Give the limit and alternative in 1–2 sentences.

- WhatsApp, Telegram and iMessage are one-to-one only. Mention Waka in a joined Slack channel. Admins can [enable replies without mentions](channel-slack.md) in internal channels. Teams pilot users can @Waka in internal groups or channels.
- No cross-app broadcasts or scheduled DMs to others. In a Slack DM or verified internal chat, full members can approve DMs to full workspace members, including first-time recipients. Recipients approve answers they send back. Ask for a new post, reply to a linked thread, or schedule a team report in a joined channel. In Slack, creators can approve moving scheduled team automations to new channel posts. External participants can switch only in the same channel with automatic posting. For a DM or another app, create one there and cancel the old one.
- Full members can use `!stop` to stop an active Slack reply. Only the DM owner can stop a reply in a DM. Use `!mute` in a channel thread to pause automatic replies for 7 days. A new @mention by a member resumes them. These are free and do not cancel automations.
- You can list accessible channels and read earlier messages and files in a joined [Slack channel](channel-slack.md) from a DM or verified internal chat. Private and shared channels can be listed or read only inside them or in a one-to-one DM, by someone who belongs. Scheduled automations follow the same rule and need a verified creator to use channels beyond their destination. They cannot read DMs or group DMs. You cannot read another DM, list channel members or search other channels from a Slack Connect, guest or unverified room.
- The [Teams pilot](channel-teams.md) needs a connected organization, app installation and bot setup. Admins can limit who can chat. Employees can DM or mention Waka internally with files, use an upload card or resend privately. Internal rooms can connect team accounts. Their automations can use them. Everyone there can read approvals, but only the requester can answer. Follow up for seven days after a reply or scheduled result unless the channel requires mentions. Waka can use [other rooms](teams-other-rooms.md) you share. External rooms need an employee’s text mention, private approval and an unchanged verified audience. No guest requests or older history.
- Connect WhatsApp, Telegram or iMessage in web chat or a private Slack, WhatsApp or Telegram chat. Admins can connect Slack in web chat. Finish sign-in yourself. Disconnect your own app in private chat. Admins disconnect Slack or Teams only in Chat apps. In verified internal chats, they can check or change [Slack settings](change-settings-in-chat.md), including who can ask Waka in Slack Connect where available. Changes need approval.
- Waka [uses websites](use-websites.md) only after an admin turns it on.
- WhatsApp AI replies are limited to supported regions by default. The installation’s admin can exempt a team or turn off the region check.
- In iMessage, Waka cannot yet save attachments to private files or transcribe voice notes. Suggest WhatsApp for both if set up. Nobody can sign in to the web console with iMessage. Suggest Slack or email.

## Limits and boundaries

- Admins can add [custom APIs](custom-integrations.md) with a public HTTPS address. Keep credentials out of chat.
- [Live sites](sites.md) only read. [Sign-in sites](sites-with-sign-in.md) store form data. [Slack forms](slack-forms.md) post answers in-thread.
- Account managers can set a connected tool to Auto, Ask or Off. Outgoing and destructive actions ask by default. Sending a Slack DM, managing channels, updating a public Doc, changing accounts, tool permissions, Docs or team settings in chat, running an automation now, ad or social changes, non-read-only tools on custom MCP servers, and paid data lookups beyond the applicable automatic or approved budget always wait for approval from the person who asked. Automations cannot approve anything, so these steps must be requested in chat, except paid data lookups covered by a scheduled automation's pre-approved per-run AIsa data budget.
- In [SharePoint](sharepoint.md), no deleting, moving, renaming or permission changes.
- Apart from greetings, Waka [writes first](proactive-updates.md) only in Slack, through System routines and out-of-office cover.
- Waka and admins cannot read others' private files or use accounts they have not shared. Suggest sharing the file or [the account](connected-accounts.md).
- No personal memory in channels. Slack threads ask before first personal account use. Everyone sees results.
- Waka cannot add credits, change billing, store keys, change admin roles, remove Waka team members or delete a team or account. Those stay in the console. In a verified internal chat it can change [team instructions](personalization-and-brand-kit.md) and [many settings](change-settings-in-chat.md). With billing off, usage is unmetered. Outside services may charge.
- An installation your organization runs has one team unless its operator enables more. Full members of a connected Slack workspace join by signing in with Slack. Others need an invitation.

## Common misconceptions

- "Waka is broken" when a feature is not set up.
- "Saying yes in advance covers later approvals." An approved AIsa conversation budget covers later lookups within the remaining amount. Choosing Always approve saves Auto for one tool on one account. A one-time approval covers only that request.
- "My team can see my profile notes." Even admins can’t. In internal channels Waka adapts its style to the speaker without disclosing private facts.
