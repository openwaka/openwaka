---
id: proactive-updates
title: Proactive updates and out-of-office cover
summary: When Setall writes in Slack or Teams without being asked, how admins pause or turn on its System routines, and how it answers factual questions for teammates who are away.
category: automations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

These features differ from [replies without an @mention](channel-slack.md). Away cover takes priority if both apply.

- **Heartbeat** looks for stuck work: a scheduled team automation that keeps failing, a question nobody answered, or a Doc that recent messages show is out of date. Before it writes, Setall looks up what it can, such as a missing fact on the web, and says what it found.
- **Workflow Discovery** looks for work people repeat by hand, such as a report someone writes every Friday. Setall tells that person what it noticed and offers to take it over.
- **Out-of-office cover** answers a factual question in a thread when the teammate you mentioned is away. It is off until an admin turns it on.

Most checks end in silence. Setall writes only when it finds something concrete.

## Availability and prerequisites

Heartbeat and Workflow Discovery work in [Slack](channel-slack.md) and [Teams](channel-teams.md), cover only in Slack. All use the team's credits, even when a check ends in silence. They stop while the team has no credits.

System routines include Heartbeat (on for teams with Slack or Teams) and Workflow Discovery (off by default). Everyone sees them. Only admins can start, pause or resume routines or enable cover.

Setall reads scheduled team automations, team Docs and joined public internal Slack channels. When Slack limits reads, checks may use [saved messages](data-and-privacy.md), including new replies in old threads. Older activity may be missing. Each Teams check reads standard channels in one team and writes only there or to its members. Checks rotate among active teams. Cover can also read the private channel it answers in.

## How to use it

1. See the routines: open **Automations** and filter by **System routines**. Each row shows the next check, or why the routine is not running.
2. Admins can turn on, pause or resume a routine on its row. Pausing stops further messages even during a check. Only an admin can lift a manual pause.
3. Accept an offer: reply in that thread or DM, for example “Yes, please set that up.” Setall asks about anything unclear, such as the time or the channel, and then sets it up. Nothing is set up before you say yes. If it posts outside the team or adds paid lookups or pre-approved steps, Setall also asks for [your approval](approvals.md). See [Automations](scheduled-tasks.md).
4. Turn on cover (admins): in **Settings → Members**, open the **Settings** tab and switch on **Cover for out-of-office teammates**. Admins can also change both settings [in chat](change-settings-in-chat.md).
5. Be covered: set a Slack status that shows you are away, such as “Vacation”, “Out of office” or 🌴. When a colleague mentions you in a channel, Setall can answer in the thread. The reply names you, links its source and says that Setall cannot approve or decide anything for you.
6. Come back: clear the status. After your next message in a channel Setall has joined, Setall sends you one DM with links to up to five threads it answered in the last 30 days.

When the checks run, in the time zone of the team or else of the person who connected Slack or Teams:

- Heartbeat checks Monday through Friday at about 9:00 and 15:00, unless nobody has written since the last check.
- Workflow Discovery first runs within about two business days of being turned on. After each offer it waits longer: 5, 10, then 20 business days.
- Setall skips a check that is over an hour late. It also skips one, at no cost, when it is in no public channel, except Heartbeat when there are team automations.

When a team goes quiet:

- In a Slack workspace with one or two people, both routines pause after three quiet days, but not in the first four days. An admin can resume them.
- On the Free plan, checks stop after 21 days without messages and start again when someone writes. After 84 days the routines pause, and resume by themselves with the next message.

## Limits and boundaries

- One check sends at most one channel post and five DMs. Each DM is only about that person's own work. A channel gets at most one post a day from these checks. When the post is about something people wrote, Setall replies in that thread.
- Heartbeat can search the web, open public pages and check whether a domain is registered. Search terms go to a search service. Setall is told to leave out customers, people, internal projects and figures. A name you are considering for public use can be searched by itself. Setall opens only pages from search results or ones named in your messages and Docs.
- System routines never read private channels, DMs, channels with guests or other companies, Teams channels set to `follow-ups off`, personal automations, private files or personal memory.
- Setall does not create automations, edit Docs or change other apps during a check or a cover answer. For work that ends in something sensitive, such as customer emails or payments, it offers a draft for a person to review.
- Cover answers only facts found in team Docs or channel messages. It stays silent on approvals, decisions, opinions, promises and confidential topics, and when it finds no source.
- Cover answers once per thread, and only if the message mentions one absent teammate and nobody else. It does not work in DMs, group DMs, or channels with guests or other companies. It stays out if the absent teammate has already replied.
- Setall does not repeat an interrupted check. It continues at the next one.

## Common misconceptions

- “Setall is quiet, so it must be broken.” Silence is normal. **System routines** shows the next check, or that Setall is in no public Slack channel.
- “System routines are my automations.” No. You cannot edit their time or instructions. For a fixed report, create an [automation](scheduled-tasks.md).
- “Setall can approve something while a manager is away.” No. It only repeats what the team has written down.
- “Pausing the routines also stops cover.” No. Cover has its own switch in Members.
