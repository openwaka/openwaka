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

Run once, daily, weekly, monthly (last day in short months) or every N minutes. Waka uses your time zone at creation, then the team zone or UTC. Results default to the original chat.

DMs default to personal automations. Only you see them. They can use your accounts, files and chat history. Shared rooms default to team automations, visible to all members and limited to team resources. In verified internal chats they can [update team Docs](online-docs.md) and, outside Teams, find colleagues.

Separate runs (all team ones) use the instruction, task memory and last three outcomes. Custom creates separate personal ones for web, WhatsApp, Telegram or iMessage. Try [templates](automation-templates.md), [events](event-triggers.md) or [system routines](proactive-updates.md).

Internal Slack automations can [summarize channels](channel-slack.md). For another private or shared channel, start in a DM.

## Availability and prerequisites

Slack sends team results to internal channels and personal results to your DM. Choose in chat. A first report can arrive immediately. Uncertain sends aren’t retried.

Use web chat, linked apps, [Teams](channel-teams.md) or Automations. Each run costs one request. WhatsApp results after 24 hours wait for a reply.

## How to use it

- DM “Remind me in 3 days if nobody answers my Gmail invoice.” A reply in that thread stops the reminder and alerts you. Auto-replies and bounces don’t count. “I’ll pay next week” isn’t payment. Changing only the time keeps alerts. If alerts fail or instructions change, Waka checks only at the scheduled time.
- Ask Waka for a sample in a direct chat in the app where it runs.
- Check the next run, time zone and destination in the reply, card or form when you create, copy, resume, move or reschedule. If you approve a repeating one too late, Waka tells you the next slot. Run now shows the destination.
- List: “What automations do I have?” or “Show every team automation.”
- Edit, pause or resume in chat. Moving a Slack task keeps its history but starts fresh memory. You must belong to private or shared channels.
- Cancel for good after approval, or pause to skip runs.
- With [email](email-notifications.md) set up, web chat results and failures are emailed.
- Every 7 days, Waka checks your recurring automations and sends one combined private summary only when something needs attention: repeated channel or permission failures, high credit usage, or no reactions on a task running more than once a week (not on WhatsApp or in Teams rooms). AI suggestions cost up to 16 team credits per summary. If unavailable, you get free rule-based tips. In Slack DMs, switch a task to weekly, pause it, keep it as is for 90 days, or open it in Automations. Unread tasks with no answer for 7 days run weekly until someone reacts. Tasks that fail 5 times in a row due to a broken channel or revoked access (never out-of-credits or temporary outages) pause automatically after two unanswered summaries over two weeks. When a creator leaves the team, their personal tasks stop privately and team tasks pause with an admin notice to recreate them if needed. Other channels link to Automations. Turn summaries off in Account settings or ask in a private chat.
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
- Ask about your last 3 separate personal reminders in the same web, WhatsApp or Telegram chat within 24 hours.
- Changing your time zone does not move existing ones.
