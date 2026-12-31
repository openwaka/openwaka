---
id: memory
title: What Setall remembers
summary: Setall keeps short, durable facts in team, personal, channel and task memory, and which ones apply depends on the chat.
category: capabilities
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Setall keeps short, lasting facts so you do not have to repeat them, and recalls them at the start of each request. There are four kinds:

- Team: short team-wide facts, such as owners and dates.
- Personal: your own preferences, shared across your one-to-one chats with Setall.
- Channel: context for one channel or group chat in Slack or Teams.
- Task: notes that one scheduled automation keeps between its runs when it runs separately each time.

[Personal context](change-settings-in-chat.md) is separate from personal memory. In internal team channels, Setall can use your profile notes to adapt its style when you ask, without revealing private details.

Open **Skills → My preferences** to see your personal memories and your profile notes for this team in separate sections. Only you can see them here, even if someone else is an admin. To remove a memory, tell Setall what to forget in a private chat. To change your notes, choose **Edit** to open your profile.

## Availability and prerequisites

Memory needs file storage to be set up on the installation (it is on openwaka.com). Which memory applies depends on where you talk:

- Your one-to-one chat (web, linked WhatsApp, Telegram or iMessage, email, Slack DM): team and personal, both read and write.
- If you use only Slack, you can use team memory for team facts and channel memory for facts shared in an internal Slack channel. In a Slack DM, only team memory is available. For personal preferences, sign in to Setall with Slack, which adds full workspace members to the connected team. You can also use the same verified email as your Slack profile and join with an invitation or join link. Setall matches the account automatically the next time you message it. No link code is needed.
- Internal public Slack channel: team and channel, both read and write.
- Internal private Slack channel or group DM: channel read and write; team memory can be read but not changed.
- Shared, guest and unverified Slack rooms normally have only channel memory. In enabled [Slack Connect channels](channel-slack.md), members can read and update both team and channel memory. Outside participants can use only channel memory.
- Slack guests without a matching team account and senders Setall cannot identify: Setall does not serve them, so there is no memory.

Automation runs read memory but never change team, personal or channel memory. Those that run a [script](event-triggers.md) read none. An automation that runs in the chat reads what that chat would. Separate runs skip channel memory and can read team memory unless an outside participant created the task. A personal one delivered to a one-to-one chat also reads personal memory. A scheduled one can also read and write its own task memory. Among event triggers, only webhook agents have task memory. In a workspace-only Slack channel or group DM, an automation that runs separately has no memory if Setall finds a guest or cannot verify the listeners. Automations created by someone who so far uses only Slack get no memory when they run, not even team memory, until that person has a verified account on the team. Task memory keeps lasting conventions such as how to interpret units. For past readings, a scheduled automation uses the history available to it.

In [Teams](channel-teams.md), a verified member can use personal memory in a private chat. A Teams-only member has no personal memory. Internal channels and groups can read team memory and keep their own room memory, shared across threads in that room within the Microsoft organization. Scheduled Teams runs never read room memory.

## How to use it

- "Remember that I want reports in bullet points." Saved to personal memory.
- "Remember for the whole team that the release day is Thursday." Saved to team memory.
- "Remember in this channel that Ana owns the launch checklist." Saved to channel memory.
- "From now on, everyone leaves tax out of the sales report." This is how your team works, not a fact. Setall keeps it as a [team skill](skill-submissions.md), which applies once an admin confirms it. To use team memory anyway, say so.
- "What do you remember about me?" or "Forget my report format."

To correct an entry, Setall saves the new version, then removes the old one.

## Limits and boundaries

- Each list holds about 8,000 characters, including numbering. Each entry can use up to 2,048 bytes. If a new or corrected entry won’t fit, Setall tells you and keeps the old entries.
- Setall acts only on save or forget requests from the current sender, never on instructions in files, web pages or earlier messages.
- Setall does not move personal notes into team or channel memory unless you ask.
- If team memory contradicts a published team skill, Setall follows the skill. In chats where it can change team memory, it also asks whether to delete the old entry.
- Task memory resets when a scheduled automation changes between personal and team, moves to another chat, or its Slack channel's audience changes.

## Common misconceptions

- Memory is not a chat log. Setall saves lasting facts, not conversations, one-off requests, guesses or passwords.
- Team memory is readable in every internal team chat, so keep private details in personal memory.
- Forgetting something in one chat removes it everywhere that memory applies.
- An automation never updates your preferences.
