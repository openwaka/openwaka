---
id: channel-teams
title: Waka in Microsoft Teams
summary: Use Waka in private chats and internal group conversations during the Teams pilot. Learn who can participate, where replies go and how to receive private approvals.
category: chat-apps
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [teams]
ownerDoc: docs/channels.md
---

## What it does

Employees in a pilot team can send Waka a private text message or mention @Waka in an internal channel or group chat. Waka answers in the original conversation. For a channel post, the reply stays in its thread.

## Availability and prerequisites

Your Waka team must be explicitly enabled for the pilot. A Waka admin who is also a Microsoft Global Administrator links the Microsoft organization in **Chat apps**. A Teams admin installs the Waka app from the downloaded package. The operator must configure the bot to deliver messages to Waka.

Waka checks your Microsoft directory identity against verified accounts on the linked team. An eligible employee without a match gets a Teams-only membership on first use. Guests, external participants and rooms whose membership Waka cannot verify are ineligible.

## How to use it

- Message Waka privately with a question. In an internal group chat or channel, select **@Waka** from the mention menu each time you ask.
- For usage tips, send just `help` privately, or mention @Waka followed by just `help` in a room. Tips use the team’s reply language (English, Chinese, Brazilian Portuguese or German), defaulting to English.
- Check your private chat with Waka for approval and sign-in cards. If you see a hint in the original thread, send Waka a private message to receive the card. If Waka can no longer verify access to that conversation, it skips the hint and stops trying to deliver the pending card. Ask to use a connected account in the private chat.
- Ask for a [scheduled task](scheduled-tasks.md) in the chat where you want the result. Private chats support personal tasks. Internal channels and group chats support team tasks, delivered to the original thread.

## Limits and boundaries

In shared chats Waka can read team memory and save facts for that room. Threads in the same channel share room memory. A Teams-only member has no personal memory or console login. Waka does not read Teams files, attachments, unmentioned messages or channel history in this pilot.

## Common misconceptions

Connecting the Microsoft organization and downloading the package are setup steps. To start chatting, your team also needs pilot access, an installed Teams app and a configured bot.
