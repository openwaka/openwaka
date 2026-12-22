---
id: channel-teams
title: Waka in Microsoft Teams
summary: Use Waka privately or in an internal Teams room. Learn how to review a text reply before sharing it with external participants.
category: chat-apps
visibility: public
status: shipped
coversTools: [teams_channel_settings]
coversSkills: []
coversChannels: [teams]
ownerDoc: docs/channels.md
---

## What it does

Message Waka privately or mention @Waka in an internal group or channel. Replies stay in the chat or thread.

Waka uses AI and can make mistakes. Check important information. The room welcome, first private answer and `help` show where to email a message link to report an inappropriate reply.

## Availability and prerequisites

A Waka admin with Microsoft Global Administrator rights links Teams in **Chat apps**. A Teams admin installs Waka. Approve new messages even without mentions. Update the personal app for files.

On install or update, approve access to channel member lists for this team. Without verification, Waka withholds channel results.

Eligible employees join as Teams-only members on first use unless an admin limits **Chat apps** access to [existing members](who-can-use-waka.md).

In the external-room preview, only existing employee members can ask **@Waka** text questions in groups or channels with outsiders, including shared channels. Waka must verify everyone. Guests and outsiders cannot ask.

Direct file reads need a Waka admin to enable them in Chat apps and Microsoft admin consent to read files organization-wide. Turning them off stops reads. Revoke Microsoft grants separately in Entra.

## How to use it

- In a verified internal group chat or channel, ask “Who here is named Alex?” to [find participants](team-members-and-roles.md). Ask “What can Waka do here?” to see the current settings. Waka can reply directly in the thread and send scheduled posts. Ask Waka to use a team account. Everyone here sees the reply.
- Review external drafts in private chat. Choose **View conversation** to check the destination. Message Waka if the card is missing. Approve within 24 hours. If the audience has changed or cannot be verified, Waka keeps the draft out of the room.
- In a private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. A question is optional. Each message can include up to 10 files totaling 25 MB. If Waka cannot read a file, resend it or upload it in web chat.
- In an internal group chat or channel, mention **@Waka** with an attachment or paste its full SharePoint sharing link on a separate line. If Teams sends only a path, use the upload card or paste the link. Direct reads require a verified internal room, direct file access and a sharing link that allows downloads across your organization. Otherwise Waka offers an upload card. Sign in on the card for a reply in the thread, or resend the file privately for a private answer or if you have no Waka web login. Only you can use the link, once within 15 minutes, for 1–10 files totaling up to 25 MB. Waka saves a copy in your workspace inbox and rechecks the audience before replying.
- In private chat, accept the file card within 15 minutes to save up to 25 MB to OneDrive. If delivery is uncertain, check OneDrive before asking again. In internal groups and channels, sign in on the download card (100 MB, seven days). Downloads start automatically. You can **Retry download** or **Open workbench**.
- Images up to 1 MB and 1,024 pixels on the longest side appear right in the chat (PNG, JPEG, GIF, WebP).
- Choose **@Waka** from the mention menu to address it in a room.
- In an internal room, team members can follow up without a mention for seven days after Waka’s last reply or scheduled post in that thread or group chat. Waka may stay silent. Mention it to ask directly, or edit **@Waka** into a message sent in the last 24 hours. Each message is answered once. A Waka team admin can send `@Waka follow-ups off` in an internal channel to require a mention in every thread there. `@Waka follow-ups on` allows them again.
- If Waka’s reply to you ends with a question, react with 👍 or ✅ to say yes. Approvals still need the card.
- Send `!stop` alone or with @Waka, without attachments, in the same private chat, internal group or internal thread. It stops only your active request there.
- Direct requests lasting over 30 seconds may get one brief progress update without task details.
- Send `help` privately or `@Waka help` in an internal room. Tips use your team’s reply language (English by default, Chinese, Brazilian Portuguese or German).
- Check your private chat with Waka for approval and sign-in cards. They list the account, recipients and message (**Show full text** expands it), then who decided. If you see a hint in the original thread, send Waka a private message to receive the card. If Waka cannot verify access, it stops retrying. Use private chat for personal accounts.
- Ask for a [scheduled task](scheduled-tasks.md) in the chat where you want the result. Private chats support personal tasks. Internal channels and group chats support team tasks, delivered to the original thread.

## Limits and boundaries

External rooms support text mentions only. Progress notices, `!stop`, attachments, follow-ups without a mention, scheduled tasks, memory and connected apps are unavailable there.

Even if you decline a private file card, the copy stays in your private workspace. Ask Waka in web chat to delete it by name. Shared room downloads expire after seven days. Waka removes expired room copies on later shared deliveries or when the team is deleted.

In internal channels and group chats Waka can read team memory and save facts for that room. Threads share their channel’s memory. A Teams-only member has no personal memory or console login. In an internal room, ask Waka to “tidy up the above”. It uses up to 20 recent messages from the group chat, thread or, for a new post, earlier channel posts. It keeps excerpts for 24 hours, only since installation, never as instructions. After someone joins a group chat, Waka uses only later messages. Edits and deletions update excerpts. Disconnecting Teams or deleting the team clears them.

Waka reads files in your private conversation without automatically saving them to your workspace. Scheduled tasks can send files to the original chat.

## Common misconceptions

Chat requires pilot access, a linked organization, app installation and bot setup.
