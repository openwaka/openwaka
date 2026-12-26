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

Nobody is there to approve a step while a [scheduled automation](scheduled-tasks.md) runs. You can approve steps in a connected app once, when you create or change the automation. The card then has a section “After you approve, this task will do the following without asking again, possibly more than once per run”. For each step it shows the app, the account, what stays the same and what Waka fills in on each run.

You can approve:

- Emails to the recipients on the card, for example from Gmail or Outlook, and replies to one Outlook message, or in one Gmail conversation to the recipient on the card.
- Messages to one chat or number in Slack, Microsoft Teams, Telegram, WhatsApp, Feishu, Lark, WeCom, DingTalk or Twilio.
- Sharing Google Drive or SharePoint files with named people, a group, a domain or your organization. Each run may share a different file or folder. Links anyone can open are not possible.
- New content in one Google Sheets, Excel, OneDrive, SharePoint or Google Drive file, one Notion page, one Feishu or Lark document or sheet, or one Linear project description.
- Comments on one Linear issue or Notion page, and Feishu or Lark events with fixed guests.
- Adding rows in Google Sheets, Gmail drafts and new Linear issues, if those tools are set to **Ask**. If your team uses the [approval mode](approval-modes.md) Strict, also the rows and issues without that setting.

Your approval counts for this automation and this account only. In chat, Waka still asks as usual.

## Availability and prerequisites

- Ask in web chat, your linked WhatsApp, Telegram or iMessage, or an internal Slack or Teams chat. The Automations page shows approved steps but cannot add them.
- A personal automation uses your accounts, a team one only [team accounts](connected-accounts.md). Only the creator can approve steps for a personal one.
- Everyone who can read an automation's instruction sees its approved steps. Only its creator or an admin can revoke them.
- If a tool was set to **Ask** on purpose, only someone who manages the account can approve it here.

## How to use it

1. Say what should happen on each run and who gets it, for example “Every Monday at 9, email the sales summary to anna@example.com from my Gmail account” or “Every evening, write today's orders into the Sales sheet.”
2. Check the card: account, recipients or file, and the parts Waka fills in. Then choose **Approve**.
3. To see approved steps later, open the automation on the Automations page. **Approved steps** shows each one, who approved it and when. Or ask “What may my automations do without asking?”
4. To take one approval back, choose **Revoke** next to it. To remove all of them, tell Waka “Remove the approved steps from my weekly report.” The automation stays.

## Limits and boundaries

- Every other action still needs approval in chat, or its tool set to **Auto** where that is possible. This includes forwarding, Google and Outlook calendar invitations, deleting, moving, payments, ad spending, invoices, public posts, several items at once, [custom APIs](custom-integrations.md), [custom MCP tools](custom-mcp-servers.md), and ad or social media tools.
- If your team uses the approval mode Manual, you cannot approve steps in advance, and runs skip steps approved earlier. Those count again after a switch to another mode, unless a change to the automation ended them.
- Up to 10 steps per automation. Recipients and the item to change stay fixed. A run may take an approved step more than once.
- A step that is not on the list, or differs from it, is still skipped. Waka names it in its report, and you can ask for it in chat.
- These end an approval: changing the instruction or who can see the automation, someone else changing its schedule or destination, and cancelling. When you change the instruction in chat, Waka can list the steps again on the new card. A copy starts without approvals.
- It also stops counting when the account is disconnected or reconnected, its tool is set to **Off**, or the person who approved leaves the team or loses access to the account. The same applies when the tool is set to **Ask** and that person does not manage the account.
- Pausing, renaming, running it now or changing the schedule yourself keeps it. In the approval mode Manual, changing the schedule in chat ends it.
- If the tool is set to **Auto**, runs take the step even after you revoke its approval. To stop it, set the tool to **Ask** or **Off** in the [account's tool permissions](connected-accounts.md).
- WhatsApp shows only short cards. If yours does not fit, nothing is saved. Ask in web chat, or save the automation without these steps.
- Not for [automations started by an event](event-triggers.md), goals, requests in Google comments, or chats with people outside your team.

## Common misconceptions

- Setting a tool to **Auto** is wider: it allows that tool in every chat and automation using the account. Approving a step covers one automation.
- Steps that already run without asking are not on the card.
