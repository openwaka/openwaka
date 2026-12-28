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

Waka does [what you clearly ask for](approval-modes.md) without a card for reversible work inside your company. When unsure, it asks about:

- Slack DMs, including groups and yourself, and your [answer](channel-slack.md) to a teammate’s DM question.
- [Creating, joining, leaving or archiving Slack channels, topic changes, invites and removals](slack-channel-management.md).
- Admin changes to style, instructions, invites or [settings](change-settings-in-chat.md).
- App sends, forwards, deletes, [SharePoint](sharepoint.md) overwrites and calendar changes with guests or notifications.
- Renaming accounts or sharing them with named teammates.
- [Custom API](custom-integrations.md) changes and [MCP tools](custom-mcp-servers.md) that can change something.
- Editing or resuming [event automations](event-triggers.md).
- [Scheduled automations](scheduled-tasks.md), including edits, moves, resumes, running now and resending.
- Renaming a [Doc](online-docs.md) or changing its team access.

It always asks about:

- App posts, broadcasts, sharing, payments, refunds, purchases and tax documents (NF-e, NFS-e), unless the tool is set to Auto.
- Tool permissions, Slack outside access, team accounts in Slack channels, replies without mentions in all channels, disconnecting or leaving accounts, sharing them with everyone and changing team [ad](ad-campaigns.md) or [social](social-media.md) accounts.
- Custom API methods set to Ask, writes in external Slack channels and MCP tools set to Ask or, if unset, marked destructive.
- [Website](use-websites.md) changes, and the first step on a site you signed in to.
- Cancelling a scheduled automation, changing visibility, granting steps, raising spend or creating one with a custom budget.
- Editing, resuming, running or resending one with a positive AIsa budget or approved steps, and any external destination.
- Creating event automations other than [page watches](watch-pages.md), live-testing or deleting them, and any script in one.
- Inviting 10 or more people or anyone outside your company, and publishing a [submitted skill](skill-submissions.md).
- Admin imports of [outside skills](skills.md), even in Auto.
- Restoring a Doc version, updating a public Doc or opening one to the public. The link updates immediately.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), its data or its clients.
- Paid data above US$0.30 per request by default or above your chat or run budget, and chat budget changes. Cards warn if the cost can be higher. Approve once, set a 7-day chat budget or deny.

After 25 minutes, Waka usually asks: **Approve** or **Stop**.

An [automation](scheduled-tasks.md) continuing a private web, WhatsApp, Telegram or Slack chat reads new messages. Ask again after it runs.

Only the creator can **Continue**. On **Stop here**, a new message, 24 hours of silence or no safe way to ask, Waka sends what is ready, lists gaps and answers new messages. Shared rooms and iMessage skip this card.

Switching or reconnecting accounts voids approvals.

## Availability and prerequisites

The requester decides; any admin can review submitted skills. Use a button, label or number.

- Web buttons lock after a choice or new message. [Google comment](google-comments.md) cards stay open: click only.
- WhatsApp has buttons or numbers. iMessage uses numbers.
- Telegram buttons apply to one request in your linked DM.
- Authorized Slack guests approve their requests. Type only to Waka. [Slack Connect](channel-slack.md) defaults to review in the internal thread you asked in or [your DM](slack-notices.md) within 24 hours. Approval posts the draft and files and opens new Docs to anyone with the link. Edits need review. **Reject** discards drafts and unchanged new Docs.

## How to use it

If you ask “Who will get this?” while a single action is waiting, Waka answers first. When the action still needs your decision, use the new card or numbered list below the answer. The old buttons stop working. Asking a question sends nothing.

“Go ahead, send it” can approve once in the same chat. “Yes, but make it 3pm” gets a new card. Questions, doubts, refusals and topic changes never approve. Use buttons for browser steps, time limits, automatic approval and new budgets.

Say “let me approve first” for direct app actions.

Gmail cards name inline attachments and their size. Changed files need approval again.

Colleagues can read shared cards. Only you can answer. In followed Slack threads, edits need no mention. To approve, click or mention only @Waka. `!stop` and `!mute` never approve.

Internal [Teams](channel-teams.md) cards appear where you ask, even for [other rooms](teams-other-rooms.md). Others arrive by DM. DM Waka for missing cards. Approve external drafts there within 24 hours.

## Limits and boundaries

- Automations stop for sign-in and skip unapproved actions. Schedules can use [steps you approve ahead or when they ask](automation-approvals.md) and AIsa budgets.
- Without approval, a scheduled run can cancel its own personal automation or postpone a one-off (up to 3 times in 7 days, without an explicit AIsa budget).
- Give recipients and text. Waka rejects encoded messages, headers and credentials. Use Slack’s **View all** or ask for the full text.
- In WhatsApp, iMessage, Telegram and Teams DMs, long lists precede cards in up to six messages. Longer lists use web chat.
- For 2–20 items on one account, select on web, Slack or pilot Teams, tap numbers on Telegram or reply with numbers, ALL or NONE on WhatsApp or iMessage. Waka reports skips and failures. Expired access stops the batch. Changes need approval.
- Review GitHub paths, branch, message, overwrites and deletions by repository. Contents are hidden. One commit per file.
- Slack [check-ins and cover answers](proactive-updates.md) need no approval.

## Common misconceptions

- Managers set Auto with **Always approve this tool** on single actions in web, Slack, Telegram, WhatsApp, iMessage or Teams. In internal Slack threads, confirm first personal use, even Auto reads unless connected there. All see results. Edit [permissions](connected-accounts.md) privately.
