---
id: scheduled-tasks
title: Scheduled tasks and follow-ups
summary: Schedule a reminder or recurring report. Results return to this chat by default. In Slack, you can choose a channel for new posts.
category: automations
visibility: public
status: shipped
coversTools: [schedule_task, list_scheduled_tasks, update_scheduled_task, cancel_scheduled_task, run_scheduled_task, no_reply, report_problem]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Results go to the original chat by default.

Schedule once, daily, weekly, monthly (short months use the last day) or every N minutes. Times use your account zone at creation, then the team zone or UTC.

Personal tasks can use your accounts and files. Only you see them. Team tasks use team resources and are visible to all members. In verified internal chats they can [update team Docs](online-docs.md) and, outside Teams, find colleagues.

DMs default to personal tasks; shared Slack and Teams rooms default to team tasks. Personal tasks can continue the chat. Separate runs (all team tasks) use the instruction, task memory and last three outcomes. Custom creates separate personal tasks for web, WhatsApp, Telegram or iMessage; try [templates](automation-templates.md) for guided setup.

Internal Slack tasks can [summarize channel messages and files](channel-slack.md). For another private or shared channel, start in a DM. Waka can schedule follow-ups while waiting for results.

See [webhooks and Slack events](event-triggers.md) and [System routines](proactive-updates.md).

## Availability and prerequisites

Use web chat, linked WhatsApp, Telegram or iMessage, Slack, the [Teams pilot](channel-teams.md) or Scheduled tasks. Each run costs one request. On WhatsApp, results sent over 24 hours after your last message wait for a reply.

## How to use it

- In Slack, try “Post our weekly report in #sales every Monday at 9.”
- Ask Waka for a sample in the app where the task runs. Use a direct chat to keep it private.
- Check the next run, time zone and destination on the card when you create, resume, move or reschedule. The form shows them before you save or copy. If you approve a repeating task too late, Waka tells you the next slot. Run now shows the destination.
- List: “What tasks do I have?” Or “Show every team task.” Shared rooms leave out the instructions.
- Change, pause or resume a task in chat. Approve a Slack move to keep the task and history. Its memory starts fresh. Waka must belong to the channel. For private or shared channels, you must too.
- Cancel permanently after approval, or pause to skip runs.
- With [email](email-notifications.md) set up, web tasks email result previews and failure notices.
- Choose Run now, or ask and confirm. A repeat within a minute reuses the run. Runs refreshes for up to two minutes. Only active tasks you manage can run.
- At the limit (usually 25 minutes), only the creator can [continue the run](approvals.md). Waiting leaves the next run on schedule.
- If Waka could not deliver a result, fix the destination, then choose Send again on the run or ask in chat and confirm. This sends only the saved result to the current chat for that task, with no new work or credits. If delivery is uncertain, check the chat. Waka won’t resend.
- For Telegram, relink in Chat apps or ask an admin to set up the bot.
- Stop notices link to the run and name missing approvals. Runs shows waiting and missing checks.
- CSV includes the latest 50 runs and any older selection. Web history lists delivered filenames and PDFs. Other apps show status and reason.
- Budgets keep up to six USD decimals across edits. A copied future one-off keeps its instant. Check the zone around clock changes.

## Limits and boundaries

- Personal Slack tasks require a verified DM. Members can schedule team tasks in verified internal channels, group DMs and enabled [Slack Connect channels](channel-slack.md). Slack Connect posts default to DM review by the creator. With external requests and automatic posts enabled, external participants can schedule and manage team tasks only in that channel, in the workspace time zone. Switching to preview blocks these posts until a member creates a task or automatic posting resumes. Paused or unverified external destinations block delivery.
- Up to 30 active or paused tasks per member in a team when creating from chat.
- Repeating every N minutes: at least 10 minutes (30 minutes on some self-hosted installations), at most 31 days.
- Titles up to 60 characters, instructions 2,000.
- A follow-up skips the card only if it is personal, one-off, for this chat, due within 7 days, has no custom AIsa data budget, and you have fewer than 5 active one-off personal tasks. Waka can confirm the time and chat directly.
- Approve a per-run AIsa budget in chat or Scheduled tasks for automatic paid lookups up to that amount. Raising or enabling it, editing instructions, schedule or visibility, or resuming in chat needs approval. To switch a team task to personal, supply the full instruction for review.
- Scheduled tasks cannot create tasks or approve actions. Only Auto tools can run. A personal task can cancel itself. Without a positive AIsa budget, a one-off can move up to 3 times within 7 days of creation.
- Only the creator manages a personal task. Any member can pause a team task; other changes need its creator or an admin.
- Only creators can edit instructions on WhatsApp, Telegram, iMessage or Slack tasks. They cannot be run manually, and the web app cannot move them. In Slack, creators can move team tasks to new posts in joined channels; outside participants can do so only in the original channel. For a DM or another app, create a task there and cancel the old one separately.
- Teams delivers to the original chat or [a room you name](teams-other-rooms.md). Private tasks run in DMs. Internal rooms allow only team tasks, which can use team accounts. Only creators edit instructions. No manual runs, and no sent content in history. Members can follow up for seven days.

## Common misconceptions

- A run with nothing to report may send no message. Silence is not a failure.
- A run names missed checks even if nothing else changed.
- Waka does not "remember to check later" unless it scheduled a follow-up.
- Replying to a separately-run result continues your normal chat, which did not see that run.
- Changing your time zone does not move existing tasks.
