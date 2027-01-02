---
id: activity
title: Activity: what waits for you and what was handled
summary: See the approvals, goal questions and scheduled automations that wait for you, and how earlier ones ended, on one page. Open each one where you handle it, dismiss it or remove it.
category: workspace
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: docs/channels.md
---

## What it does

**Activity** in the console menu lists what needs you, the document access requests you sent, and what is done on one page. The number beside it counts unread waiting items plus open document access requests waiting for your decision.

**Waiting for you** has:

- Cards Setall sent you for approval in web chat, Slack, Teams, WhatsApp, Telegram, iMessage or [email](channel-email.md).
- Questions Setall asks while it works on a goal you started.
- Your own scheduled automations, if the latest run failed, was missed, was blocked or asks whether to continue.
- Document access requests from teammates asking to view a restricted document you created (or one whose creator left the team, if you are an admin). You can choose **Allow viewing** or **Don't allow** directly there. Only someone who is allowed is told.

**Sent by you** appears when you requested access to a document in the last 14 days. A request shows the document title once you have access; otherwise it stays listed as sent without confirming whether the document exists or was declined.

**Handled** keeps completed items by day, with how each one ended: approved, denied, answered, expired, withdrawn, dismissed, or allowed, not shared or ended for document access requests. It also lists the other runs of your own scheduled automations and the channel a result went to. A blue dot marks a new result, an amber one something that waits for you and a red one a run that failed.

## Availability and prerequisites

Every member has the page. If you do not see it, your installation has not turned it on. You see only your own items. Admins do not see yours.

## How to use it

1. Open **Activity**. To see only one type, choose a chat app, **Goals**, **Automations** or **Requests** at the top.
2. Choose an item. An approval opens its Slack or Teams message, your request in the Teams room, or the chat it is in. One from an email opens a page with **Approve** and **Deny**. A goal opens its page. An automation opens that run. For an incoming document access request, choose **Allow viewing** or **Don't allow** right on the row, or open the document link.
3. Handle it there. The item moves to **Handled** by itself.
4. To put a waiting item aside, choose **Dismiss**. To take a handled one off the page, choose **Remove**, on a wide screen. The row stays where it is with **Undo** until you leave the list, or for a few seconds on a touch screen.

## Limits and boundaries

- Approval cards cannot be approved on this page; use the buttons on the card or answer in that chat. See [Approvals](approvals.md). Incoming document access requests can be answered directly on this page.
- Document access requests stay for 14 days, then expire and leave the list. Declined or unavailable documents are never confirmed under **Sent by you**.
- Only you see your page. Admins cannot open it.
- An approval waits until it is answered, withdrawn or no longer valid. A Teams card, a [step of a scheduled automation](automation-approvals.md), a request sent by email and a preview for an external Slack channel expire after 24 hours.
- A run waits for 7 days, or until the automation runs again. Then it is under **Handled**. A run that finished only part of the work goes there at once.
- **Handled** goes back 12 months. Approvals and questions from before the page kept them are missing.
- Of an approval, the page keeps the first line of the card and where it was. It never shows the text of a result.
- Your items are deleted when you leave the team. Those from Slack are also deleted with [the other Slack data](channel-slack.md) after the team disconnects Slack.
- On WhatsApp, Telegram and iMessage an item opens the chat, not the exact message.

## Common misconceptions

- Dismissing an approval does not deny it, and dismissing a question does not answer it. The card or the goal still waits for you.
- Dismissing a run does not change the automation. If the next run fails, it is listed again.
- Activity is not a message inbox. It does not collect channel messages or mentions.
