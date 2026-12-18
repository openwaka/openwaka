---
id: channel-teams
title: Waka in Microsoft Teams
summary: Connect Teams with a private code, ask Waka for help in a chat or channel, and review replies before sharing them with guests.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply]
coversSkills: []
coversChannels: [teams]
ownerDoc: docs/channels.md
---

## What it does

Message Waka privately to analyze a file or plan a follow-up. In a channel or group chat, mention @Waka to bring it into the conversation. Ask it to turn the discussion into a Doc or schedule a weekly update.

## Availability and prerequisites

A Waka team admin connects one Microsoft Teams organization to one Waka team. If Teams is unavailable in **Chat apps**, ask the person who runs Waka to set it up. Your Teams administrator may need to approve the app.

Waka matches your Teams email to a verified account on the team. An internal colleague without a match can join as a Teams-only member on their first message or mention. Guests and people from other organizations need a matching team account.

## How to use it

1. As an admin, open **Chat apps** and choose **Connect Microsoft Teams**. Open the Teams Store if offered. Otherwise choose **Download app package** and upload the ZIP file as a custom app in Teams.
2. Add Waka for yourself. Copy the one-time code and send it directly to Waka in a private Teams chat. Keep it out of channels and group chats. The code expires after ten minutes. Request a new one if needed.
3. Once the organization appears, members can choose **Open chat**. Send `help` for tips. Add Waka to a team or group chat and mention it there. For seven days after Waka posts in a thread, it can answer follow-ups it receives there. Mention it again if it misses one.
4. Check your private chat for questions, action approvals and drafts. For replies that need review, choose **Post to channel** or **Reject** within 24 hours. Posting makes any new Docs in the draft readable by anyone with the link. Rejected or expired drafts leave those Docs visible only to the team.

## Limits and boundaries

- Internal channels and group chats use team accounts by default. An admin can turn off **Allow team accounts in channels** to use only the requester's own accounts there. Use web chat for actions that move money.
- **Allow external channels** lets Waka respond in shared conversations. By default, replies go to you for review first. Guests and conversations whose participants Waka cannot verify have no access to team files or memory. Turning this on alone does not share team resources.
- Files Waka sends, including PDF exports, require the requester's Waka sign-in to download. A Teams-only membership cannot sign in. Join with a verified account matching your Teams email.
- Create personal scheduled tasks in a private chat. Team tasks can run in conversations with team access. Delivery goes back to the same conversation and can require private review.

## Common misconceptions

Members do not need individual codes. An admin can **Disconnect** in Chat apps to stop replies and clear channel settings and pending reviews. This leaves the app installed in Teams and keeps existing members on the Waka team.
