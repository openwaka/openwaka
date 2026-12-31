---
id: slack-lists
title: Track tasks in a Slack List
summary: Create a Slack List with owners and due dates, add requests, mark tasks done and find overdue work. Learn who can see and edit the list.
category: chat-apps
visibility: public
status: shipped
coversTools: [create_slack_list, read_slack_list, edit_slack_list]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

Setall turns tasks into a Slack List and replies with a link. Everyone in the channel or group DM gets edit access. In a one-to-one DM or a canvas comment, only you get access to the new list.

## Availability and prerequisites

Ask in an internal [Slack](channel-slack.md) chat with verified full members. Lists need a paid Slack plan. On a free plan, ask for a Setall Doc or a table. If your team connected Slack before Lists support, a team admin needs to reconnect once in **Chat apps**.

## How to use it

1. Share your meeting notes and ask “@Setall, make a Slack List of these tasks with owners, due dates and a Done checkbox.”
2. Paste the list link and ask “Add Dana’s request” or “Mark the first two tasks done.” Mention the owner if two people share a name.
3. Ask “Which tasks are still open and overdue?” You can also ask Setall to remove a row.

## Limits and boundaries

- You and Setall both need access. In channels and group DMs, the list must also be visible there. Setall can edit only if you can and the list has no external or unverified shares.
- Lists are unavailable in Slack Connect, chats with guests and automations.
- Setall adds up to 50 rows at a time. It can write text, numbers, dates, checkboxes, choices, full workspace members and links. Other columns are read-only. Long values may be cut short.

## Common misconceptions

Changes take effect without an approval card. If Slack stops a batch, some rows may already have changed. Check the list before repeating any change Slack did not confirm. If sharing fails, the new list may remain empty and private.
