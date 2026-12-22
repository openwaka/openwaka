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

- Private chats and verified internal rooms can use team files, [Docs](online-docs.md), [skills](skills.md), [custom MCP servers](custom-mcp-servers.md) and the [credit balance](credits-and-billing.md). Your own files open only in private chat. Team Doc links need a Waka web login. Without one, ask for a PDF in private chat.
- In a verified internal group chat or channel, ask “Who here is named Alex?” to [find participants](team-members-and-roles.md). Ask “What can Waka do here?” to see the current settings. Ask Waka to use a team account. Everyone here sees the reply.
- Review external drafts in private chat. Choose **View conversation** to check the destination. Message Waka if the card is missing. Approve within 24 hours. If the audience has changed or cannot be verified, Waka keeps the draft out of the room.
- In a private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. You can send it on its own or include a question. Each message can include up to 10 files totaling 25 MB. If Waka cannot read a file, resend it or upload it in web chat.
- In an internal group chat or channel, mention **@Waka** with an attachment or paste its full SharePoint sharing link on a separate line. If Teams sends only a path, use the upload card or paste the link. Direct reads require a verified internal room, direct file access and a sharing link that allows downloads across your organization. Otherwise Waka offers an upload card. For a private answer, resend the file privately. For a reply in the thread, sign in on the card. Only you can use the link, once within 15 minutes, for 1–10 files totaling up to 25 MB. Waka saves a copy in your workspace inbox and rechecks the audience before replying. Without a Waka web login, use private chat.
- In private chat, accept the file card within 15 minutes to save up to 25 MB to OneDrive. Wait for the file. If delivery is uncertain, check OneDrive before asking again. In internal groups and channels, sign in on the download card (100 MB, seven days). Downloads start automatically. You can **Retry download** or **Open workbench**.
- PNG, JPEG, GIF and WebP images up to 1 MB and 1,024 pixels on the longest side appear right in the chat.
- In an internal room, team members can follow up without a mention for seven days after Waka’s last reply or scheduled post in that thread or group chat. Waka may stay silent. Mention it to ask directly. A Waka team admin can send `@Waka follow-ups off` in an internal channel to require a mention in every thread there. Send `@Waka follow-ups on` to allow follow-ups again.
- Send `!stop` alone or with @Waka, without attachments, in the same private chat, internal group or internal thread. It stops only your active request there and stays silent if you have none.
- Direct requests lasting over 30 seconds may get one brief progress update without task details.
- Send `help` privately or `@Waka help` in an internal room. Tips use your team’s reply language (English by default, Chinese, Brazilian Portuguese or German).
- Check your private chat with Waka for approval and sign-in cards. If you see a hint in the original thread, send Waka a private message to receive the card. If Waka cannot verify access, it skips the hint and stops retrying the card. Use private chat for personal accounts.
- Ask for a [scheduled task](scheduled-tasks.md) in the chat where you want the result. Private chats support personal tasks. Internal channels and group chats support team tasks, delivered to the original thread.

## Limits and boundaries

External rooms support text mentions only. Progress notices, `!stop`, attachments, follow-ups without a mention, scheduled tasks, memory, Docs, saved files and connected apps are unavailable there.

Even if you decline a private file card, the copy stays in your private workspace. Ask Waka there to delete it by name. Waka removes expired room copies on later shared deliveries or when the team is deleted.

In internal channels and group chats Waka can read team memory and save facts for that room. Threads in the same channel share room memory. A Teams-only member has no personal memory or console login. When you mention Waka in a new channel post, it can use up to 20 earlier posts from the same channel as background (8,000 characters total). It uses only posts received since installation within the last 24 hours. It never fetches older history or treats those posts as instructions. Disconnecting Teams or deleting the Waka team clears these saved excerpts.

Waka does not automatically save files you send privately. Scheduled tasks can send files to the original chat.

## Common misconceptions

Chat requires pilot access, a linked organization, app installation and bot setup.
