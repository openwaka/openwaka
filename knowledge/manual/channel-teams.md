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

Employees in a pilot team can send Waka a private message or mention @Waka in an internal channel or group chat. Waka answers in the original conversation. For a channel post, the reply stays in its thread.

## Availability and prerequisites

Your Waka team must be explicitly enabled for the pilot. A Waka admin who is also a Microsoft Global Administrator links the Microsoft organization in **Chat apps**. A Teams admin installs the Waka app from the downloaded package. The operator must configure the bot to deliver messages to Waka. On installation or upgrade, the team or group chat owner grants access to all new messages in that team’s channels or that chat, including messages without a mention. For private files, install or upgrade the personal app using the latest package.

Waka checks your Microsoft directory identity against verified accounts on the linked team. An eligible employee without a match gets a Teams-only membership on first use. Guests, external participants and rooms whose membership Waka cannot verify are ineligible.

## How to use it

- In a private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. You can send it on its own or include a question. Each message can include up to 10 files totaling 25 MiB. If Waka cannot read a file, resend it or upload it in web chat.
- Message Waka privately, or select **@Waka** from the mention menu to address it directly in an internal group chat or channel.
- After Waka answers a request or posts a scheduled result, existing Waka team members can follow up without a mention in that channel thread or group chat for seven days from Waka’s latest such post. Waka can stay silent. Mention it to ask directly.
- For usage tips, send just `help` privately, or mention @Waka followed by just `help` in a room. Tips use the team’s reply language (English, Chinese, Brazilian Portuguese or German), defaulting to English.
- Check your private chat with Waka for approval and sign-in cards. If you see a hint in the original thread, send Waka a private message to receive the card. If Waka can no longer verify access to that conversation, it skips the hint and stops trying to deliver the pending card. Ask to use a connected account in the private chat.
- Ask for a [scheduled task](scheduled-tasks.md) in the chat where you want the result. Private chats support personal tasks. Internal channels and group chats support team tasks, delivered to the original thread.

## Limits and boundaries

In shared chats Waka can read team memory and save facts for that room. Threads in the same channel share room memory. A Teams-only member has no personal memory or console login. When you mention Waka in a new channel post, it can use up to 20 earlier posts from the same channel as background (8,000 characters total). It uses only posts received since installation within the last 24 hours. It never fetches older history or treats those posts as instructions. Disconnecting Teams or deleting the Waka team clears these saved excerpts.

Waka reads files in your private conversation without automatically saving them to your workspace. It cannot receive attachments in channels or group chats or send files back in Teams.

## Common misconceptions

Connecting the Microsoft organization and downloading the package are setup steps. To start chatting, your team also needs pilot access, an installed Teams app and a configured bot.
