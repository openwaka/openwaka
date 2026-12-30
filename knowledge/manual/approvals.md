---
id: approvals
title: Approvals
summary: Approve or decline actions in chat. Scheduled automations can ask in your private chat too.
category: capabilities
visibility: public
status: shipped
coversTools: [ask_question]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: docs/channels.md
---

## What it does

Waka can [skip cards](approval-modes.md) for clearly requested, reversible internal work. If unsure, it asks about:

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
- Tool permissions, Slack outside access, disconnecting or leaving accounts, sharing them with everyone and changing team [ad](ad-campaigns.md) or [social](social-media.md) accounts.
- Custom API methods set to Ask, writes in external Slack channels and MCP tools set to Ask or, if unset, marked destructive.
- [Website](use-websites.md) changes, and the first step on a site you signed in to.
- Cancelling a scheduled automation, changing visibility, granting steps, raising spend or creating one with a custom budget.
- Editing, resuming, running or resending one with a positive AIsa budget or approved steps, and any external destination.
- Creating event automations other than [page watches](watch-pages.md), live-testing or deleting them, and any script in one.
- Inviting 10+ people or outsiders, and publishing a [submitted skill](skill-submissions.md).
- Admin imports of [outside skills](skills.md), even in Auto.
- Restoring a Doc version, updating a public Doc or opening one to the public. The link updates at once.
- Adding or changing [live data](sites.md). Check fields and viewers.
- Publishing or changing a [site with sign-in](sites-with-sign-in.md), its data or its clients.
- Paid data above US$0.30 per request by default or your chat or run budget, and chat budget changes. Cards warn if it can cost more. Approve once, set a 7-day chat budget or deny.

After about 25 minutes, choose **Approve** or **Stop**.

An [automation](scheduled-tasks.md) continuing a private web, WhatsApp, Telegram or Slack chat reads new messages. Ask again after it runs.

Only the creator can **Continue**. On **Stop here**, a new message, 24 hours of silence or no safe way to ask, Waka sends what is ready, lists gaps and answers new messages. Shared rooms and iMessage skip this card.

Account switches or reconnections void approvals.

## Availability and prerequisites

Only you decide. Any admin can review submitted skills. Click or type a label or number. When you reply with a number, type just the digits, for example `1` without a period.

- Web buttons lock after a choice or new message. [Google comment](google-comments.md) cards stay open: click only.
- WhatsApp: buttons or numbers. iMessage: numbers. For [email](channel-email.md), reply with a number, `approve` or `deny`, or open the link.
- Telegram buttons apply to one request in your linked DM.
- Authorized Slack guests approve their requests. Type only to Waka. [Slack Connect](channel-slack.md) defaults to review in the internal thread you asked in or [your DM](slack-notices.md) within 24 hours. Approval posts the draft and files and opens new Docs to anyone with the link. Edits need review. **Reject** discards drafts and unchanged new Docs.

## How to use it

Ask “Who gets this?” Waka answers first. For one pending action, use the new card or list. Old buttons expire.

“Send it” can approve once. Edits need review. Questions, hesitation, refusals and topic changes never approve. Use buttons for browser steps, more time, Auto and budgets.

Say “let me approve first” for direct app actions.

Gmail shows inline file names and sizes. Changes need approval.

Colleagues can read shared cards, only you can answer. In followed Slack threads, edits need no mention. To approve, click or mention only @Waka. `!stop` and `!mute` never approve.

Internal [Teams](channel-teams.md) cards appear where you ask, even for [other rooms](teams-other-rooms.md). Others arrive by DM. DM Waka for missing cards. Approve external drafts there within 24 hours.

## Limits and boundaries

- Automations stop for sign-in and skip unapproved actions. Schedules can use [steps you approve ahead or when they ask](automation-approvals.md) and AIsa budgets.
- Without approval, a scheduled run can cancel its own personal automation or postpone a one-off (up to 3 times in 7 days, without an explicit AIsa budget).
- Give recipients and text. Waka rejects encoded messages, headers and credentials. Use Slack’s **View all** or ask for the full text.
- In WhatsApp, iMessage, Telegram and Teams DMs, long lists precede cards in up to six messages. Longer ones use web chat.
- For 2–20 items on one account, select on web, Slack or Teams, tap numbers on Telegram or reply with numbers, ALL or NONE on WhatsApp, iMessage or email. Waka reports skips and failures. Expired access stops the batch. Changes need approval.
- Review GitHub paths, branch, message, overwrites and deletions by repository. Contents are hidden. One commit per file.
- [Check-ins and cover answers](proactive-updates.md) need no approval.

## Common misconceptions

- Managers set Auto with **Always approve this tool** on single actions in web, Slack, Telegram, WhatsApp, iMessage or Teams. In internal Slack threads, confirm first personal use, even Auto reads unless connected there. All see results. Edit [permissions](connected-accounts.md) privately.
