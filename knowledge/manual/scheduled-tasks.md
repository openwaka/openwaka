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

An automation is work Waka starts on its own, on schedule or when something happens. [Event ones](event-triggers.md) work differently. Results go to the original chat by default.

Schedule once, daily, weekly, monthly (short months use the last day) or every N minutes. Times use your account zone at creation, then the team zone or UTC.

Personal ones can use your accounts and files, and only you see them. Team ones use team resources, and all members see them. In verified internal chats they can [update team Docs](online-docs.md) and, outside Teams, find colleagues.

DMs default to personal ones, shared rooms to team ones. Personal ones can continue the chat. Separate runs (all team ones) use the instruction, task memory and last three outcomes. Custom creates separate personal ones for web, WhatsApp, Telegram or iMessage; [templates](automation-templates.md) guide you.

Internal Slack ones can [summarize channel messages and files](channel-slack.md). For another private or shared channel, start in a DM. Waka can schedule follow-ups while waiting for results.

Also: [System routines](proactive-updates.md).

## Availability and prerequisites

Slack tasks send team results to internal channels or personal results to their creator's DM. The console has no picker yet. A first report can arrive immediately; uncertain sends are not retried.

Use web chat, linked chat apps, the [Teams pilot](channel-teams.md) or Automations. Each run costs one request. WhatsApp results after 24 hours wait for a reply.

## How to use it

- In Slack, try “Post our report in #sales every Monday at 9.”
- Ask Waka for a sample in a direct chat in the app where it runs.
- Check the next run, time zone and destination in the reply, card or form when you create, copy, resume, move or reschedule. If you approve a repeating one too late, Waka tells you the next slot. Run now shows the destination.
- List: “What automations do I have?” or “Show every team automation.”
- Edit, pause or resume in chat. Moving a Slack task keeps its history but starts fresh memory. You must belong to private or shared channels.
- Cancel for good after approval, or pause to skip runs.
- With [email](email-notifications.md) set up, web chat results and failures are emailed.
- If nobody reacts to a repeating one for a week, Waka may privately ask its creator whether to keep it. With no answer in 7 days it runs weekly and says so. A reply, Slack emoji, opening its Doc, Run now, an edit or Keep restores the schedule. Waka never pauses it. Not on WhatsApp or in Teams rooms.
- Choose Run now or ask in chat. Only active ones you manage can run. Repeats within a minute reuse the run. Runs refreshes for up to two minutes.
- At the limit (usually 25 minutes), only the creator can [continue the run](approvals.md). Waiting leaves the next run on schedule.
- If delivery failed, fix the destination ([Slack sends a DM](slack-notices.md)). Choose Send again or ask in chat. Only the saved result goes to the current chat, at no extra cost. If delivery is uncertain, check the chat. Waka won’t resend.
- Telegram: relink in Chat apps or ask an admin to set up the bot.
- Stop notices name missing approvals and link to the run, with waiting and missing checks.
- CSV includes the latest 50 runs and any older selection. Web history lists delivered filenames and PDFs. Other apps show status and reason.
- A copied future one-off keeps its instant. Check the zone around clock changes.

## Limits and boundaries

- Personal ones in Slack require a verified DM. Members can schedule team automations in internal channels, group DMs and enabled [Slack Connect channels](channel-slack.md). Slack Connect posts default to DM review by the creator. With external requests and automatic posts enabled, external participants can schedule and manage team ones only in that channel, in the workspace time zone. Switching to preview blocks these posts until a member creates one or automatic posting resumes. Paused or unverified external destinations block delivery.
- Up to 30 active or paused ones per member and team when created in chat.
- Every N minutes: 10 (30 on some self-hosted ones) to 31 days.
- Titles up to 60 characters, instructions 2,000.
- New tasks with default visibility and no custom budget or approved steps save directly in this DM or internal room. For one-offs beyond 7 days or new internal channel posts, Waka checks your request first. It asks if unsure, if a colleague joins or if you already have 5 active one-offs and add another.
- Clear internal edits and resumes can go ahead directly. Changing visibility or enabling or raising a per-run AIsa budget for paid lookups needs approval. Switching to personal needs the full instruction. See [when Waka asks](approvals.md).
- They cannot create others and run only Auto tools and [steps you approve](automation-approvals.md). A personal one can cancel itself. Without a positive AIsa budget, a one-off can move up to 3 times within 7 days of creation.
- Only creators manage personal ones. Any member can pause a scheduled team one. Other changes need the creator or an admin.
- Only creators can run those made in chat apps now, or edit their instructions. Admins can edit those of team ones in rooms they can open. The web app cannot move them. In Slack, creators can move team ones to new posts in joined channels. For DMs or other apps, make a new one and cancel the old.
- Teams also delivers to [a room you name](teams-other-rooms.md). Personal ones run in DMs. Internal rooms allow only team ones. History shows no sent content. Members can follow up for seven days.

## Common misconceptions

- Silence means nothing to report, not failure.
- A run names missed checks even if nothing changed.
- Waka does not "remember to check later" unless it scheduled a follow-up.
- Replying to a separately-run result continues your normal chat, which did not see that run.
- Changing your time zone does not move existing ones.
