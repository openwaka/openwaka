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

Waka can make mistakes. Check important information. The welcome or first private answer, and `help`, show where to email a link to report an inappropriate reply.

## Availability and prerequisites

In setup or **Chat apps**, a Waka admin with Microsoft Global Administrator rights connects the organization. A Teams admin then uploads the app package. The setup page shows **Installed in Teams** after someone adds the app or sends a first message. Approve new messages even without mentions. Update the personal app for files.

On install or update, approve access to channel member lists for this team. Without verification, Waka withholds channel results.

Eligible employees join as Teams-only members on first use unless an admin limits **Chat apps** access to [existing members or chosen people](who-can-use-waka.md).

In the external-room preview, only existing employee members can ask **@Waka** text questions in groups or channels with outsiders, including shared channels. Waka must verify everyone.

Direct file reads need a Waka admin to enable them in Chat apps and Microsoft admin consent to read files organization-wide. Revoke Microsoft’s grant in Entra.

## How to use it

- Add Waka to your private chat for one welcome with three things to try. An admin installing it for you may trigger it too. People without access get none.
- If your organization is not connected, Waka may send a setup link for an admin, at most hourly per chat.
- Private chats and internal rooms can use team files, [Docs](online-docs.md), [skills](skills.md), [custom MCP servers](custom-mcp-servers.md) and the [credit balance](credits-and-billing.md). Your own files open only in private chat. Team Doc links need a web login, or ask for a PDF in private chat.
- In an internal room, ask “Who here is named Alex?” to [find participants](team-members-and-roles.md). Ask “What can Waka do here?” for settings. Team accounts work. Everyone sees the reply.
- Review external drafts in private chat within 24 hours. **View conversation** shows the destination. If the audience changes or is unverified, it stays private.
- In a private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. Send up to 10 files (25 MB total) per message. If one fails, resend it or use web chat.
- In an internal room, mention **@Waka** with an attachment or its full SharePoint sharing link on a separate line. Direct reads need a verified internal room, direct file access and a link that allows organization-wide downloads. Otherwise Waka offers an upload card. Sign in there, or resend it privately. The link works once, for you, for 15 minutes, with the same file limits. Waka saves a copy in your workspace inbox and rechecks the audience before replying.
- In private chat, accept the file card within 15 minutes to save up to 25 MB to OneDrive. In internal rooms, sign in on the download card (100 MB, seven days). Downloads start automatically, or choose **Retry download**.
- Images appear in the chat. Large ones show a preview, then a card for the original.
- In an internal room, follow up without a mention for seven days after Waka’s last reply or scheduled post in that thread or group chat. Waka may stay silent. Mention it to ask directly, or edit **@Waka** into a message from the last 24 hours. In an internal channel, an admin can send `@Waka follow-ups off` to require mentions, or `on` to undo it.
- If Waka’s reply to you ends with a question, react with 👍 or ✅ to say yes. For approvals, use the card or reply.
- Send only `!stop` or `@Waka !stop` in the same chat or thread. Only your request stops.
- 👀 on your message means Waka is working on it. After 30 seconds it may send one update.
- If Waka cannot confirm who is in a chat, try again in a minute. If an outsider joined, it tells you privately. Check anything you just approved.
- Send `help` privately or `@Waka help` in a room.
- Approval and sign-in cards arrive in your private chat, with a note in the room. They list the account, recipients and message (**Show full text** expands it), then who decided. If the card is missing, message Waka privately. Use private chat for personal accounts.
- Admins can set [channel models](model-selection.md) in **Chat apps** and [many settings](change-settings-in-chat.md) here.
- Ask for a [scheduled task](scheduled-tasks.md): personal ones in private chats, team ones in internal rooms or a room you name.
- Waka can use [other rooms and message colleagues](teams-other-rooms.md).

Admins can ask Waka in an internal chat to check or change automatic joining and connected apps in external conversations, or stop reading shared files. To enable file reading, approve Microsoft access in Chat apps. Ask privately for the access lists.

## Limits and boundaries

External rooms support text mentions only. Progress notices, `!stop`, attachments, unmentioned follow-ups, scheduled tasks, memory, Docs and saved files are unavailable there. Connected apps are off until an admin turns on **Allow connected apps in external Teams chats** in **Chat apps**. Then Waka uses only team accounts, custom APIs and MCP servers marked **Allow in external channels**. Changes need your approval in private chat.

Declining a private file card keeps the copy in your private workspace until you ask Waka to delete it. Expired room copies are removed later or when the team is deleted.

In internal rooms, Waka can read team memory and save facts for that room. Threads share their channel’s memory. A Teams-only member has no personal memory. For the console, choose Continue with Microsoft Teams. In an internal room, ask Waka to “tidy up the above”. It uses up to 20 recent messages from the group chat, thread or, for a new post, earlier channel posts. It keeps excerpts for 24 hours, only since installation. After someone joins a group chat, Waka uses only later messages. Edits and deletions update excerpts. Disconnecting Teams or deleting the team clears them.

Files sent privately are not saved automatically.

## Common misconceptions

Chat needs pilot access, a linked organization, the installed app and bot setup.
