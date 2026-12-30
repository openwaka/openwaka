---
id: change-settings-in-chat
title: Change settings in chat
summary: Ask Waka to change your name, language or model, or to rename, pin or archive a chat. Admins can also change team settings, skills, custom integrations and invitations. See what stays in the console.
category: workspace
visibility: public
status: shipped
coversTools: [user_settings, workspace_settings, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Read or change settings with the console's permissions.

| Who | What you can ask for |
| --- | --- |
| Everyone, for yourself | See or change your name, language, time zone and [personal model](model-selection.md) (when unlocked). In your one-to-one chat, see or remove the [websites you stay signed in to](use-websites.md) and your [signed-in devices](signed-in-devices.md) |
| Everyone, for the team | See the team's settings, built-in skills, custom APIs and MCP servers. See automation templates. Ask the admins for more credits. [Submit a skill](skill-submissions.md) |
| Admins, for the team | Change the team's name, picture, reply language, time zone, default model and Waka's name. Turn a team or built-in skill, [out-of-office cover](proactive-updates.md) or [using websites](use-websites.md) on or off. Turn on, pause or resume Waka's own checks |
| Admins, for people | Invite members. List pending invitations, send them again or revoke them. Turn off the invite link |
| Admins, for tools | Rename a [custom API](custom-integrations.md) or [MCP server](custom-mcp-servers.md), or turn it on or off. Test an MCP server. Allow or block external use of an API, MCP server or [team account](connected-accounts.md) |
| Admins, for chat apps | Check or change [Slack](channel-slack.md) models, replies without an @mention and, where available, outside access and posting rules. Choose Microsoft Teams channel models and who may use Waka there |

Also see [connected accounts](connected-accounts.md), [Docs](online-docs.md), [automations](scheduled-tasks.md), [Slack channels](channel-slack.md) and [team instructions](personalization-and-brand-kit.md).

## Availability and prerequisites

Use web chat, your linked WhatsApp, Telegram or iMessage, or a verified internal Slack or Microsoft Teams chat. In an internal Teams room, everyone can read the approval card. This is unavailable in Slack Connect channels, chats with guests, unverified chats and automations.

Personal settings need a console account. Slack-only or Teams-only names come from that app.

## How to use it

In one-to-one chat: “Set my department to Finance” or “Clear my department.” Only yours, in this team. Access stays the same.

Attach or remove your Waka picture; [Profile limits](console-overview.md) apply.

“Start weekly reports with decisions” saves a preference without confirmation. Say “Put decisions last from now on” to replace it. For ambiguous matches, edit Profile → Personal context. Edit Markdown, cancel to discard or clear and save. Only you can view these notes. In internal channels and group chats Waka adapts to each speaker and confirms changes without quoting old notes. Notes stay in conversation history. Waka is told to keep them private, so omit sensitive details. They apply in this team and to personal schedules, never team or event automations.

- “Set my language to German and my time zone to Berlin.” Changes to your own settings apply right away.
- “Which models can I use? Make Claude Haiku my default.”
- In a job’s [private chat](web-chat.md): “Rename this chat to Office chairs”, “Pin it” or “Archive it.” Say “Unpin it” or “Take it out of the archive” to undo. An archived chat returns when Waka next writes there. Not for your main chat, goals or other chats. Nothing is deleted.
- “Rename our team to North Wind and answer in Portuguese.” Waka changes both. When it [asks first](approval-modes.md), the card shows both values and how many members a new model affects.
- “Call yourself Momo” or “Use this picture for our team.” Attach the picture. “Use your normal name again” restores the default.
- “Turn off the Ad library skill for the team.”
- “Answer factual questions in Slack for people who are away.” or “Pause Heartbeat.” See [System routines and cover](proactive-updates.md).
- “Does our Orders MCP server still work?” Waka tests the connection and lists its tools.
- “Stop using the Order desk API in external channels.”
- “Use Claude Haiku in this channel.” Elsewhere, name the Slack channel.
- “Can people outside our team ask Waka in #partners?” or “Let them ask there.” Check the channel and approve. “Pause Waka in all external Slack channels” affects the whole workspace.
- “Invite ana@example.com and leo@example.com.” Waka asks first for anyone outside your company or 10 or more people. The limit is 20.
- “Who hasn’t accepted our invitation?” or “Revoke the invitation for leo@example.com.”
- “Only let ana@example.com use Waka in Teams” or “Use Claude Haiku in the Teams channel deals.” Ask privately for access lists or other Teams teams.
- “Ask our admins for more credits.” The request names who gets the email. You can send one every 10 minutes.

If settings change after the card appears, ask again.

In direct chat, disconnect your app or change its sharing. Admins can change outside access or API permissions and install [outside skills](skills.md) in verified internal chats, always after preview and approval.

## Limits and boundaries

These stay in the web console:

- Signing in to services with a new custom MCP server, and entering or viewing keys and passwords.
- Plans, purchases, automatic top-ups and invoices.
- Inviting someone as an admin or sending that invitation again, changing roles and removing members.
- Creating, resetting or viewing the invite link.
- Opening Waka in Teams to everyone again after limiting it.
- Deleting your account or team.
- The [console's appearance](console-overview.md), set in each browser.

Waka never shows the address or keys of an API or server. Without email on your installation, admins copy invitation links from Members, and credit requests are unavailable.

## Common misconceptions

- “Anyone in the channel can approve my change.” Only the person who asked can.
- “Changing my language changes the team's.” The team's reply language is a separate setting.
- “Waka can make someone an admin if I approve.” It only invites members. An admin changes roles on Members.
