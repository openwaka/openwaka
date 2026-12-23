---
id: change-settings-in-chat
title: Change settings in chat
summary: Ask Waka to change your name, language or model. Admins can also change team settings, skills and MCP servers or invite members. See what stays in the console.
category: workspace
visibility: public
status: shipped
coversTools: [user_settings, workspace_settings]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/agent.md
---

## What it does

You can ask Waka to look up or change many settings instead of opening the web console. The same permissions apply in both places.

| Who | What you can ask for |
| --- | --- |
| Everyone, for yourself | See or change your name, language, time zone and [personal model](model-selection.md). In your one-to-one chat with Waka, see or remove the [websites you stay signed in to](use-websites.md) |
| Everyone, for the team | See the team's settings, built-in skills and custom MCP servers. See automation templates. Ask the admins for more credits |
| Admins | Change the team's name, reply language, time zone and default model. Turn a built-in skill or [out-of-office cover](proactive-updates.md) on or off. Turn on, pause or resume Waka's own checks. In an internal Slack channel, turn [replies without an @mention](channel-slack.md) on or off. Test, rename or turn a custom MCP server on or off. Invite people as members. Choose models for Microsoft Teams channels and who may use Waka there |

Other articles cover what else you can do in chat: [connected accounts](connected-accounts.md), [Docs](online-docs.md), [scheduled tasks](scheduled-tasks.md), [Slack channels](channel-slack.md) and the team's [communication style and instructions](personalization-and-brand-kit.md).

## Availability and prerequisites

Use web chat, your linked WhatsApp, Telegram or iMessage, or a verified internal Slack chat. This is unavailable in Microsoft Teams, Slack Connect channels, chats with guests, unverified chats and scheduled tasks.

Personal settings need a Waka account you can sign in with. If you use Waka only through Slack, your name comes from Slack.

## How to use it

Tell Waka a lasting preference, such as “Start my weekly reports with decisions.” Waka can save it without another confirmation. In Profile → Personal context, edit the Markdown, cancel to discard changes, or clear the text and save. Teammates and admins can’t view your notes. Waka uses them for your requests in this team. In internal channels and group chats, it adapts its style to whoever is speaking. Your notes then stay in what Waka remembers of that conversation, where it is told never to reveal them, so leave out anything sensitive. Your personal scheduled tasks follow them too. Team tasks and event handlers never use them.

- “Set my language to German and my time zone to Berlin.” Changes to your own settings apply right away.
- “Which models can I use? Make Claude Haiku my default.”
- “Rename our team to North Wind and answer in Portuguese.” Waka shows the current and new values. Nothing changes until you approve. For a new default model, the request also says how many members it affects.
- “Turn off the Ad library skill for the team.”
- “Answer factual questions in Slack for people who are away.” or “Pause Heartbeat.” These belong to [System routines and cover](proactive-updates.md).
- “Does our Orders MCP server still work?” Waka tests the connection and lists its tools.
- “Invite ana@example.com and leo@example.com.” Check every address before you approve. You can invite up to 20 people at a time.
- “Only let ana@example.com use Waka in Teams” or “Use Claude Haiku in the Teams channel deals.” Ask from a private chat to see the current list and channels.
- “Ask our admins for more credits.” The request names the admins who will get the email. You can send one every 10 minutes.
- “Which automation templates would suit us?”

If a setting changes after Waka shows you the request, the approval no longer counts. Ask again to see the current values.

## Limits and boundaries

These stay in the web console:

- Signing in to services with a new custom MCP server, and entering or viewing keys and passwords.
- Plans, purchases, automatic top-ups and invoices.
- Inviting someone as an admin, changing roles, removing members and managing the invite link.
- Opening an account or MCP server to external Slack channels, and sharing an account with the whole team. A server already open to external channels is turned on in Integrations.
- Opening Waka in Teams to everyone again after limiting it to chosen people.
- Uploading skills as files, and deleting your account or team.

Waka never shows a server's address or keys in chat. Without email on your installation, an admin copies the invitation links from Members, and credit requests are unavailable.

## Common misconceptions

- “Anyone in the channel can approve my change.” Only the person who asked can.
- “Changing my language changes the team's.” Your language and the team's reply language are separate settings.
- “Waka can make someone an admin if I approve.” It only invites members. An admin changes roles on Members.
