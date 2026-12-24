---
id: scheduled-tasks
title: Automations on a schedule and follow-ups
summary: Automations are work Waka starts on its own. Schedule a reminder or recurring report, choose where results go, and pause, resume or cancel it.
category: automations
visibility: public
status: shipped
coversTools: [schedule_task, list_scheduled_tasks, update_scheduled_task, cancel_scheduled_task, run_scheduled_task, no_reply, report_problem]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

An automation is work Waka starts on its own, on a schedule or [when something happens](event-triggers.md). Results go to the original chat by default.

Schedule once, daily, weekly, monthly (short months use the last day) or every N minutes. Times use your account zone at creation, then the team zone or UTC.

Personal automations can use your accounts and files. Only you see them. Team automations use team resources and are visible to all members. In verified internal chats they can [update team Docs](online-docs.md) and, outside Teams, find colleagues.

DMs default to personal ones; shared Slack and Teams rooms default to team ones. Personal ones can continue the chat. Separate runs (all team automations) use the instruction, task memory and last three outcomes. Custom creates separate personal ones for web, WhatsApp, Telegram or iMessage; try [templates](automation-templates.md) for guided setup.

Internal Slack automations can [summarize channel messages and files](channel-slack.md). For another private or shared channel, start in a DM. Waka can schedule follow-ups while waiting for results.

See also [System routines](proactive-updates.md).

## Availability and prerequisites

Use web chat, linked WhatsApp, Telegram or iMessage, Slack, the [Teams pilot](channel-teams.md) or the Automations page. Each run costs one request. On WhatsApp, results sent over 24 hours after your last message wait for a reply.

## How to use it

- In Slack, try “Post our weekly report in #sales every Monday at 9.”
- Check the next run, time zone and destination on the card when you create, resume, move or reschedule. The form shows them before you save or copy. If you approve a repeating automation too late, Waka tells you the next slot. Run now shows the destination.
- List: “What automations do I have?” Or “Show every team automation.” Shared rooms leave out the instructions.
- Change, pause or resume one in chat. Approve a Slack move to keep it and its history. Its memory starts fresh. Waka must belong to the channel. For private or shared channels, you must too.
- Cancel permanently after approval, or pause to skip runs.
- With [email](email-notifications.md) set up, results and failures in web chat are emailed.
- Choose Run now, or ask and confirm. A repeat within a minute reuses the run. Runs refreshes for up to two minutes. Only active ones you manage can run.
- At the limit (usually 25 minutes), only the creator can [continue the run](approvals.md). Waiting leaves the next run on schedule.
- If Waka could not deliver a result, fix the destination, then choose Send again on the run or ask in chat and confirm. This sends only the saved result to its current chat, with no new work or credits. If delivery is uncertain, check the chat. Waka won’t resend.
- For Telegram, relink in Chat apps or ask an admin to set up the bot.
- Stop notices link to the run and name missing approvals. Runs shows waiting and missing checks.
- CSV includes the latest 50 runs and any older selection. Web history lists delivered filenames and PDFs. Other apps show status and reason.
- Budgets keep up to six USD decimals across edits. A copied future one-off keeps its instant. Check the zone around clock changes.

## Limits and boundaries

- Personal ones in Slack require a verified DM. Members can schedule team automations in verified internal channels, group DMs and enabled [Slack Connect channels](channel-slack.md). Slack Connect posts default to DM review by the creator. With external requests and automatic posts enabled, external participants can schedule and manage team automations only in that channel, in the workspace time zone. Switching to preview blocks these posts until a member creates one or automatic posting resumes. Paused or unverified external destinations block delivery.
- Up to 30 active or paused schedules per member in a team when creating from chat.
- Repeating every N minutes: at least 10 minutes (30 minutes on some self-hosted installations), at most 31 days.
- Titles up to 60 characters, instructions 2,000.
- A follow-up skips the card only if it is personal, one-off, for this chat, due within 7 days, has no custom AIsa data budget, and you have fewer than 5 active one-off personal ones. Waka can confirm the time and chat directly.
- Approve a per-run AIsa budget in chat or on the Automations page for automatic paid lookups up to that amount. Raising or enabling it, editing instructions, schedule or visibility, or resuming in chat needs approval. To switch one from team to personal, supply the full instruction for review.
- Automations cannot create others or approve actions. Only Auto tools can run. A personal one can cancel itself. Without a positive AIsa budget, a one-off can move up to 3 times within 7 days of creation.
- Only the creator manages a personal automation. Any member can pause a team one; other changes need its creator or an admin.
- Only creators can edit the instructions of those made in WhatsApp, Telegram, iMessage or Slack. They cannot be run manually, and the web app cannot move them. In Slack, creators can move team automations to new posts in joined channels; outside participants can do so only in the original channel. For a DM or another app, create one there and cancel the old one separately.
- Teams delivers to the original chat or [a room you name](teams-other-rooms.md). Personal ones run in DMs. Internal rooms allow only team ones, which can use team accounts. Only creators edit instructions. No manual runs, and no sent content in history. Members can follow up for seven days.

## Common misconceptions

- A run with nothing to report may send no message. Silence is not a failure.
- A run names missed checks even if nothing changed.
- Waka does not "remember to check later" unless it scheduled a follow-up.
- Replying to a separately-run result continues your normal chat, which did not see that run.
- Changing your time zone does not move existing automations.
