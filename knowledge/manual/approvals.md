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

- Every Slack DM you ask for, including replies and messages to yourself. Check the recipient and preview.
- [Creating or joining a Slack channel, or inviting people to one](slack-channel-management.md).
- In chat, admins changing the team’s style, instructions, [settings](change-settings-in-chat.md) or invitations.
- By default, connected apps ask before sending, forwarding, posting, broadcasting, inviting, sharing, requesting payment, issuing fiscal documents such as NF-e or NFS-e, deleting or changing calendars with guests or notifications. Changing tool permissions in chat also asks.
- Renaming, sharing, leaving or disconnecting accounts in chat. Check the names and people.
- [Custom API](custom-integrations.md) methods set to Ask and all writes in external Slack channels.
- Every change to the team's [ad accounts](ad-campaigns.md).
- Custom MCP tools unless marked read-only.
- In the pilot, [website](use-websites.md) changes, and the first step on a site you signed in to.
- Creating a scheduled task. The exception is a short follow-up for this chat: a personal one-off task due within 7 days with no custom AIsa data budget, while you have fewer than 5 active one-off tasks.
- In chat, changing a task’s instruction, schedule, visibility or Slack channel, resuming it or enabling or raising its AIsa budget. Pausing, renaming and lowering the budget skip approval.
- Cancelling a scheduled task for good, or running one now.
- Updating a public Doc. The card shows the Doc and version. The link updates at once.
- Renaming, restoring or deleting an [online Doc](online-docs.md). Waka warns if a public link is affected.
- Adding or changing [live data](sites.md). Check its fields and viewers.
- Paid data above US$0.30 per request by default or above your chat or task budget. Cards warn if costs can exceed the estimate. Approve once, set a seven-day chat budget or deny. Chat budget changes always need approval.

After 15 minutes of work, Waka normally asks you to **Approve** to continue or **Stop**. This safety check follows your team’s language, then yours. Spending limits are optional. Scheduled runs stop without asking.

Check the account and scope. Switching or reconnecting accounts voids a pending approval.

Approve [event handler](event-triggers.md) creation, edits, resuming, live tests and deletion in chat.

## Availability and prerequisites

Only the requester can decide. Buttons follow your chat language. Where supported, reply to one request with yes, cancel, 同意, 取消, sim or não. For several, choose the right card.

- Web chat: the request appears at the end of Waka's reply with buttons such as Approve and Deny. You can also type the option's number, label, or a short confirmation or cancellation word. Buttons lock once you choose or the conversation moves on, and return after a lost connection.
- WhatsApp: localized buttons or a numbered list. Tap one or reply with its number or a short confirmation or cancellation word.
- iMessage: always a numbered list.
- Telegram: localized buttons under the message. Only your linked account in your private chat with Waka can press them or reply with a short confirmation or cancellation word, and a button on an old request cannot answer a new one.
- Slack: only the requester can approve, including authorized external participants. Address typed decisions only to Waka. If you mention a colleague in a yes or no reply, the approval stays open. Only the member who gets a DM preview can post or reject it. In [Slack Connect](channel-slack.md), replies and new posts default to DM review unless set to automatic. Approving sends the draft and files to the thread or channel shown and makes new Docs public to anyone with the link. A changed Doc needs fresh review. **Reject** discards the draft and unchanged new Docs. Buttons expire after 24 hours.

## How to use it

Read the request, then approve or deny. Waka skips what you deny.

Your new request withdraws your approval. In a shared Slack thread, colleagues’ messages leave it open. If they @mention Waka, it privately asks them to retry later. In followed threads, “Make the email shorter” works without @Waka. Approve by button or “@Waka yes”. A plain “yes”, tagging others or `!mute` leaves the card open. Neither `!stop` nor `!mute` approves anything.

An open request waits for your answer or next message.

[Teams](channel-teams.md) sends approvals and sign-ins by DM. DM Waka to recover a card. Approve external drafts there within 24 hours to share them.

## Limits and boundaries

- Scheduled tasks run unattended, so actions needing approval are refused (except paid AIsa lookups within the task's pre-approved budget) and ask you to run them in chat. Runs needing input also stop.
- A scheduled run can still cancel its own personal task, or move a one-off task later (up to 3 times within 7 days, without an explicit AIsa budget), without approval.
- Waka refuses raw encoded messages, headers or credentials in approval previews. Give explicit recipients and content.
- Check recipients and subjects. If only an excerpt fits, ask for the full text. For 2–20 actions on one account, select on web, Slack or pilot Teams cards, tap numbers on Telegram, or reply with numbers, ALL or NONE on WhatsApp or iMessage. Only those run. Waka reports skips and failures. Expired sign-in stops the rest. Changes need new approval.
- Approval adds no access.
- Waka’s [check-ins and cover answers](proactive-updates.md) in Slack need no approval.

## Common misconceptions

- By default, saving a draft runs directly and sending it asks first.
- "A teammate can approve my request." Only the person who asked can.
- **Always approve this tool** runs this action and sets Auto for this tool on this account. Only people who manage the account see it on single requests in internal web, Slack, Telegram or WhatsApp chats. Change it in [Tools](connected-accounts.md).
- "My scheduled task will wait for approval." It is refused. Ask in chat.
