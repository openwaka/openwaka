---
id: slack-canvas
title: Work together on a Slack canvas
summary: Ask Setall to turn a document into a Slack canvas, summarize a canvas or edit a paragraph from a comment. See who can read and edit it.
category: chat-apps
visibility: public
status: shipped
coversTools: [create_slack_canvas, read_slack_canvas, edit_slack_canvas]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

Setall creates a canvas in Slack and replies with the link. Everyone in the channel or group DM gets edit access. If you ask in a one-to-one DM or a canvas comment, Setall shares the new canvas with you alone.

## Availability and prerequisites

Ask in a [Slack](channel-slack.md) chat with only verified members of your team. Creating a standalone canvas needs a paid Slack plan. On a free plan, ask for a Setall Doc. If your team connected Slack before canvas support, a team admin needs to reconnect it once in **Chat apps**.

## How to use it

1. Attach a report and ask “@Setall, turn this into a canvas.”
2. Open the link, select a paragraph and comment “@Setall, shorten this.” Setall edits the paragraph and replies in the thread with the new wording.
3. To work on another canvas, paste its link and ask for a summary, a new title or a change. Quote enough text to identify one paragraph, heading, list item or table cell.

## Limits and boundaries

- You and Setall both need access. Setall can edit only if you can. In a channel or group DM, the canvas must also be visible there. Share it there or ask in a DM.
- Setall cannot edit a canvas shared with another company. Canvas requests are unavailable in Slack Connect channels and automations.
- Everyone who can open a canvas can read its comments. If that includes a guest, another company or a private channel Setall is not in, Setall does not use team resources or edit the canvas from a comment.
- Converting a page drops its styling and interactive charts. Use headings up to level three and tables with at most 300 cells. Very long canvases may be read only in part.

## Common misconceptions

Changing the selected text removes its comment marker. The thread stays open. Quote the new text for another edit. Changes take effect without a separate approval card. Slack keeps version history.
