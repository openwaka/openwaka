---
id: link-telegram
title: Link Telegram
summary: Link your Telegram account from Chat apps to chat with Setall privately, send photos and documents, answer approvals with buttons and get files back.
category: chat-apps
visibility: public
status: shipped
coversTools: [connect_chat_app]
coversSkills: []
coversChannels: [telegram]
ownerDoc: docs/channels.md
---

## What it does

Linking Telegram gives you a private one-to-one chat with your team's Setall through Setall's Telegram bot. It uses the same skills, files and connections as web chat. You can send photos and documents, and Setall can send files back.

## Availability and prerequisites

- If you use an email address, verify it before Setall can offer a new Telegram link in chat or the console. Sign in with an email code. If only passwords are available, ask whoever runs Setall to enable email codes.

- Telegram is available once it is set up for your installation (it is on openwaka.com). If not, Chat apps lists it as not set up.
- On some installations, a new team's admins can link it only after adding Setall to Slack or Microsoft Teams and connecting a tool. See [Getting started](getting-started.md).

## How to use it

- Link: ask Setall in web chat or a private Slack or WhatsApp chat to connect Telegram (Setall sends a private connect button in chat and confirms once you tap Start in Telegram), or open Chat apps and choose Connect next to Telegram. Then choose Open Telegram, scan the QR code with your phone, or copy the link to the device where you use Telegram, and tap Start. The link works once and expires after 10 minutes. If it no longer works, the bot replies with a link to get a new one. Slack-only members without a linked web account must first sign in to the web console with Slack, which adds them to the team, or join the team with the verified email matching their Slack profile. Setall gives them the link when they ask.
- If you write before linking, Setall keeps only your last private message for one hour. Once linked, Setall confirms the team and answers that message right away. Send files and messages over 4,000 characters again after linking. Without a saved message, you get a welcome with examples and connected tools.
- Once linked, Chat apps shows Open chat, which opens the bot.
- Messages run in the team of the member that requested the link code.
- Files you send: photos and documents, with or without a caption.
- Files Setall sends arrive as attachments.
- Use the approval buttons or type a button label. For one action, you can also reply in your own words. Only you can answer them, and a button from an older conversation cannot answer a new request.
- If the recipients or other details of an approval for a connected app do not fit on one card, Setall first sends everything in up to six numbered messages. Then a short card asks. Check the messages, then answer the card. An answer sent before the card does not count. If a message cannot be sent, Setall cancels the request and gives you a link to web chat. Longer lists also go to web chat.
- If only the text of a message is too long, the card shows the beginning of it and Setall sends nothing ahead. Ask Setall for the full text before you approve.
- Disconnect: on Chat apps, choose Manage next to Telegram, then Disconnect, and confirm. Automation results no longer arrive in Telegram.

You can also ask in a direct chat to disconnect your own account. After approval, Setall stops replying there for this team.

## Limits and boundaries

- Private chats only. If someone mentions Setall in a Telegram group, it replies at most once a day with a link to the private chat.
- One Telegram account belongs to one member at a time. To move it to another member, check both team names and the requesting email in Telegram. Reply `/confirm_move` within five minutes, or `/cancel_move` to cancel. The previous conversation history stays behind. Both commands also work with this bot’s @username. If no move is pending, Setall tells you. If the confirmation expired, start linking again.
- Send a [voice note](files-and-code.md) or audio file with or without a caption. Setall replies in writing. Video is not transcribed.
- Files Setall sends are limited to 25 MB each, and incoming files over 25 MB are not retrieved. Telegram's own limits also apply.
- A draft shows the current step, then the reply as Setall writes it. If Setall describes the next step, that line stays visible as the app starts work. Otherwise, or on the next update, you may see “Checking Notion…” for a catalog app or a generic label for a custom connection. The final message replaces the draft. Automations send only their result. You can add details while Setall works. They can change the reply in progress.
- Replies avoid tables and use short paragraphs or numbered lines.

## Common misconceptions

- "Linking Telegram gives me a new team." No. Messages run in the team of the member that requested the link code.
- "My web chat and Telegram share one history." No. Each app keeps its own conversation; files and memory carry across.
