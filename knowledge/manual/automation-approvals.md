---
id: automation-approvals
title: Approve the steps of an automation
summary: Let a scheduled automation send, share or update something. Approve a step in advance, or answer the card when a run asks you. What each covers and what ends it.
category: automations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

A [scheduled automation](scheduled-tasks.md) needs your approval for some steps in a connected app, such as sending an email. You can give it in two ways.

**When a run asks.** A run that reports to your private chat sends you a card there and waits. The card shows the step, account, recipients and content. Automations you already have do this too. Choose:

- **Only this time**: Waka does this step once.
- **Always for this task**: later runs may do it too, with the same recipients or file. Shown for steps you can also approve in advance, if the automation repeats. Not for replies.
- **Don’t allow**: Waka skips the step.

**In advance.** When you create or change the automation, its card has a section “After you approve, this task will do the following without asking again, possibly more than once per run”. For each step it shows the app, the account, what stays the same and what Waka fills in on each run.

You can approve in advance:

- Emails to the recipients on the card, for example from Gmail or Outlook, and replies to one Outlook message, or in one Gmail conversation to the recipient on the card.
- Messages to one chat or number in Slack, Microsoft Teams, Telegram, WhatsApp, Feishu, Lark, WeCom, DingTalk or Twilio.
- Sharing Google Drive or SharePoint files with named people, a group, a domain or your organization. Each run may share a different file or folder. Not links anyone can open.
- New content in one Google Sheets, Excel, OneDrive, SharePoint or Google Drive file, one Notion page, one Feishu or Lark document or sheet, or one Linear project description.
- Comments on one Linear issue or Notion page, and Feishu or Lark events with fixed guests.
- Adding rows in Google Sheets, Gmail drafts and new Linear issues, if those tools are set to **Ask**. If your team uses the [approval mode](approval-modes.md) Strict, also the rows and issues without that setting.

Your approval counts for this automation and this account only. In chat, Waka still asks as usual.

## Availability and prerequisites

- A run asks only in its creator’s private chat: web, WhatsApp, Telegram, a Slack DM or a one-to-one Teams chat. Only the creator can answer. In channels, groups and iMessage, runs skip the step.
- To approve in advance, ask in web chat, your linked WhatsApp, Telegram or iMessage, or an internal Slack or Teams chat.
- A personal automation uses your accounts, a team one only [team accounts](connected-accounts.md). Only the creator can approve steps for a personal one.
- Everyone who can read an automation's instruction sees its approved steps. Only its creator or an admin can revoke them.
- If a tool was set to **Ask** on purpose, only someone who manages the account can approve it for later runs.

## How to use it

1. Say what should happen on each run and who gets it, for example “Every Monday at 9, email the sales summary to anna@example.com from my Gmail account” or “Every evening, write today's orders into the Sales sheet.”
2. Check the card: account, recipients or file, and the parts Waka fills in. Then choose **Approve**.
3. To see approved steps later, open the automation on the Automations page. **Approved steps** shows each one, who approved it and when. Or ask “What may my automations do without asking?”
4. To take one approval back, choose **Revoke** next to it. To remove all of them, tell Waka “Remove the approved steps from my weekly report.” The automation stays.

## Limits and boundaries

- After 24 hours without an answer, Waka skips the step, does the rest and tells you. If the card says so, writing something else first has the same effect.
- A run asks one thing at a time, up to 5 times. If a card gets no answer, it does not ask again until the next run.
- Waka never waits for a card it could not show you, for example on WhatsApp when you last wrote over 24 hours ago. It skips the step.
- Forwarding, Google and Outlook invitations, deleting, moving, payments, invoices and public posts can only be approved one at a time, when a run asks. Runs skip several items at once, [custom APIs](custom-integrations.md), [custom MCP tools](custom-mcp-servers.md), and ad or social media tools.
- If your team uses the approval mode Manual, you can only choose **Only this time**. Steps approved earlier do not count. They do again after a switch to another mode, unless a change to the automation ended them.
- Up to 10 steps per automation. Recipients and the item to change stay fixed.
- A run that cannot ask skips every step not on the list, and Waka names it in its report. You can ask for it in chat.
- These end an approval: changing the instruction or who can see the automation, someone else changing its schedule or destination, and cancelling. When you change the instruction in chat, Waka can list the steps again on the new card. A copy starts without approvals.
- It also stops counting when the account is disconnected or reconnected, its tool is set to **Off**, or the person who approved leaves the team or loses access to the account. The same applies when the tool is set to **Ask** and that person does not manage the account.
- Pausing, renaming, running it now or changing the schedule yourself keeps it. In the approval mode Manual, changing the schedule in chat ends it.
- If the tool is set to **Auto**, runs take the step even after you revoke its approval. To stop it, set the tool to **Ask** or **Off** in the [account's tool permissions](connected-accounts.md).
- WhatsApp shows only short cards. If yours does not fit, nothing is saved. Ask in web chat, or save the automation without these steps.
- Not for [automations started by an event](event-triggers.md), goals, requests in Google comments, or chats with people outside your team.

## Common misconceptions

- Setting a tool to **Auto** is wider: it allows that tool in every chat and automation using the account. Approving a step covers one automation.
- Steps that already run without asking are not on the card.
