---
id: channel-teams
title: Waka in Microsoft Teams
summary: Use Waka privately or in an internal Teams room. Learn how to review a text reply before sharing it with external participants.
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

Waka checks your Microsoft directory identity against verified accounts on the linked team. In a private chat or internal room, an eligible employee without a match gets a Teams-only membership on first use.

If your team also has the external-room preview, existing Waka members verified as employees can mention **@Waka** with a text question in a group chat or channel with outside participants, including a verified shared channel. Guests and people from another organization cannot ask Waka. Waka must be able to verify the whole audience.

A Waka team admin can turn on direct file access in Chat apps. A Microsoft administrator must grant the app permission to read files across the organization. Turning access off in Waka stops direct reads for the team. To revoke the Microsoft permission, an administrator must also remove the grant in Microsoft Entra.

## How to use it

- For an external room, review the draft in your private Teams chat. If it hasn’t arrived, message Waka privately. You have 24 hours to approve sharing the text in the original thread. If the audience has changed or cannot be verified, Waka keeps the draft out of the room.
- In a private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. You can send it on its own or include a question. Each message can include up to 10 files totaling 25 MiB. If Waka cannot read a file, resend it or upload it in web chat.
- To ask about a file in an internal channel or group chat, attach it and mention **@Waka**. With direct file access enabled, Waka can answer in the thread if the attached sharing link lets people in your Microsoft organization download the file and Waka can verify the room is internal. Otherwise Waka offers an upload card. For a private answer, resend the file in your personal chat. For an answer in the original thread, open the upload card and sign in to Waka. Only the person who mentioned Waka can use the link, once, within 15 minutes. Upload 1–10 files totaling up to 25 MiB. Waka keeps a copy in your personal workspace inbox and checks who is still in the conversation before posting the answer there. If you use Teams without a Waka web login, use the personal chat.
- Ask Waka for a finished file, such as a spreadsheet. In a private chat, accept the file card within 15 minutes to save it to your OneDrive (up to 25 MiB). In an internal group chat or channel, open the download card and sign in to Waka to get the file (up to 100 MiB). The card expires after seven days. After sign-in the download starts automatically. If needed, choose **Retry download** or **Open workbench**.
- Small PNG, JPEG, GIF and WebP images appear directly in the conversation, without a card. Each image can be up to 1 MiB and 1,024 pixels in both width and height.
- Message Waka privately, or select **@Waka** from the mention menu to address it directly in an internal group chat or channel.
- After Waka answers or posts a scheduled result in an internal room, existing Waka team members can follow up without a mention in that channel thread or group chat for seven days from Waka’s latest such post. Waka can stay silent. Mention it to ask directly.
- For usage tips, send just `help` privately, or mention @Waka followed by just `help` in an internal room. Tips use the team’s reply language (English, Chinese, Brazilian Portuguese or German), defaulting to English.
- Check your private chat with Waka for approval and sign-in cards. If you see a hint in the original thread, send Waka a private message to receive the card. If Waka can no longer verify access to that conversation, it skips the hint and stops trying to deliver the pending card. Ask to use a connected account in the private chat.
- Ask for a [scheduled task](scheduled-tasks.md) in the chat where you want the result. Private chats support personal tasks. Internal channels and group chats support team tasks, delivered to the original thread.

## Limits and boundaries

External rooms support text mentions only. Attachments, follow-ups without a mention, scheduled tasks, memory and connected apps are unavailable there.

Waka keeps a private workspace copy of files it offers you through a consent card, even if you decline. Waka cleans up expired copies on subsequent shared deliveries or team deletion.

In internal channels and group chats Waka can read team memory and save facts for that room. Threads in the same channel share room memory. A Teams-only member has no personal memory or console login. When you mention Waka in a new channel post, it can use up to 20 earlier posts from the same channel as background (8,000 characters total). It uses only posts received since installation within the last 24 hours. It never fetches older history or treats those posts as instructions. Disconnecting Teams or deleting the Waka team clears these saved excerpts.

Waka reads files in your private conversation without automatically saving them to your workspace. Scheduled Teams tasks cannot send files.

## Common misconceptions

Connecting the Microsoft organization and downloading the package are setup steps. To start chatting, your team also needs pilot access, an installed Teams app and a configured bot.
