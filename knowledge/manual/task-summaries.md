---
id: task-summaries
title: Weekly automation summaries
summary: Review tasks that need attention and decide whether to keep, change or pause them.
category: automations
visibility: public
status: shipped
coversTools: [user_settings]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Every seven days, Setall checks for recurring automations that failed to deliver five times in a row because a destination or account is unavailable or access was revoked. Only then do you get a private summary per team with delivery counts, reasons and suggested fixes for up to five tasks.

## Availability and prerequisites

Summaries are on by default for your active [recurring automations](scheduled-tasks.md), excluding goals. The check is free. AI suggestions cost up to 16 team credits per summary. If the model or credits are unavailable, you get free rule-based tips.

## How to use it

In Slack DMs, pause a task or keep it running without further reminders for 90 days. Follow the link to edit it in Automations. Turn summaries off in Account or ask in a private chat. Turning off summaries does not pause tasks.

## Limits and boundaries

If a channel was archived, choose an active channel. If an account was disconnected, reconnect it and check its permissions. A task that delivers successfully keeps its schedule even if nobody replies.

## Common misconceptions

Five consecutive failures due to a broken destination or revoked access can pause a task after two delivered warnings and two weeks without action. Temporary outages and low credits do not count. If the creator leaves or is removed, personal tasks pause privately. Deleting the account removes them. Admins get one combined notice about paused team tasks and can recreate any still needed.

If you pause a task that already paused automatically, it stays paused and the original reason clears. Resuming also clears the reason. Editing the title alone keeps it.
