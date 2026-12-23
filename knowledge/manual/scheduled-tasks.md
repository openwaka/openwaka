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

Results return to the original chat by default. In Slack, try “Post our weekly report in #sales every Monday at 9.” Check the channel before approving.

Schedules are one-off, weekly (chosen days, or every day), monthly (day 1 to 31; shorter months use their last day) or every N minutes. Times use your time zone at creation (account, else team, else UTC).

Personal tasks can use your accounts and files. Only you see them. Team tasks use team resources and are visible to all members. In verified internal chats they can [update team Docs](online-docs.md) and, outside Teams, find colleagues.

DMs default to personal tasks; shared Slack and Teams rooms default to team tasks. Personal tasks can continue the chat. Separate runs (all team tasks) use the instruction, task memory and last three outcomes. Custom creates separate personal tasks for web, WhatsApp, Telegram or iMessage; try [templates](automation-templates.md) for guided setup.

Internal Slack tasks can [summarize channel messages and files](channel-slack.md). For another private or shared channel, start in a DM. Waka can schedule follow-ups for pending results and tell you when.

See [webhooks and Slack events](event-triggers.md) and [System routines](proactive-updates.md).

## Availability and prerequisites

Use web chat, linked WhatsApp, Telegram or iMessage, Slack, the [Teams pilot](channel-teams.md) or Scheduled tasks. Each run costs one request. On WhatsApp, results sent over 24 hours after your last message wait for a reply.

## How to use it

- Create: "Every weekday at 9, summarize yesterday's open issues." Waka saves after you approve.
- List: “What tasks do I have?” Outside Teams, also “Show every team task.” Shared rooms leave out the instructions.
- Change, pause or resume a task in chat. In Slack, try “Move my weekly report to #sales.” Approve the new channel to keep the task and run history. The new destination starts with separate task memory. Waka must belong to the channel. For private or shared channels, you must too.
- Cancel: permanent, after approval. To stop for now, pause; missed slots are skipped.
- Email: when email is set up, a task that delivers to web chat also emails you the start of each new result and a notice when a run fails. See [Emails from Waka](email-notifications.md).
- Choose Run now, or ask and confirm. A repeat within a minute reuses the run. Runs refreshes for up to two minutes. Only active tasks you manage can run.
- If a run hits its usage limit, Waka stops and sends a notice. Split the task or ask an admin to raise the limit.
- If Telegram delivery fails, open Chat apps from the run history. Relink or ask an admin to set up the bot.
- Runs shows one status per run and explains missing checks.
- Export CSV downloads the latest 50 runs plus the selected run if it is older. For web chat, run history shows the filenames of delivered files and PDF exports. For Slack and messaging apps it shows only status and reason.
- Editing another field keeps the exact budget. Enter up to six decimals in USD. A copy of a future one-off keeps its original instant. If a clock change makes that time ambiguous, check the zone shown in the form.

## Limits and boundaries

- Personal Slack tasks require a verified DM. Members can schedule team tasks in verified internal channels, group DMs and enabled [Slack Connect channels](channel-slack.md). Slack Connect posts default to DM review by the creator. With external requests and automatic posts enabled, external participants can schedule and manage team tasks only in that channel, in the workspace time zone. Switching to preview blocks these posts until a member creates a task or automatic posting resumes. Paused or unverified external destinations block delivery.
- Up to 30 active or paused tasks per member in a team when creating from chat.
- Repeating every N minutes: at least 10 minutes (30 minutes on some self-hosted installations), at most 31 days.
- Titles up to 60 characters, instructions 2,000.
- A follow-up saves without approval only if it is personal, one-off, for this chat, due within 7 days, has no custom AIsa data budget, and you have fewer than 5 active one-off personal tasks.
- Approve a per-run AIsa budget in chat or Scheduled tasks for automatic paid lookups up to that amount. Raising or enabling it, editing instructions, schedule or visibility, or resuming in chat needs approval. To switch a team task to personal, supply the full instruction for review.
- Runs cannot create tasks or approve actions. Available account tools can run on Auto. Ask and Off block them. A run can cancel its own personal task or defer a one-off up to 3 times within 7 days of creation without a positive AIsa budget.
- Only the creator manages a personal task. Any member can pause a team task; other changes need its creator or an admin.
- Only creators can edit instructions on WhatsApp, Telegram, iMessage or Slack tasks. They cannot be run manually, and the web app cannot move them. In Slack, creators can move team tasks to new posts in joined channels; outside participants can do so only in the original channel. For a DM or another app, create a task there and cancel the old one separately.
- Teams delivers files and results to the original chat. Private tasks run in DMs. Internal rooms allow only team tasks, which can use team accounts. Only creators edit instructions. No manual web runs or sent content in history. Members can follow up for seven days. Mention Waka if required.

## Common misconceptions

- A run with nothing to report may send no message. Silence is not a failure.
- A run that could not check something (a source failed, an account expired) says which checks it could not do; it never reports that as nothing changed.
- Waka does not "remember to check later" unless it scheduled a follow-up.
- Replying to a separately-run result continues your normal chat, which did not see that run.
- Changing your time zone does not move existing tasks.
