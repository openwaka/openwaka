---
id: link-whatsapp
title: Link WhatsApp
summary: Link your WhatsApp account from Chat apps to chat with Setall privately, send photos, documents and voice notes, and get files back.
category: chat-apps
visibility: public
status: shipped
coversTools: [save_attachment, connect_chat_app]
coversSkills: []
coversChannels: [whatsapp]
ownerDoc: docs/channels.md
---

## What it does

Linking WhatsApp gives you a private one-to-one chat with your team's Setall through Setall's WhatsApp business number. It uses the same skills, files and connections as web chat. You can send photos, documents and voice notes, and Setall can send files back.

## Availability and prerequisites

- If your Setall account uses an email address, verify it before linking.

- WhatsApp is available once it is set up for your installation. If not, Chat apps lists it as not set up.
- On some installations, a new team's admins can link it only after adding Setall to Slack or Microsoft Teams and connecting a tool. See [Getting started](getting-started.md).
- AI replies on WhatsApp are limited by region. By default only numbers from the EU, Iceland, Liechtenstein, Norway, Brazil and Türkiye get replies; other numbers can link but receive an "unavailable for this number" notice. The installation's admin can turn this check off or exempt a team so its linked members can chat from any region. Chat apps lists the regions while the check is on.
- WhatsApp sometimes stops delivering Setall's replies to a whole country for a while, even when you write first. If this affects your number, the WhatsApp window in Chat apps says so: use Telegram, Slack or web chat until it ends.

## How to use it

- Link: ask Setall in web chat or a private Slack or Telegram chat to connect WhatsApp (Setall sends a private connect button in chat that opens the WhatsApp link dialog in Chat apps and confirms once you finish linking), or sign in to the web console, open Chat apps, and choose Connect next to WhatsApp. Then send the prefilled code to the business number (or scan the QR code). The code works once and expires after 10 minutes. Slack-only members without a linked web account must first sign in to the web console with Slack, which adds them to the team, or join the team with the verified email matching their Slack profile. Setall gives them the link when they ask.
- If you write before linking, Setall keeps only your last private message for one hour. Once linked, Setall confirms the team and answers that message right away. Send files and messages over 4,000 characters again after linking. Without a saved message, you get a welcome with examples and connected tools.
- Once linked, Chat apps shows Open chat, which opens the conversation with the business number.
- Messages run in the team of the member that requested the link code.
- Files you send: photos, documents and voice notes. Setall can keep a copy in your private files and transcribes voice notes (which uses team credits); if it cannot, it asks you to type.
- Files Setall sends arrive as attachments.
- Tap an approval button or type its number or label. For one action, you can also reply in your own words.
- If the recipients or other details of an approval for a connected app do not fit on one card, Setall first sends everything in up to six numbered messages. Then a short card asks. Check the messages, then answer the card. An answer sent before the card does not count. If a message cannot be sent, Setall cancels the request and gives you a link to web chat. Longer lists also go to web chat.
- If only the text of a message is too long, the card shows the beginning of it and Setall sends nothing ahead. Ask Setall for the full text before you approve.
- Disconnect: on Chat apps, choose Manage next to WhatsApp, then Disconnect, and confirm. Setall deletes this chat’s history. Leaving the team also disconnects it.

You can also ask in a direct chat to disconnect your own account. After approval, Setall stops replying there for this team.

## Limits and boundaries

- Private chats only. Setall does not take part in WhatsApp groups.
- One WhatsApp account belongs to one member at a time. To move it to another member, check both team names and the requesting email in WhatsApp. Reply `CONFIRM MOVE` within five minutes, or `CANCEL MOVE` to cancel. The previous conversation history stays behind. Disconnecting also deletes that history.
- Files Setall sends are limited to 25 MB each, and incoming files over 25 MB are not retrieved. WhatsApp's own limits also apply.
- WhatsApp only allows free-form messages within 24 hours of your last message. A scheduled result that misses this window is held. If an approved notice template is set up, you get a notice, and the result arrives after you reply.
- Setall sends the reply when it’s complete. You can add details while Setall works. They can change the reply in progress.
- Replies avoid tables and use short paragraphs or numbered lines.
- If your admin changes the business number, message the new number or link again. Setup and Members show a connection only for the current business number.

## Common misconceptions

- "Linking WhatsApp gives me a new team." No. Messages run in the team of the member that requested the link code.
- "My web chat and WhatsApp share one history." No. Each app keeps its own conversation; files and memory carry across.
