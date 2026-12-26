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

Waka does [what you clearly ask for](approval-modes.md) without a card when it stays in your company and can be undone. If it is not sure, a card asks you about:

- Slack DMs, including groups and yourself, and your [answer](channel-slack.md) to a teammate’s DM question.
- [Creating, joining, leaving or archiving Slack channels, topic changes, invites and removals](slack-channel-management.md).
- Admin changes to style, instructions, invitations or [settings](change-settings-in-chat.md).
- App sends, forwards, deletes, [SharePoint](sharepoint.md) overwrites and calendar changes with guests or notifications.
- Renaming accounts or sharing them with named teammates.
- [Custom API](custom-integrations.md) changes and [MCP tools](custom-mcp-servers.md) without a read-only label.
- Editing or resuming [event automations](event-triggers.md).
- [Scheduled automations](scheduled-tasks.md), including edits, moves, resumes, running now and resending.
- Renaming an [online Doc](online-docs.md) or changing who in the team can open it.

It always asks about:

- App posts, broadcasts, sharing, payments, refunds, purchases and tax documents (NF-e, NFS-e), unless the tool is set to Auto.
- Tool permissions, Slack outside access, team accounts in Slack channels, replies without mentions in all channels, disconnecting or leaving accounts, sharing them with everyone and changing team [ad](ad-campaigns.md) or [social](social-media.md) accounts.
- Custom API methods set to Ask, writes in external Slack channels and MCP tools marked destructive.
- [Website](use-websites.md) changes, and the first step on a site you signed in to.
- Cancelling a scheduled automation, changing visibility, granting steps or increasing spending. New ones with a custom budget always ask.
- Changing, resuming, running or resending one with a positive AIsa budget, or keeping/running approved steps. External destinations always ask.
- Creating event automations other than [page watches](watch-pages.md), live-testing or deleting them, and any script in one.
- Inviting 10 or more people or anyone outside your company, and publishing a [submitted skill](skill-submissions.md).
- Restoring a Doc version, updating a public Doc or opening one to the public. The link updates immediately.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), its data or its clients.
- Paid data above US$0.30 per request by default or above your chat or run budget, and chat budget changes. Cards warn if the cost can be higher. Approve once, set a 7-day chat budget or deny.

After 25 minutes, Waka usually asks to continue. Choose **Approve** or **Stop**.

If an [automation](scheduled-tasks.md) continues a private web, WhatsApp, Telegram or Slack chat, Waka reads new messages. Ask again after the run for more.

Only the creator can **Continue**. Waka sends finished work and lists gaps on **Stop here**, a new message, 24 hours of silence or no safe way to ask. It then answers new messages. Shared rooms and iMessage skip this card.

Switching or reconnecting accounts voids pending approvals.

## Availability and prerequisites

Only the requester decides, or any admin for a submitted skill. Use the card’s button, label or number.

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

- Managers can set Auto with **Always approve this tool** on single actions in web, Slack, Telegram, WhatsApp or Teams DMs. In internal Slack threads, confirm first personal use, even Auto reads unless connected there. All see results. Edit [permissions](connected-accounts.md) privately.
