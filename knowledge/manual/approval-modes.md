---
id: approval-modes
title: When Setall asks first
summary: What Setall does as soon as you ask, what waits for your approval, and what the settings Auto, Ask and Off change for each tool of a connected account.
category: team-and-security
visibility: public
status: shipped
coversTools: [integration_execute, integration_manage]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Setall does everyday work in your connected apps as soon as you ask, and shows you a card before risky steps. It works the same for every team.

| What you ask for | What Setall does |
| --- | --- |
| Reading | Does it |
| Ordinary changes, such as updating a record or saving a draft | Does it, unless it could reach people outside your company, move money or publish something |
| Messages to colleagues, and deletions that can be undone | Does it if you asked for exactly this |
| Messages to people outside your company, or to someone Setall cannot identify | Asks first |
| Payments, purchases, refunds, invoices, tax documents and contracts | Asks first |
| Publishing, campaigns, sharing or changing access | Asks first |
| Deleting for good | Asks first |
| A mention of everyone, or 10 or more people | Asks first |

You can change this for each tool of a connected account:

- **Auto**: Setall runs the tool when you ask for it, also for a payment or a message to a customer. If it is not sure that you asked for exactly this, it shows a card.
- **Ask**: Setall asks every time, even before reading.
- **Off**: nobody can use the tool.

To see the tool settings of one account, open it in Integrations and choose **Tools**, or ask Setall. A team admin can change or reset them there, or in chat after reviewing the card. Off blocks the action. Ask requires approval even for a read. With Auto, a change still needs a card if Setall cannot verify that you requested it. Admin-only changes always need an admin's card approval. Automations can only read.

For [custom MCP servers](custom-mcp-servers.md), an admin sets them for each tool on team servers and the owner sets them on personal servers in the same way.

## Availability and prerequisites

Everyone who can use an account can see its tool settings. Only the people who [manage the account](connected-accounts.md) can change them.

## How to use it

- Open **Integrations**, choose an account and open **Tools**. Choose **Auto**, **Ask** or **Off**. **Reset to defaults** goes back to the table above.
- Or choose **Always approve this tool** on a card. It sets that tool to Auto on that account.
- Or ask in chat: “Turn off refunds on our shop account.” Setall shows the change and makes it after you approve.
- To check one action before it runs, say “let me approve first”. Setall then asks, also for a tool set to Auto.
- For an email reply, check the recipient, subject if shown and text. For a Google Calendar invitation, check the calendar, time and who will be notified. One option notifies only guests who do not use Google Calendar.

## Limits and boundaries

- Only your own words or your confirmation count, or for a [goal](slack-goals.md) your approved plan and later messages. A colleague, a web page or a file cannot approve for you. Asking for a result covers the steps it clearly needs. For a message, both the content and the recipients must follow from your request.
- When Setall can tell, the card says why it asks.
- Setall recognizes team email addresses and addresses on your verified company domain. A shared email provider makes no one a colleague. It cannot see who receives a group email, so it asks. The same goes for saved drafts, replying to all, lists, and calendar changes that notify guests it cannot name.
- [Automations](scheduled-tasks.md) read and make ordinary changes without asking, and use tools set to Auto. For anything else, a scheduled one needs a step you [approved in advance, or asks its creator](automation-approvals.md). All others skip it.
- If Setall cannot check your request at that moment, ordinary changes and messages to colleagues still go through in your own chat. Everything else shows a card. Some self-hosted installations have no such check. There, connected app tools set to Auto run directly. Social and ad changes still ask.
- Each check uses a few [credits](credits-and-billing.md), also when Setall then asks.
- Several actions on one card, external channels and the first use of a personal account in a Slack thread always ask.
- [Custom APIs](custom-integrations.md) have these settings for each method. [Custom MCP tools](custom-mcp-servers.md) without a setting follow what the server says about them.

**What Setall does as itself.** When you ask for them, messages to colleagues in Slack and [Teams](teams-other-rooms.md), [Slack channel changes](slack-channel-management.md), [team settings and instructions](change-settings-in-chat.md), account names, Doc names, [social media drafts](social-media.md) and [page watches](watch-pages.md) need no card. These always ask:

- paid data over your limit
- letting people outside your company see or use something, such as a public Doc or an integration in an external channel
- changing what a tool may do
- adding or removing 10 or more people in a channel, sharing an account with the whole team, or restoring a Doc version

See [approvals](approvals.md) for the full list and how to answer a card.

## Common misconceptions

- "Auto means Setall never asks." It still asks when you did not ask for exactly this action.
- "An admin sets this once for the whole team." There is no team-wide setting. The people who manage an account choose it for each tool.
- "Auto lets Setall do things on its own." In chat, it runs a tool only when you ask. Automations use it only for what their instructions say.
