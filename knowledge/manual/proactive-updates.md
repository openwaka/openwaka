---
id: proactive-updates
title: Proactive updates
summary: Manage system routines, let Waka cover an absent Slack teammate and generate a team usage report.
category: automations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Heartbeat checks for blocked team tasks at about 09:00 and 15:00 in the team time zone. Without a new message since its last check, it skips the run. Workflow Discovery looks for work you repeat, such as revising the same Doc or running a team task manually. It first checks after about two business days and checks less often after each suggestion.

## Availability and prerequisites

Every member can see system routines. Only admins can pause or resume them, enable Slack cover or see reports. Cover starts off. Reports require billing.

## How to use it

Open **Scheduled tasks → System routines** and choose **Pause** or **Resume** on either row. Follow-ups appear in the first admin’s web chat. Before setting up an automation, Waka asks what to include, when to run it and who should receive it.

In **Members**, enable **Cover for out-of-office teammates**. In a verified internal Slack channel, ask a teammate whose status shows they’re away a question such as “@Sam Where is the Sales handbook?” Use the Doc’s title. Waka labels the reply, cites the matching team Doc and explains its limits. When Sam next posts after clearing the status, Waka can send a private recap with up to five recent thread links.

In **Billing → Reports**, choose **Generate report**. **Regenerate** replaces the last report. It shows 30 days of recorded runs, channels, recurring tasks and credits. Time saved assumes five minutes per scheduled run. It is an estimate.

## Limits and boundaries

After three days without human activity, a Slack team with at most two members and an installation at least four days old pauses both routines. An admin can resume them. Free teams skip runs after 21 quiet days and pause after 84. The next message restarts the schedule unless an admin paused it or the small-team rule applied. Paid teams are exempt from the 21 and 84 day rules.

## Common misconceptions

Routines cannot be edited or deleted. Pausing one leaves the other unchanged. A suggestion creates nothing by itself. Cover never grants approval or makes a decision for a teammate. Without a clear source Waka stays silent.
