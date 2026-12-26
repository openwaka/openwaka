---
id: approval-modes
title: Approval modes
summary: A team admin chooses how often Waka asks before it changes something in connected accounts: Standard, Autonomous, Strict or Manual. See what each one asks for and what always asks.
category: team-and-security
visibility: public
status: shipped
coversTools: [workspace_settings]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

The approval mode is one setting for the whole team. It decides when Waka asks before it acts in a connected account, such as an inbox, a calendar or a CRM. It covers every tool that nobody set individually, on accounts you have now and accounts you connect later.

| Mode | Runs directly | Asks first |
| --- | --- | --- |
| **Standard** | Changes such as updating a record or saving a draft | Sending, inviting, sharing, publishing and deleting |
| **Autonomous** | Ordinary changes, plus messages to colleagues or internal channels and recoverable deletions you request | Outside or unknown recipients, permanent deletion, anything beyond your request or unclear, and the actions below |
| **Strict** | Saving a message draft | Every other change |
| **Manual** | Nothing | Every change, drafts included |

Reading works the same in every mode. A team that never chose a mode uses Standard.

**What always asks.** Unless the tool is set to Auto, Waka asks before payment requests, captures, purchases, refunds, invoices, tax documents, contracts, publishing, sharing or changing access. It also asks before a campaign, a mention of everyone or a send to 10 or more people. It asks if it cannot tell what the tool does or who will receive a message. Examples include sending a saved draft, replying to all, writing to a list or group, and notifying unnamed guests of a calendar change.

## Availability and prerequisites

Every member can see the current mode. Only admins can change it.

## How to use it

- Open **Members**, then **Settings**, and choose an **Approval mode**.
- Or ask Waka in chat: “Switch our team to Manual approval.” Waka shows the current and new mode and changes it after you approve.
- Any member can ask “Which approval mode do we use?”
- To make an exception, open an account in Integrations and set a tool to Auto, Ask or Off under **Tools**. See [connected accounts](connected-accounts.md).
- To check one action before it runs, say “let me approve first”. Waka then asks in every mode, also for a tool set to Auto.
- To go back to how Waka worked before, choose **Standard**.

The new mode applies from the next request.

## Limits and boundaries

- Tools set to Auto, Ask or Off individually keep that setting in every mode, including with **Always approve this tool**.
- In Manual, approval cards no longer offer **Always approve this tool**. Account managers can still set a tool to Auto under **Tools**.
- [Automations](scheduled-tasks.md) run what needs no approval. A scheduled one can also make changes [approved in advance, or ask its creator in their private chat](automation-approvals.md). All others skip the rest. In Manual, nothing can be approved in advance, and each time a run asks, the approval counts once. Autonomous does not let automations send more by themselves.
- Automations created in Standard have no approval for changes that did not ask then. If your team then switches to a mode that asks for them, runs ask or skip those steps until someone approves them or sets the tool to Auto.
- In Autonomous, even an email, message or invitation you requested needs approval if it goes outside the company. Waka checks your request or, for a [goal](slack-goals.md), your approved plan and later messages. A colleague or web page cannot authorize more. If the check is unavailable, only ordinary messages to verified internal recipients can skip review in your own chat. Goal checks wait for you.
- When Waka can tell, the card says why it asks. Only your words or your confirmation count. Asking for a result covers steps it clearly needs. For a message, both the content and recipients must follow from your request.
- Each Autonomous check uses a few [credits](credits-and-billing.md), also when Waka then asks.
- As in Standard, [custom MCP tools](custom-mcp-servers.md) marked read-only run directly in Autonomous unless also marked destructive. Autonomous checks the others.
- Autonomous also checks what Waka sends or changes as itself when you ask: messages and answers to colleagues in Slack and [Teams](teams-other-rooms.md), [Slack channel changes](slack-channel-management.md) and [settings](channel-slack.md), [team settings and instructions](change-settings-in-chat.md), inviting colleagues, renaming [accounts](connected-accounts.md) or sharing them with named teammates, renaming a Doc or who in the team opens it, [social media drafts](social-media.md), new [ad](ad-campaigns.md) material that no ad uses yet, [page watches](watch-pages.md) and resuming or changing [event automations](event-triggers.md). Scripts still ask. Replaced instructions are quoted in the chat.
- It still asks before adding or removing 10 or more people in a channel, inviting that many or anyone outside, sharing an account with the whole team, leaving a shared one, opening an integration or Waka to external channels, allowing team accounts in Slack channels, answering untagged posts in all channels, changing API permissions or this mode, publishing a colleague’s skill, restoring a Doc version, editing a public Doc or showing live data to more people. Publishing Docs, sites, other ad and social media changes, [custom APIs](custom-integrations.md) and paid data keep [their own approvals](approvals.md).
- Several actions on one card, external channels and the first use of a personal account in a Slack thread ask in Autonomous too.
- Waka recognizes team email addresses and addresses on your verified company domain. A shared email provider makes no one a colleague. Waka checks Slack channels for outside sharing and counts a channel as one destination. It cannot see every guest or who receives a group email.

## Common misconceptions

- "Autonomous means Waka never asks." It still asks before the actions listed above.
- "Manual overrides the tools I set to Auto." Individual settings stay. Reset a tool to its default to make it follow the mode.
- "Members can pick their own mode." There is one mode for the team, and only admins change it.
