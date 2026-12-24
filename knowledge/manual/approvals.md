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
- Scheduling tasks, except personal one-off follow-ups in this chat due within 7 days without a custom AIsa budget if you have fewer than 5 active one-offs.
- In chat, changing a task’s instruction, schedule, visibility or Slack channel, resuming it or enabling or raising its AIsa budget. Pausing, renaming and lowering the budget skip approval.
- Cancelling a scheduled task or running one now.
- Updating a public Doc. The card shows its version. The link updates at once.
- Renaming, restoring or deleting an [online Doc](online-docs.md), or limiting who can open it. Waka warns about public links.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), changing its data, and adding or removing its clients.
- Paid data above US$0.30 per request by default or above your chat or task budget. Cards warn if costs can exceed the estimate. Approve once, set a seven-day chat budget or deny. Chat budget changes always need approval.

In chat, Waka usually asks after 25 minutes. Choose **Approve** to continue or **Stop**. It uses your team's language, then yours. Spending limits are optional.

If your [scheduled task](scheduled-tasks.md) continues a private web, WhatsApp, Telegram or Slack chat, Waka reads new messages as it works. Ask again after the run for actions needing approval.

Only the creator can **Continue** for another full window. **Stop here**, 24 hours of silence or no safe way to ask means Waka sends finished work and lists gaps. Another message in that chat while the card is open does the same, then gets a reply. Shared rooms and iMessage skip the card.

Check the account and scope. Switching or reconnecting accounts voids a pending approval.

Approve [event handler](event-triggers.md) creation, edits, resuming, live tests and deletion.

## Availability and prerequisites

Only the requester can decide. Use the button, its exact label or the number shown. With several requests, choose the right card.

- Web chat shows buttons under the reply. They lock when you choose or move on and return after a lost connection.
- WhatsApp shows buttons or a numbered list, iMessage always the list.
- Telegram buttons work only in your linked private chat and only for that request.
- In Slack, only the requester can approve, including authorized outsiders. Address typed decisions only to Waka. Mentioning colleagues leaves the card open. [Slack Connect](channel-slack.md) defaults to DM review. Only the recipient can approve within 24 hours. Approval posts the draft and files and opens new Docs to anyone with the link. Changes need review. **Reject** discards drafts and unchanged new Docs.

## How to use it

For one action, reply in your own words in the original chat. “Go ahead and send it” can approve that exact action once. “Yes, but make it 3pm” gets a new card. Questions, hesitation, refusals and topic changes give no approval. Use the controls for browser steps, time limits, automatic approval and new budgets.

In shared Slack threads, colleagues cannot answer for you. You can ask for edits without @Waka in followed threads. To approve, click or address @Waka alone. Unmentioned replies, messages to others, `!stop` and `!mute` never approve anything.

[Teams](channel-teams.md) sends approvals, including [posts elsewhere](teams-other-rooms.md), and sign-ins by DM. DM Waka to recover a card. Approve external drafts there within 24 hours.

## Limits and boundaries

- Scheduled tasks stop for sign-in and refuse actions needing approval. They can use paid AIsa lookups within the approved budget.
- A run can cancel its own personal task or postpone a one-off (up to 3 times within 7 days, without an explicit AIsa budget), without approval.
- Waka refuses raw encoded messages, headers or credentials in approval previews. Give explicit recipients and content.
- Check recipients and subjects. If only part fits, choose **View all** in Slack or ask for the full text. For 2–20 actions on one account, select on web, Slack or pilot Teams cards, tap numbers on Telegram, or reply with numbers, ALL or NONE on WhatsApp or iMessage. Only those run. Waka reports skips and failures. Expired sign-in stops the rest. Changes need new approval.
- Approval adds no access.
- Waka’s [check-ins and cover answers](proactive-updates.md) in Slack need no approval.

## Common misconceptions

- By default, saving a draft runs directly and sending it asks first.
- "A teammate can approve my request." Only the person who asked can.
- **Always approve this tool** enables Auto for managers on single actions in web, Slack, Telegram, WhatsApp or private Teams chats. In internal Slack threads, only you can confirm first use of each personal account. Even Auto reads wait. Everyone can see the result. Change personal [permissions](connected-accounts.md) privately.
- "My scheduled task will wait for approval." Ask again after the run.
