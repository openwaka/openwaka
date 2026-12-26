---
id: approvals
title: Approvals
summary: Some actions wait for your approval before Waka runs them; you approve or deny from the chat, and automations run only what you approved ahead.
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

- Every Slack DM, including to groups and yourself. Check recipients and text.
- Your [answer](channel-slack.md) to a teammate’s DM question, in their thread or privately.
- [Creating, joining, leaving or archiving Slack channels, topic changes, invites and removals](slack-channel-management.md).
- Admin changes to style, instructions, invitations or [settings](change-settings-in-chat.md), including Slack outside access.
- In [Standard mode](approval-modes.md), apps ask before sending, forwarding, posting, broadcasting, inviting, sharing, payments, refunds, purchases, issuing fiscal documents (NF-e, NFS-e), deleting, overwriting in [SharePoint](sharepoint.md) or changing calendars with guests or notifications. So does changing tool permissions in chat.
- Renaming, disconnecting or changing access to accounts, or changing team [ad](ad-campaigns.md) or [social media](social-media.md) accounts, in chat.
- [Custom API](custom-integrations.md) methods set to Ask and all writes in external Slack channels.
- Custom MCP tools unless marked read-only.
- [Website](use-websites.md) changes, and the first step on a site you signed in to.
- Scheduling automations, except personal one-off follow-ups in this chat due within 7 days without a custom AIsa budget if you have fewer than 5 active one-offs.
- In chat, changing an automation’s instruction, schedule, visibility or Slack channel, resuming it or enabling or raising its AIsa budget. Pausing, renaming and lowering the budget skip approval.
- Cancelling, running now or resending a saved result.
- Creating, editing, resuming, live-testing or deleting [event automations](event-triggers.md).
- Updating a public Doc (version shown, link updates at once).
- Changing an [online Doc](online-docs.md) or its audience, including public links. Check live data first.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), its data or its clients.
- Paid data above US$0.30 per request by default or above your chat or run budget. Cards warn if costs can exceed the estimate. Approve once, set a seven-day chat budget or deny. Chat budget changes need approval.

In chat, Waka usually asks to go on after 25 minutes: **Approve** or **Stop**. It uses your team's language, then yours.

If an [automation](scheduled-tasks.md) continues a private web, WhatsApp, Telegram or Slack chat, Waka reads new messages. Ask again after the run for actions not approved ahead.

Only the creator can **Continue** for another full window. **Stop here**, 24 hours of silence or no safe way to ask means Waka sends finished work and lists gaps. Another message there meanwhile does the same, then gets a reply. Shared rooms and iMessage skip the card.

Switching or reconnecting an account voids a pending approval.

## Availability and prerequisites

Only the requester can decide. Any admin can decide on a [submitted skill](skill-submissions.md). Use the right card’s button, exact label or number.

- Web buttons lock after a choice or new message. [Google comment](google-comments.md) cards stay open: click only.
- WhatsApp has buttons or a numbered list, iMessage only numbers.
- Telegram buttons apply to one request in your linked DM.
- In Slack, authorized outsiders approve their own requests. Type decisions only to Waka. [Slack Connect](channel-slack.md) defaults to review in the internal thread you asked in or [your DM](slack-notices.md) within 24 hours. Approval posts the draft and files and opens new Docs to anyone with the link. Edits need review. **Reject** discards drafts and unchanged new Docs.

## How to use it

For one action, reply in your own words in the same chat. “Go ahead, send it” can approve that action once. “Yes, but make it 3pm” gets a new card. Questions, hesitation, refusals and topic changes never approve. Use the controls for browser steps, time limits, automatic approval and new budgets.

Say “let me approve first” for a card on direct app actions.

In shared threads, colleagues can read cards but not answer. Edits in followed Slack threads need no @Waka. To approve, click or address @Waka alone. `!stop` and `!mute` never approve.

Internal [Teams](channel-teams.md) rooms show cards where you ask, even for [posts elsewhere](teams-other-rooms.md). Others come by DM. DM Waka if one is missing. Approve external drafts there within 24 hours.

## Limits and boundaries

- Automations stop for sign-in and skip actions needing approval. Scheduled ones can take [steps approved ahead](automation-approvals.md) and use the approved AIsa budget.
- Without approval, a scheduled run can cancel its own personal automation or postpone a one-off (up to 3 times in 7 days, without an explicit AIsa budget).
- Give recipients and text. Waka rejects encoded messages, headers and credentials. If shortened, choose **View all** in Slack or ask for all of it.
- In private WhatsApp, iMessage, Telegram and Teams chats, lists too long for a card come first, in up to six messages. Longer ones use web chat.
- For 2–20 items on one account, select on web, Slack or pilot Teams, tap numbers on Telegram or reply with numbers, ALL or NONE on WhatsApp or iMessage. Waka reports skips and failures. Expired access ends it. Changes need approval.
- Review GitHub files by repository. Check paths, branch, message, overwrites and deletions. Contents are hidden. One commit per file.
- Slack [check-ins and cover answers](proactive-updates.md) need no approval.

## Common misconceptions

- In Standard, saving a draft runs directly. Sending asks first.
- **Always approve this tool** enables Auto for managers on single actions in web, Slack, Telegram, WhatsApp or private Teams chats. In internal Slack threads, only you confirm each personal account’s first use, even Auto reads unless connected there. All see results. Change personal [permissions](connected-accounts.md) privately.
