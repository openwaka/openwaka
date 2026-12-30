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

Every seven days, a check looks for repeated delivery failures, a single automation using at least 15,000 credits in the past seven days or frequent reports with no signs of a reader. If something needs attention, one private summary per team shows runs, deliveries, failures, credits and suggestions. It details up to five tasks.

## Availability and prerequisites

Summaries are on by default for your active [recurring automations](scheduled-tasks.md), excluding goals. The check is free. AI suggestions cost up to 16 team credits per summary. If the model or credits are unavailable, you get free rule-based tips.

## How to use it

In Slack DMs, choose a weekly time when offered, pause a task or keep it unchanged for 90 days without further reminders. Other messages link to Automations. Turn summaries off in Account or ask in a private chat. Turning off summaries does not pause tasks.

## Limits and boundaries

After five delivered reports that used tools and at least seven days without reactions, you may get a warning. Without an answer for seven more days, the task runs weekly until someone reacts. This does not apply to WhatsApp or Teams group chats. Choosing a weekly schedule yourself changes it permanently.

## Common misconceptions

Five consecutive failures due to a broken destination or revoked access can pause a task after two delivered warnings and two weeks without action. Temporary outages and low credits do not count. If the creator leaves or is removed, personal tasks pause privately. Deleting the account removes them. Admins get one combined notice about paused team tasks and can recreate any still needed.

If you pause a task that already paused automatically, it stays paused and the original reason clears. Resuming also clears the reason. Editing the title alone keeps it.
