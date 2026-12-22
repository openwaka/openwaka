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

Pilot team employees can message Waka privately or mention @Waka in an internal group chat or channel. Waka replies in the same chat or channel thread.

## Availability and prerequisites

A Waka admin with Microsoft Global Administrator rights links Teams in **Chat apps**. A Teams admin installs Waka. Approve new messages even without mentions. Update the personal app for files.

On install or update, approve access to channel member lists for this team. Without verification, Waka withholds channel results.

Eligible employees join as Teams-only members by default on their first private message or internal mention. In **Chat apps**, a Waka admin can restrict access to [existing members](who-can-use-waka.md), including Teams-only members.

If your team also has the external-room preview, existing Waka members verified as employees can mention **@Waka** with a text question in a group chat or channel with outside participants, including a verified shared channel. Guests and people from another organization cannot ask Waka. Waka must be able to verify the whole audience.

Direct file reads need a Waka admin to enable them in Chat apps and Microsoft admin consent to read files organization-wide. Turning them off stops reads. Revoke Microsoft grants separately in Entra.

## How to use it

- In a verified internal group chat or channel, ask “Who here is named Alex?” to [find participants](team-members-and-roles.md). Ask “What can Waka do here?” to see the current settings. Waka can reply directly in the thread and send scheduled posts. Team connections are unavailable here.
- For an external room, review the draft in your private Teams chat. If it hasn’t arrived, message Waka privately. You have 24 hours to approve sharing the text in the original thread. If the audience has changed or cannot be verified, Waka keeps the draft out of the room.
- In a private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. You can send it on its own or include a question. Each message can include up to 10 files totaling 25 MiB. If Waka cannot read a file, resend it or upload it in web chat.
- In an internal group chat or channel, mention **@Waka** with an attachment or paste its full SharePoint sharing link on a separate line. If Teams sends only a path, use the upload card or paste the link. Direct reads require a verified internal room, direct file access and a sharing link that allows downloads across your organization. Otherwise Waka offers an upload card. For a private answer, resend the file privately. For a reply in the thread, sign in on the card. Only you can use the link, once within 15 minutes, for 1–10 files totaling up to 25 MiB. Waka saves a copy in your workspace inbox and rechecks the audience before replying. Without a Waka web login, use private chat.
- In private chat, accept the file card within 15 minutes to save up to 25 MiB to OneDrive. Wait for the file. If delivery is uncertain, check OneDrive before asking again. In internal groups and channels, sign in on the download card (100 MiB, seven days). Downloads start automatically. You can **Retry download** or **Open workbench**.
- Small PNG, JPEG, GIF and WebP images appear directly in the conversation, without a card. Each image can be up to 1 MiB and 1,024 pixels in both width and height.
- Choose **@Waka** from the mention menu to address it in a room.
- In an internal room, team members can follow up without a mention for seven days after Waka’s last reply or scheduled post in that thread or group chat. Waka may stay silent. Mention it to ask directly. A Waka team admin can send `@Waka follow-ups off` in an internal channel to require a mention in every thread there. Send `@Waka follow-ups on` to allow follow-ups again.
- Send `!stop` alone or with @Waka, without attachments, in the same private chat, internal group or internal thread. It stops only your active request there and stays silent if you have none.
- Direct requests lasting over 30 seconds may get one brief progress update without task details.
- For tips, send `help` privately or `@Waka help` in an internal room. Tips use your team’s reply language (English by default, Chinese, Brazilian Portuguese or German).
- Check your private chat with Waka for approval and sign-in cards. If you see a hint in the original thread, send Waka a private message to receive the card. If Waka can no longer verify access to that conversation, it skips the hint and stops trying to deliver the pending card. Ask to use a connected account in the private chat.
- Ask for a [scheduled task](scheduled-tasks.md) in the chat where you want the result. Private chats support personal tasks. Internal channels and group chats support team tasks, delivered to the original thread.

## Limits and boundaries

External rooms support text mentions only. Progress notices, `!stop`, attachments, follow-ups without a mention, scheduled tasks, memory and connected apps are unavailable there.

Waka keeps a private workspace copy of files it offers you through a consent card, even if you decline. Waka cleans up expired copies on subsequent shared deliveries or team deletion.

In internal channels and group chats Waka can read team memory and save facts for that room. Threads in the same channel share room memory. A Teams-only member has no personal memory or console login. When you mention Waka in a new channel post, it can use up to 20 earlier posts from the same channel as background (8,000 characters total). It uses only posts received since installation within the last 24 hours. It never fetches older history or treats those posts as instructions. Disconnecting Teams or deleting the Waka team clears these saved excerpts.

Waka reads files in your private conversation without automatically saving them to your workspace. Scheduled Teams tasks cannot send files.

## Common misconceptions

Chat requires pilot access, a linked organization, app installation and bot setup.
