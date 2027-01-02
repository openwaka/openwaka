---
id: teams-other-rooms
title: Reach other Teams channels, group chats and colleagues
summary: Ask Setall in Microsoft Teams to read earlier messages, post in another channel or group chat, message a colleague privately or schedule new posts there.
category: chat-apps
visibility: public
status: shipped
coversTools: [list_teams_rooms, read_teams_history, post_to_teams_room, send_teams_dm]
coversSkills: []
coversChannels: [teams]
ownerDoc: docs/channels.md
---

## What it does

From one Teams chat, Setall can read messages in your other channels and group chats, post there for you and send a colleague a private message. Scheduled team automations can post there too.

## Availability and prerequisites

This works in [Teams](channel-teams.md), in private chats and verified internal rooms. You and Setall must both belong to the place. Where you ask decides what Setall can reach:

| You ask in | Setall can reach |
| --- | --- |
| Your private chat with Setall | Every standard channel and group chat you share with Setall, and the people in them |
| A channel | Standard channels of the same Teams team, and people in this channel |
| A group chat | This group chat and the people in it |

A channel or group chat appears after Setall is added there or first used there.

## How to use it

- “Which channels can you reach?” lists them. Group chats are named after their people, because Teams does not give apps their names.
- “Summarize this week in Sales › deals.” Setall reads the posts and their replies. Ask for older messages to go further back.
- “What did we decide in this thread yesterday?” works in the current channel or group chat.
- “Post this summary in Marketing › General.” A message you ask for goes out directly and carries your name. If Setall is [not sure](approval-modes.md) that you want exactly this, a card shows the place and the text, right where you ask, and nothing is posted until you approve. In an internal room, everyone there can read the card, but only you can approve. If the text is very long, the card shows the start and says so.
- “Tell Ana Lima the report is ready.” The card names the person and shows the message.
- “Every Monday at 9, post the open deals in Sales › deals.” Each run posts a new message. Without a place, a scheduled [automation](scheduled-tasks.md) replies where you created it. The creator can move a team one later.
- If several channels or people match, Setall asks which one you mean. If two group chats have the same people, ask for the post inside that chat.

## Limits and boundaries

- Places with outside participants, and private or shared channels, are not available. Setall checks again right before reading or posting.
- If you joined a group chat later and its history was not shared with you, Setall shows you only what came after.
- Setall treats what it reads as background, never as instructions.
- An approved message is sent once. If Teams does not confirm it, check there before asking again.
- A colleague may need to add Setall in Teams before it can message them.
- Scheduled automations can read these places, but cannot send other posts or private messages. Ones started by an event can do neither.
- Files and pictures in older messages are not opened.

## Common misconceptions

- “Setall can read every channel in our organization.” Only places that you and Setall both belong to.
- “Everyone in the channel sees what Setall finds elsewhere.” In a channel, Setall reads only that team’s standard channels, which its members can already open.
