---
id: approvals
title: Approvals
summary: Approve or decline actions in chat. Scheduled automations can ask in your private chat too.
category: capabilities
visibility: public
status: shipped
coversTools: [ask_question]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/channels.md
---

## What it does

Waka asks about these actions. Decline to cancel. In [Autonomous](approval-modes.md), Slack messages, Slack channel changes, many team settings, custom API changes and some Doc changes you ask for can run without a card.

- Every built-in Slack DM, including groups and yourself. Check recipients and text.
- Your [answer](channel-slack.md) to a teammate’s DM question, in their thread or privately.
- [Creating, joining, leaving or archiving Slack channels, topic changes, invites and removals](slack-channel-management.md).
- Admin changes to style, instructions, invitations or [settings](change-settings-in-chat.md), including Slack outside access.
- In [Standard](approval-modes.md), app sends, forwards, posts, broadcasts, invites, sharing, payments, refunds, purchases, tax documents (NF-e, NFS-e), deletes, [SharePoint](sharepoint.md) overwrites and calendar changes with guests or notifications. Tool permission changes in chat always ask.
- In chat, renaming, disconnecting or sharing accounts and changing team [ad](ad-campaigns.md) or [social](social-media.md) accounts.
- [Custom API](custom-integrations.md) methods set to Ask and all writes in external Slack channels.
- By default, [MCP tools](custom-mcp-servers.md) marked destructive or missing a read-only label.
- [Website](use-websites.md) changes, and the first step on a site you signed in to.
- Scheduling automations, except personal one-off follow-ups in this chat due within 7 days without a custom AIsa budget if you have fewer than 5 active one-offs.
- In chat, editing instructions, schedules, visibility or Slack channels, resuming or enabling or raising an AIsa budget. Pausing, renaming and lowering budgets run directly.
- Cancelling, running now or resending a saved result.
- Creating, editing, resuming, live-testing or deleting [event automations](event-triggers.md).
- Changing an [online Doc](online-docs.md) or its audience. Public links update immediately to the version shown. Check live data.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), its data or its clients.
- Paid data above US$0.30 per request by default or above your chat or run budget. Cards warn if costs can exceed the estimate. Approve once, set a seven-day chat budget or deny. Chat budget changes need approval.

After 25 minutes, Waka usually asks to continue in your team’s language or yours. Choose **Approve** or **Stop**.

If an [automation](scheduled-tasks.md) continues a private web, WhatsApp, Telegram or Slack chat, Waka reads new messages. Ask again after the run for more.

Only the creator can **Continue**. Waka sends finished work and lists gaps on **Stop here**, a new message, 24 hours of silence or no safe way to ask. It then answers new messages. Shared rooms and iMessage skip this card.

Switching or reconnecting accounts voids pending approvals.

## Availability and prerequisites

Only the requester decides, or any admin for a [submitted skill](skill-submissions.md). Use the card’s button, label or number.

- Web buttons lock after a choice or new message. [Google comment](google-comments.md) cards stay open: click only.
- WhatsApp has buttons or a numbered list, iMessage only numbers.
- Telegram buttons apply to one request in your linked DM.
- Authorized Slack guests approve their requests. Type only to Waka. [Slack Connect](channel-slack.md) defaults to review in the internal thread you asked in or [your DM](slack-notices.md) within 24 hours. Approval posts the draft and files and opens new Docs to anyone with the link. Edits need review. **Reject** discards drafts and unchanged new Docs.

## How to use it

In the same chat, “Go ahead, send it” can approve once. “Yes, but make it 3pm” gets a new card. Questions, doubts, refusals and topic changes never approve. Use buttons for browser steps, time limits, automatic approval and new budgets.

Say “let me approve first” for a card on direct app actions.

Colleagues can read shared cards but cannot answer. In followed Slack threads, edits need no mention. To approve, click or mention only @Waka. `!stop` and `!mute` never approve.

Internal [Teams](channel-teams.md) cards appear where you ask, even for [other rooms](teams-other-rooms.md). Others arrive by DM. DM Waka for missing cards. Approve external drafts there within 24 hours.

## Limits and boundaries

- Automations stop for sign-in and skip unapproved actions. Schedules can use [steps you approve ahead or when they ask](automation-approvals.md) and AIsa budgets.
- Without approval, a scheduled run can cancel its own personal automation or postpone a one-off (up to 3 times in 7 days, without an explicit AIsa budget).
- Give recipients and text. Waka rejects encoded messages, headers and credentials. If shortened, choose **View all** in Slack or ask for all of it.
- In WhatsApp, iMessage, Telegram and Teams DMs, long lists precede cards in up to six messages. Longer lists use web chat.
- For 2–20 items on one account, select on web, Slack or pilot Teams, tap numbers on Telegram or reply with numbers, ALL or NONE on WhatsApp or iMessage. Waka reports skips and failures. Expired access ends it. Changes need approval.
- Review GitHub files by repository. Check paths, branch, message, overwrites and deletions. Contents are hidden. One commit per file.
- Slack [check-ins and cover answers](proactive-updates.md) need no approval.

## Common misconceptions

- In Standard, saving a draft runs directly. Sending asks first.
- Managers can set Auto with **Always approve this tool** on single actions in web, Slack, Telegram, WhatsApp or Teams DMs. In internal Slack threads, confirm first personal use, even Auto reads unless connected there. All see results. Edit [permissions](connected-accounts.md) privately.
