---
id: channel-teams
title: Setall in Microsoft Teams
summary: Use Setall privately or in an internal Teams room. Learn how to review a text reply before sharing it with external participants.
category: chat-apps
visibility: public
status: shipped
coversTools: [teams_channel_settings]
coversSkills: []
coversChannels: [teams]
ownerDoc: docs/channels.md
---

## What it does

DM Setall or use @Setall in an internal group or channel. Replies stay there.

Setall can err. Check important facts. The welcome or first DM and `help` show where to email a link to an inappropriate reply.

## Availability and prerequisites

A Setall admin who is a Teams or Global admin connects the organization in setup or **Chat apps**. A Teams admin uploads the app package and can install it for everyone. **Installed in Teams** appears after installation or a first message. Approve new messages even without mentions. Update the app for files.

Allow access to channel member lists on install or update. Unverified channels get no results.

Eligible employees join as Teams-only members on first use unless an admin limits **Chat apps** access to [existing members or chosen people](who-can-use-waka.md).

Leaving, removal or account deletion while Teams is connected stops auto-join. Ask for a new invite.

In the preview for external groups and channels, including shared channels, only employee members can ask **@Setall** text questions. Setall must verify everyone.

Direct file access needs Setall admin approval in Chat apps and Microsoft admin consent to read files across the organization. Revoke Microsoft’s grant in Entra. A connected [SharePoint](sharepoint.md) account is separate.

## How to use it

Send a [voice note](files-and-code.md) in private chat or mention @Setall with the recording in a verified internal room.

- Use **Open chat** in Chat apps. Once installed for you, Setall may send one welcome with tips.
- If disconnected, Setall says so and links to setup for an admin.
- Private chats and internal rooms can use team files, [Docs](online-docs.md), [skills](skills.md), [custom MCP servers](custom-mcp-servers.md) and the [credit balance](credits-and-billing.md). Your own files open only in private chat. Team Doc links need a web login, or ask for a PDF in private chat.
- In an internal room, ask “Who here is named Alex?” to [find participants](team-members-and-roles.md). Ask “What can Setall do here?” for settings. Everyone sees the reply.
- Review external drafts in private chat within 24 hours. **View conversation** shows the destination. The external room only sees that Setall replied to you privately. If its audience changes, the draft stays private.
- In private chat, attach a file or paste a PNG, JPEG, GIF or WebP image. Send up to 10 files (25 MB) per message. If one fails, resend it.
- In an internal room, mention **@Setall** with an attachment or its SharePoint link on a separate line. Direct reads require direct file access and org-wide download permission; otherwise Setall offers a one-time 15-minute upload card (same limits, or resend privately), saves a copy in your inbox, and rechecks the audience before replying.
- In private chat, accept the file card within 24 hours to save up to 25 MB to OneDrive. In internal rooms, sign in on the download card (100 MB, seven days). Downloads start automatically, or choose **Retry download**.
- In an internal room, follow up without a mention for seven days after Setall’s last reply or scheduled post (Setall may stay silent; mention it or edit **@Setall** into a message within 24 hours). Admins can send `@Setall follow-ups off` / `on` in an internal channel.
- If Setall’s reply ends with a question, react with 👍 or ✅ to say yes. For approvals, use the card or reply.
- Send only `!stop` or `@Setall !stop` in the same chat or thread. Only your request stops, also one that [waits for credits](top-ups.md).
- 👀 means Setall is working. After 30 seconds it may send one update.
- If Setall can’t confirm who is here, try again. If an outsider joined, check private chat or ask again there.
- Send `help` privately or `@Setall help` in a room.
- In an internal room, approvals and team-account sign-ins stay there (all see them, only you answer); other cards go privately. Approvals show account, recipients, message (**Show full text** expands) and decision. Message Setall privately if a card is missing or for personal accounts.
- Admins set unlocked [models](model-selection.md) in **Chat apps → Microsoft Teams → Manage** or [internal chat](change-settings-in-chat.md). Auto-join, external apps, file reading and disconnecting are only in **Chat apps**. Ask privately for access lists.
- Ask for [automations](scheduled-tasks.md): personal ones in private chats, team ones in internal rooms. Scheduled ones can name a room. [Event ones](event-triggers.md) report where you ask.
- After a task in private chat or a verified internal room, Setall may show up to 3 follow-up buttons below the reply (requester only; colleagues see a private note; clears on a new message; off in Members → Settings).
- Setall can use [other rooms and message colleagues](teams-other-rooms.md).

## Limits and boundaries

External rooms support text mentions only. For anything else, Setall links to private chat. Progress notices, `!stop`, attachments, unmentioned follow-ups, automations, memory, Docs and saved files are unavailable there. With connected apps enabled (off by default), Setall uses only team accounts, custom APIs and MCP servers marked **Allow in external channels**. Changes need your approval in private chat.

A declined file card leaves the copy in your workspace until you ask Setall to delete it. Expired room copies are removed later or when the team is deleted.

In internal rooms, Setall reads team memory and saves room facts (threads share channel memory; Teams-only members have no personal memory—use Continue with Microsoft Teams for the console). Ask Setall to “tidy up the above” to use up to 20 recent messages (excerpts kept 24h since installation, updated on edit/delete, only post-join messages after a group join; cleared on disconnect or team deletion).

Files sent privately are not saved automatically.

## Common misconceptions

All teams on setall.com can connect Teams. Self-hosts can restrict access and must set up the bot.
