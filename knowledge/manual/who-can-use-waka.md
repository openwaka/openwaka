---
id: who-can-use-waka
title: Who can use Waka
summary: Waka only works for people on your team: who can talk to it in web chat, WhatsApp, Telegram and Slack, and what happens for guests, outside people and unlinked accounts.
category: team-and-security
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, slack]
ownerDoc: docs/channels.md
---

## What it does

Waka works for members of your team and nobody else. Before it does anything with a message, it checks who sent it and which team that person belongs to. If it cannot match the sender to a team member, it does not run the request; at most it sends a short reply explaining what to do.

Every request runs as the person who asked, with their own conversation, their private files and accounts where the chat allows it, and the team's shared resources.

## Availability and prerequisites

Who can talk to Waka, by chat app:

- Web chat: anyone signed in to the console who is a member of the team. Each person gets their own conversation per team.
- WhatsApp: team members who have linked their WhatsApp account on the Chat apps page. A number that is not linked gets a reply with a link to set it up, and no request runs.
- Telegram: team members who have linked their Telegram account on Chat apps. An unlinked account is told to link it from Chat apps first.
- Slack: people in the Slack workspace your team admin connected. A person whose verified Slack email matches an account already on the team uses that account. Any other full member of the workspace becomes a Slack-only member of the team with their first DM or @mention.

WhatsApp and Telegram must be set up for your installation, and Slack must be connected by a team admin, before anyone can use them.

## How to use it

- To give a colleague access, a team admin invites them by email or shares the team's invite link from the Members page. In a connected Slack workspace, full workspace members can simply DM or @mention Waka.
- If Waka replies that you need to link your account, open Chat apps in the web console and link WhatsApp or Telegram there.
- If you use Slack only and want your personal memory and private accounts, sign in to the console with the same verified email as your Slack profile and join the team. Waka then recognizes you as that account in Slack.

## Limits and boundaries

- Slack guests (single- and multi-channel) cannot use Waka unless their verified Slack email matches an account already on the team, in which case they use that account. Waka tells other guests that Slack guests can't use Waka yet.
- People from another Slack workspace, including in Slack Connect channels, cannot start a request. Slack bots and deleted accounts are ignored.
- Waka explains access restrictions privately by default. Teams with public notices enabled see the first refusal in the thread. For the next 10 minutes, only the sender sees each further notice in that thread.
- In a Slack channel shared with another organization, or one Waka cannot classify, Waka uses only that channel's memory: no team memory and no one's personal memory.
- Personal memory is used only in one-to-one chats: web chat, linked WhatsApp or Telegram, and Slack DMs (for people with a full account). In channels, Waka uses team and channel memory as the channel allows.
- WhatsApp AI replies are limited by region. By default only numbers from the EU, Iceland, Liechtenstein, Norway, Brazil and Türkiye get replies. Other numbers can link but get an "unavailable for this number" notice. The installation's admin can turn the check off or exempt a team so its linked members can chat from any region.
- WhatsApp and Telegram are private chats only. Waka does not take part in WhatsApp groups and ignores Telegram group messages.
- One WhatsApp or Telegram account belongs to one team member at a time. A move to another member requires confirmation in the linked chat.

## Common misconceptions

- "Anyone who finds the WhatsApp number or Telegram bot can use our Waka." No. Unlinked accounts get setup instructions, not answers.
- "Everyone in our Slack can use Waka." Only full members of the connected workspace, plus guests whose verified Slack email matches an account already on the team. Other guests and people from other workspaces are refused.
- "Slack-only members are the same as full members." They can chat in Slack and use team and channel memory, but they cannot sign in to the console, have no personal memory and cannot be admins until they join with a matching verified account.
- "Waka answers outside people in a shared channel with our team's knowledge." No. In shared channels it uses only that channel's memory, and people from the other organization cannot start a request.
