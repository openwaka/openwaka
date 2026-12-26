---
id: activity
title: Activity: what waits for you
summary: See every approval, goal question and unfinished scheduled automation that waits for you on one page, and open the place where you handle it.
category: workspace
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/channels.md
---

## What it does

**Activity** in the console menu lists what needs you. The number beside it shows how many items wait.

- **Waiting for your approval**: cards Waka sent you in web chat, Slack, Teams, WhatsApp, Telegram or iMessage that you have not answered.
- **Goals waiting for your answer**: questions Waka asks while it works on a goal you started.
- **Scheduled automations that did not finish**: your own, if the latest run failed, was missed, was blocked or asks whether to continue.

## Availability and prerequisites

Every member has the page. If you do not see it, your installation has not turned it on. You see only your own items. Admins do not see yours.

## How to use it

1. Open **Activity**.
2. Choose the button on an item. An approval opens its Slack or Teams message, your request in the Teams room, or the chat it is in. A goal opens its page. An automation opens that run.
3. Handle it there. The item leaves the list by itself.
4. To hide a run you do not need to look at, choose **Dismiss**. Choose **Undo** in the message that appears to bring it back.

## Limits and boundaries

- You cannot approve on this page. Use the buttons on the card or answer in that chat. See [Approvals](approvals.md).
- An approval stays until it is answered, withdrawn or no longer valid. A Teams card and a preview for an external Slack channel leave after 24 hours.
- A run leaves after 7 days, or when the automation runs again. Runs that finished only part of the work are not listed.
- On WhatsApp, Telegram and iMessage the button opens the chat, not the exact message.
- Cards sent before the page was turned on for your installation may be missing.

## Common misconceptions

- Dismissing a run does not change the automation. If the next run fails, it is listed again.
- Activity is not a message inbox. It does not collect channel messages or mentions.
