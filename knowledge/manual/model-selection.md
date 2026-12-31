---
id: model-selection
title: Choosing a reply model
summary: Choose your own model, set team and Slack channel defaults, pick Smart for one message in web chat, or use !fast and !deep for one reply or a scheduled automation.
category: getting-started
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

You can choose a model for everyday conversations and switch for one request or a scheduled automation. A team admin picks the workspace model and the models behind `!fast` and `!deep`.

## Availability and prerequisites

With billing on, Free teams use Claude Sonnet 5.6 until an admin upgrades to Team in **Billing**. Until then, saved choices and `!fast` and `!deep` have no effect, including in scheduled runs. Upgrading to Team unlocks all models and restores saved choices, even after purchased credits run out.

The commands work in web chat, WhatsApp, Telegram, iMessage, Slack and Microsoft Teams. If your installation uses a single model, the Model section is read-only and commands leave it unchanged.

## How to use it

- Open **Settings → Team → Model**. Choose **Your personal default** or select **Workspace default** to follow your team. This choice applies only to you in this team. You can also ask Setall [in chat](change-settings-in-chat.md) to change it.
- Try “!fast Summarize this email” or “!deep Compare these two proposals.” Use a separate word anywhere in the message. In web chat, type `!` to see the models.
- In web chat, click **Balanced** or **Smart** in the message box to choose the model of your next message. **Balanced** is your usual model and **Smart** is the model behind `!deep`. Point at either one to see its model. After you send, the choice returns to **Balanced**. A command you type in the message comes first.
- To run a [scheduled automation](scheduled-tasks.md) on one of these models, include `!fast` or `!deep` in its instruction. Each run uses the model that is set for the command at that time.
- Admins can set either command to **Use default model** to keep the usual choice. In **Chat apps → Slack → Manage**, admins can choose a model for any channel Setall has joined, including Slack Connect. Admins can also ask in any verified internal chat. Name the Slack channel unless you are in it.
- For Microsoft Teams channels, admins choose models in **Chat apps → Microsoft Teams → Manage**, or ask Setall [in chat](change-settings-in-chat.md). Private channels have no model of their own.

In a verified internal Slack conversation, a temporary 👀 reaction on your DM or @mention shows that Setall is working on it. With an active command it is ⚡ or 🧠 instead. The final reply names the model when the command changes the selection. These indicators stay hidden in shared or unverified rooms.

## Limits and boundaries

An active command comes first, then the Slack or Teams channel model, your personal model and the workspace model. Automations use the channel or workspace model, unless a scheduled one has a command in its instruction. Those that run a [script](event-triggers.md) use none. In Slack Connect, guest or unverified rooms, personal defaults and `!deep` do not apply to messages. You can still use `!fast`. A member’s scheduled automation can use `!deep` even where nobody can type it, such as a Slack Connect channel. [Goals](slack-goals.md), automations that start on an event and those of external participants keep the usual model. In Teams, drafts for external rooms use the channel or workspace model unless you request `!fast`. Teams group chats have no model of their own.

In web chat, **Balanced** and **Smart** are hidden on Free teams, with a single model, when `!deep` is set to **Use default model**, and when your usual model is already the one behind `!deep`. A message added to a running reply keeps the model of that reply. Choose **Send after this reply** beside Send to give it its own.

Setall ignores commands in code or quoted lines. If you include both commands, Setall keeps the usual model.

## Common misconceptions

Your next request returns to the usual model. A reply command or **Smart** never changes saved settings.
