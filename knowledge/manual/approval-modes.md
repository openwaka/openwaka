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

The approval mode is one setting for the whole team. It decides when Waka asks before it acts in a connected account, such as an inbox, a calendar or a CRM. It covers every tool that nobody set individually, on accounts you have now and on accounts you connect later.

| Mode | Runs directly | Asks first |
| --- | --- | --- |
| **Standard** | Changes such as updating a record or saving a draft | Sending, inviting, sharing, publishing and deleting |
| **Autonomous** | The same changes, plus ordinary messages and invitations to a few people | Everything listed under “What always asks” below |
| **Strict** | Saving a message draft | Every other change |
| **Manual** | Nothing | Every change, drafts included |

Reading works the same in every mode. A team that never chose a mode uses Standard.

**What always asks.** Unless someone set that tool to Auto, Waka asks in every mode before it deletes something, publishes, shares files or access, requests, captures or refunds a payment, buys something, sends an invoice or issues a fiscal document, sends a campaign, mentions a whole channel or writes to 10 or more people. It also asks when it cannot see who receives a message: a saved draft, a reply to all, a contact list, a group or team, or a changed event whose guests are notified but not named. The same applies when it cannot tell what kind of message a tool sends.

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

- Tools set to Auto, Ask or Off individually keep that setting in every mode. That includes tools set with **Always approve this tool**.
- In Manual, approval cards no longer offer **Always approve this tool**. Account managers can still set a tool to Auto under **Tools**.
- [Automations](scheduled-tasks.md) cannot ask, so they only run what needs no approval. Autonomous does not let them send more than Standard does. In Manual, they can only make changes with tools set to Auto. In Strict, a scheduled automation can also make the changes [approved on its card](automation-approvals.md).
- Automations created in Standard have no approval for changes that did not ask then. After a switch to Strict or Manual, they skip those steps until someone sets the tool to Auto. In Strict, you can also edit a scheduled one in chat and approve the steps.
- When Waka works on a [goal](slack-goals.md) by itself, or for someone you added to a web goal, Autonomous works like Standard: it still asks before each message.
- The mode covers connected accounts only. Slack messages, Docs, sites, ads, social media, [custom integrations](custom-integrations.md) and paid data keep [their own approvals](approvals.md).
- Several actions on one card, external channels and the first use of a personal account in a Slack thread still ask, also in Autonomous.
- Waka counts the recipients it can see. A group email address or a group chat counts as one.

## Common misconceptions

- "Autonomous means Waka never asks." It still asks before the actions listed above.
- "Manual overrides the tools I set to Auto." Individual settings stay. Reset a tool to its default to make it follow the mode.
- "Members can pick their own mode." There is one mode for the team, and only admins change it.
