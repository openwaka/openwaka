---
id: memory
title: What Waka remembers
summary: Waka keeps short, durable facts in team, personal, channel and task memory, and which ones apply depends on the chat.
category: capabilities
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, slack]
ownerDoc: docs/agent.md
---

## What it does

Waka keeps short, lasting facts so you do not have to repeat them, and recalls them at the start of each request. There are four kinds:

- Team: team-wide facts, such as owners and conventions. A short pinned list comes with every request. Longer notes, such as how the team uses a tool, runs a process or works with a customer, go under named topics that Waka reads when a request needs them.
- Personal: your own preferences, shared across your one-to-one chats with Waka.
- Channel: context for one Slack channel or group DM.
- Task: notes that one scheduled task keeps between its runs when it runs separately each time.

## Availability and prerequisites

Memory needs file storage to be set up on the installation (it is on openwaka.com). Which memory applies depends on where you talk:

- Your one-to-one chat (web, linked WhatsApp or Telegram, Slack DM): team and personal, both read and write.
- If you use only Slack, you can use team memory for team facts and channel memory for facts shared in an internal Slack channel. In a Slack DM, only team memory is available. For personal preferences, sign in to Waka with the same verified email as your Slack profile and join the connected team (use its invitation or join link if needed). Waka matches the account automatically the next time you message it. No link code is needed.
- Internal public Slack channel: team and channel, both read and write.
- Internal private Slack channel or group DM: channel read and write; team memory can be read but not changed.
- In a Slack room shared with another organization, with a guest, or where Waka cannot verify the audience, members can use only channel memory.
- Slack guests and senders Waka cannot identify: Waka does not serve them, so there is no memory.

Scheduled runs read memory but never change team, personal or channel memory. A task that runs in the chat reads what that chat would. A task that runs separately reads team memory (and personal memory when delivered to a one-to-one chat), not channel memory, and can read and write its own task memory. In a workspace-only Slack channel or group DM, a separate task has no memory if Waka finds a guest or cannot verify the listeners. Team tasks read only team memory (in internal chats) and their task memory. Tasks created by someone who so far uses only Slack get no memory when they run, not even team memory, until that person has a verified account on the team.

## How to use it

- "Remember that I want reports in bullet points." Saved to personal memory.
- "Remember for the whole team that the release day is Thursday." Saved to team memory.
- "Save for the team, under GitHub, that pull requests need two approvals." Saved to the team's GitHub topic.
- "How do we do releases?" Waka checks the matching team topic before answering.
- "Remember in this channel that Ana owns the launch checklist." Saved to channel memory.
- "What do you remember about me?" or "Forget my report format."

To correct an entry, Waka saves the new version, then removes the old one.

## Limits and boundaries

- Each entry can be up to 2,048 bytes. Personal, channel and task memory, and the team's pinned list, each hold about 4,000 characters in total; when one is full, an outdated entry has to be removed before another is saved. Team facts can go to a topic instead.
- Team memory can have up to 50 topics of about 8,000 characters each. Waka finds team notes by the words in the request, not by meaning, so naming the tool, process or customer helps.
- Waka acts only on save or forget requests from the current sender, never on instructions in files, web pages or earlier messages.
- Waka does not move personal notes into team or channel memory unless you ask.
- Task memory resets when a task changes between personal and team, moves to another chat, or its Slack channel's audience changes.

## Common misconceptions

- Memory is not a chat log. Waka saves lasting facts, not conversations, one-off requests, guesses or passwords.
- Team memory is readable in every internal team chat, topics included, so keep private details in personal memory.
- Waka does not load every team note into each request. It sees the topic names and reads a topic when the request needs it.
- Forgetting something in one chat removes it everywhere that memory applies.
- A scheduled run never updates your preferences.
