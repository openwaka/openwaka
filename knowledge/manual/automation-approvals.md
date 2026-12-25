---
id: automation-approvals
title: Approve steps of an automation in advance
summary: Let a scheduled automation send, share or update something on every run after you approve it once. What you can approve ahead, what you cannot and what ends it.
category: automations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Nobody is there to approve a step while a [scheduled automation](scheduled-tasks.md) runs. You can approve steps in a connected app once, when you create or change the automation. The card then has a section “After you approve, this task will do the following without asking again”. For each step it shows the app, the account, what stays the same and what Waka fills in on each run.

You can approve:

- Sending or forwarding an email or a chat message, or replying in a mail or chat conversation, to recipients named on the card.
- Adding named guests to a calendar event or booking.
- Sharing a file or folder with the people named on the card. A different file on each run is possible only for named people or your organization, not for a link anyone can open.
- Updating the content of one named sheet, page, document or record.

Your approval counts for this automation and this account only. In chat, Waka still asks as usual.

## Availability and prerequisites

- Ask in web chat, your linked WhatsApp, Telegram or iMessage, or an internal Slack or Teams chat. The Automations page cannot add approved steps.
- A personal automation uses your accounts, a team one only [team accounts](connected-accounts.md). Only the creator can approve steps for a personal one.
- If a tool was set to **Ask** on purpose, only someone who manages the account can approve it here.

## How to use it

1. Say what should happen on each run and who gets it, for example “Every Monday at 9, email the sales summary to anna@example.com from my Gmail account” or “Every evening, write today's orders into the Sales sheet.”
2. Check the card: account, recipients or file, and the parts Waka fills in. Then choose **Approve**.
3. To see approved steps later, ask “What may my automations do without asking?”
4. To take an approval back, tell Waka “Remove the approved steps from my weekly report.” The automation stays.

## Limits and boundaries

- Never in advance: deleting, clearing, moving or cancelling, payments, ad spending, invoices, public posts and replies, members and roles, several items at once, [custom APIs](custom-integrations.md), [custom MCP tools](custom-mcp-servers.md), and ad or social media tools.
- Up to 10 steps per automation. Recipients and the item to change stay fixed.
- A step that is not on the list, or differs from it, is still skipped. Waka names it in its report, and you can ask for it in chat.
- These end an approval: changing the instruction or who can see the automation, someone else changing its schedule or destination, and cancelling. When you change the instruction in chat, Waka can list the steps again on the new card. A copy starts without approvals.
- It also stops counting when the account is disconnected or reconnected, its tool is set to **Off**, or the person who approved leaves the team or loses access to the account.
- Pausing, renaming or changing the schedule yourself keeps it.
- WhatsApp shows only short cards. If yours does not fit, nothing is saved. Ask in web chat, or save the automation without these steps.
- Not for [automations started by an event](event-triggers.md), goals, requests in Google comments, or chats with people outside your team.

## Common misconceptions

- Setting a tool to **Auto** is wider: it allows that tool in every chat and automation using the account. Approving a step covers one automation.
- Steps that already run without asking are not on the card.
