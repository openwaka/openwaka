---
id: scheduled-tasks
title: Automations on a schedule and follow-ups
summary: Automations are work Waka starts on its own. Schedule a reminder or recurring report, choose where results go, and pause, resume or cancel it.
category: automations
visibility: public
status: shipped
coversTools: [tasks, schedule_task, list_scheduled_tasks, update_scheduled_task, cancel_scheduled_task, run_scheduled_task, no_reply, report_problem]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Run once, daily, weekly, monthly (last day in short months) or every N minutes. Waka uses your time zone at setup, then the team’s or UTC. Results return here by default.

DMs default to personal tasks. Only you see them. They can use your accounts and files. In web chat, Slack DMs, WhatsApp and Telegram, new ones skip chat history unless you ask to include it. Existing tasks keep their settings.

Shared rooms default to team tasks. All members see them. They use only team resources. In verified internal chats they can [update team Docs](online-docs.md) and, outside Teams, find colleagues.

Separate runs (all team tasks) use instructions, task memory and 3 recent results. Custom runs personal tasks separately on web, WhatsApp, Telegram or iMessage. Try [templates](automation-templates.md), [events](event-triggers.md) or [system routines](proactive-updates.md).

Internal Slack automations can [summarize channels](channel-slack.md). For another private or shared channel, start in a DM.

## Availability and prerequisites

Choose in Slack chat. Team reports go to internal channels, personal ones to your DM. The first can arrive immediately. Uncertain sends aren’t retried.

Use web chat, linked apps, [Teams](channel-teams.md) or Automations. Each run costs one request. WhatsApp results after 24 hours wait for a reply.

## How to use it

- DM “Remind me in 3 days if nobody answers my Gmail invoice.” A reply in that thread stops the reminder and alerts you. Auto-replies and bounces don’t count. “I’ll pay next week” isn’t payment. Changing only the time keeps alerts. If alerts fail or instructions change, Waka checks only at the scheduled time.
- DM Waka for a sample in the same app.
- Check the next run, zone and destination when creating, copying, resuming, moving or rescheduling. Late approval of a repeat shows the next slot. Run now shows the destination.
- List: “What automations do I have?” or “Show every team automation.”
- Edit, pause or resume in chat. Moving a Slack task keeps its history but starts fresh memory. You must belong to private or shared channels.
- Cancel with approval, or pause to skip runs. With automations in **Goals**, completing a repeat pauses it. Completing a one-off cancels it.
- With [email](email-notifications.md) set up, web chat results and failures are emailed.
- If nobody reacts to a repeating one for a week, Waka may privately ask its creator whether to keep it. With no answer in 7 days it runs weekly and says so. A reply, Slack emoji, opening its Doc, Run now, an edit or Keep restores the schedule. Waka never pauses it. Not on WhatsApp or in Teams rooms.
- Run now or ask in chat for active tasks you manage. Repeats within a minute reuse the run. Runs refreshes for up to 2 minutes.
- At the limit (usually 25 minutes), only the creator can [continue the run](approvals.md). Waiting leaves the next run on schedule.
- Fix failed delivery ([Slack sends a DM](slack-notices.md)). Choose Send again or ask in chat to repost the saved result here for free. For uncertain delivery, check the chat. Waka won’t resend.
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
- Checking later requires a scheduled follow-up.
- Ask about your last 3 separate personal reminders in the same web, WhatsApp or Telegram chat within 24 hours.
- Changing your time zone does not move existing ones.
