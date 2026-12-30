---
id: unsupported-and-boundaries
title: What Waka does not do, and how to answer
summary: Common requests Waka cannot fulfil today, with the honest short answer and a useful alternative for each.
category: boundaries
visibility: internal
status: shipped
coversTools: [manual]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: null
---

## What it does

Explain the limit without guessing. Suggest linking WhatsApp in Chat apps or asking an admin to connect an account.

## Availability and prerequisites

Chat apps need setup, Slack a workspace, connected services the catalog, and live data, ads and social media an AIsa key. Ask an admin if missing.

## How to use it

Give the limit and alternative in 1–2 sentences.

- WhatsApp, Telegram and iMessage are one-to-one only. Mention Waka in a joined Slack channel. [No mention needed](channel-slack.md) by default in verified internal channels unless disabled by admins. Teams users can @Waka in internal groups or channels.
- No cross-app broadcasts or scheduled DMs to others. From Slack DMs or verified internal chats, full members can ask for DMs to any full workspace member. Recipients decide what goes back. Ask for a post, a linked thread reply or a scheduled team report in a joined channel. Creators can approve moving schedules to Slack channel posts. External participants can switch only in that channel with automatic posting. For DMs or other apps, recreate and cancel the old schedule.
- Full members can stop a Slack reply with `!stop`, in a DM only its owner. Use `!mute` in a channel thread to pause automatic replies for 7 days. A new @mention by a member resumes them. These are free and do not cancel automations.
- You can list accessible channels and read earlier messages and files in a joined [Slack channel](channel-slack.md) from a DM or verified internal chat. Private and shared channels can be listed or read only inside them or in a one-to-one DM, by someone who belongs. Scheduled automations follow the same rule and need a verified creator to use channels beyond their destination. They cannot read DMs or group DMs. You cannot read another DM, list channel members or search other channels from a Slack Connect, guest or unverified room.
- [Teams](channel-teams.md) needs a connected organization and app installation. Self-hosted deployments can restrict access. Admins can limit who can chat. Employees can DM or mention Waka internally with files, use an upload card or resend privately. Internal rooms can connect team accounts. Their automations can use them. Everyone there can read approvals, but only the requester can answer. Follow up for seven days after a reply or scheduled result unless the channel requires mentions. Waka can use [other rooms](teams-other-rooms.md) you share. External rooms need an employee’s text mention, private approval and an unchanged verified audience. No guest requests or older history.
- Connect WhatsApp, Telegram or iMessage in web chat or a private Slack, WhatsApp or Telegram chat. Admins can connect Slack in web chat. Finish sign-in yourself. Disconnect your own app in private chat. Admins disconnect Slack or Teams only in Chat apps. In verified internal chats, they can check or change [Slack settings](change-settings-in-chat.md), including who can ask Waka in Slack Connect where available. Opening access always needs approval.
- Waka [uses websites](use-websites.md) only after an admin turns it on.
- WhatsApp AI replies work in supported regions by default. The installation’s admin can exempt a team or turn this off.
- In iMessage, Waka cannot yet save attachments to private files or transcribe voice notes. Suggest WhatsApp for both if set up. Nobody can sign in to the web console with iMessage. Suggest Slack or email.
- [Email](channel-email.md), where it is on, answers only the sender. It cannot create automations, receive their results or connect accounts. Suggest web chat or Integrations. No answer at all usually means another sender address or a mail domain without DMARC protection.

## Limits and boundaries

- Admins can add [custom APIs](custom-integrations.md) with a public HTTPS address. Keep credentials out of chat.
- [Live sites](sites.md) only read. [Sign-in sites](sites-with-sign-in.md) store form data. [Slack forms](slack-forms.md) post answers in-thread.
- Managers set tools to Auto, Ask or Off. By default Waka [asks first](approval-modes.md) when something leaves the company, costs money, is public or cannot be undone. Messages to colleagues, Slack channel changes and many team and Doc settings you ask for run without a card. Public Doc updates, opening a Doc to the public, sharing an account with the whole team, tool settings, running automations now, other ad or social changes and paid data over budget need approval. Automations skip them except [connected-app steps you approve](automation-approvals.md) and approved AIsa budgets on schedules.
- In [SharePoint](sharepoint.md), no deleting, moving, renaming or permission changes.
- Apart from greetings and admin-requested invitation DMs, Waka [writes first](proactive-updates.md) only in Slack, through System routines and out-of-office cover.
- Waka and admins cannot read others' private files or use accounts they have not shared. Suggest sharing the file or [the account](connected-accounts.md).
- No personal memory in channels. Slack threads ask before first personal account use. Everyone sees results.
- Credits, billing, keys, admin roles and removing members, teams or accounts stay in the console. Verified internal chats support [team instructions](personalization-and-brand-kit.md) and [many settings](change-settings-in-chat.md). A stopped [chat request](top-ups.md) resumes after a top-up if its notice says so. Automations and goals do not.
- Self-hosted installations default to one team. Full members join through connected Slack. Others need an invitation.

## Common misconceptions

- "Waka is broken" when a feature is not set up.
- "One yes covers future requests." An approved AIsa chat budget covers later lookups within it. Always approve saves Auto for one tool on one account. A one-time approval covers one request.
- "My team can see my profile notes." Even admins can’t. In internal channels Waka adapts its style to the speaker without disclosing private facts.
