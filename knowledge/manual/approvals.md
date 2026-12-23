---
id: approvals
title: Approvals
summary: Some actions wait for your approval before Waka runs them; you approve or deny from the chat, and scheduled runs never approve on their own.
category: capabilities
visibility: public
status: shipped
coversTools: [ask_question]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/channels.md
---

## What it does

Decline to cancel. Waka asks before:

- Every Slack DM you ask for, including replies and messages to yourself. Check recipient and preview.
- [Creating or joining a Slack channel, or inviting people to one](slack-channel-management.md).
- In chat, admins changing the team’s style, instructions, [settings](change-settings-in-chat.md) or invitations.
- By default, connected apps ask before sending, forwarding, posting, broadcasting, inviting, sharing, requesting payment, issuing fiscal documents such as NF-e or NFS-e, deleting or changing calendars with guests or notifications. Changing tool permissions in chat also asks.
- Renaming, disconnecting or changing access to accounts, or changing team [ad](ad-campaigns.md) or [social media](social-media.md) accounts, in chat.
- [Custom API](custom-integrations.md) methods set to Ask and all writes in external Slack channels.
- Custom MCP tools unless marked read-only.
- In the pilot, [website](use-websites.md) changes, and the first step on a site you signed in to.
- Creating a scheduled task. The exception is a short follow-up for this chat: a personal one-off task due within 7 days with no custom AIsa data budget, while you have fewer than 5 active one-off tasks.
- In chat, changing a task’s instruction, schedule, visibility or Slack channel, resuming it or enabling or raising its AIsa budget. Pausing, renaming and lowering the budget skip approval.
- Cancelling a scheduled task or running one now.
- Updating a public Doc. The card shows its version. The link updates at once.
- Renaming, restoring or deleting an [online Doc](online-docs.md), or limiting who can open it. Waka warns about public links.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), changing its data, and adding or removing its clients.
- Paid data above US$0.30 per request by default or above your chat or task budget. Cards warn if costs can exceed the estimate. Approve once, set a seven-day chat budget or deny. Chat budget changes always need approval.

In chat, Waka usually asks after two hours. Choose **Approve** to continue or **Stop**. It uses your team's language, then yours. Spending limits are optional.

For [scheduled tasks](scheduled-tasks.md), Waka asks only the creator, in the original private chat. Tap or type **Continue** for another full window with the same files and progress. After **Stop here**, 24 hours without an answer or no safe way to ask, Waka sends finished work and lists gaps. Any other message there does the same, then gets its answer. While a run works in your chat, new messages wait. Shared rooms and iMessage skip the question.

Check the account and scope. Switching or reconnecting accounts voids a pending approval.

Approve [event handler](event-triggers.md) creation, edits, resuming, live tests and deletion.

## Availability and prerequisites

Only the requester can decide. Use the button, its exact label or the number shown. With several requests, choose the right card.

- Web chat shows buttons under the reply. They lock when you choose or move on and return after a lost connection.
- WhatsApp shows buttons or a numbered list.
- iMessage: always a numbered list.
- Telegram buttons work only in your linked private chat and only for that request.
- In Slack, only the requester can approve, including authorized outsiders. Address typed decisions only to Waka. Mentioning colleagues leaves the card open. [Slack Connect](channel-slack.md) defaults to DM review. Only the recipient can approve within 24 hours. Approval posts the draft and files and opens new Docs to anyone with the link. Changes need review. **Reject** discards drafts and unchanged new Docs.

## How to use it

For one action, reply in your own words in the original chat. “Go ahead and send it” can approve that exact action once. “Yes, but make it 3pm” gets a new card. Questions, hesitation, refusals and topic changes give no approval. Use the controls for browser steps, time limits, automatic approval and new budgets.

In shared Slack threads, colleagues cannot answer for you. You can ask for edits without @Waka in followed threads. To approve, click or address @Waka alone. Unmentioned replies, messages to others, `!stop` and `!mute` never approve anything.

[Teams](channel-teams.md) sends approvals, including [posts elsewhere](teams-other-rooms.md), and sign-ins by DM. DM Waka to recover a card. Approve external drafts there within 24 hours.

## Limits and boundaries

- Standalone scheduled tasks stop for sign-in and refuse actions requiring approval. Request those actions in chat. Paid AIsa lookups within the task's approved budget are allowed.
- A scheduled run can still cancel its own personal task, or move a one-off task later (up to 3 times within 7 days, without an explicit AIsa budget), without approval.
- Waka refuses raw encoded messages, headers or credentials in approval previews. Give explicit recipients and content.
- Check recipients and subjects. If only an excerpt fits, ask for the full text. For 2–20 actions on one account, select on web, Slack or pilot Teams cards, tap numbers on Telegram, or reply with numbers, ALL or NONE on WhatsApp or iMessage. Only those run. Waka reports skips and failures. Expired sign-in stops the rest. Changes need new approval.
- Approval adds no access.
- Waka’s [check-ins and cover answers](proactive-updates.md) in Slack need no approval.

## Common misconceptions

- By default, saving a draft runs directly and sending it asks first.
- "A teammate can approve my request." Only the person who asked can.
- **Always approve this tool** enables Auto for managers on single actions in web, Slack, Telegram, WhatsApp or private Teams chats. In internal Slack threads, only you can confirm first use of each personal account. Even Auto reads wait. Everyone can see the result. Change personal [permissions](connected-accounts.md) privately.
- "My scheduled task will wait for approval." It is refused. Ask in chat.
